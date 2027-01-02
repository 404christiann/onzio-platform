import type Stripe from "stripe";
import { getStripeClient } from "@/lib/stripe-client";
import { getStripeConnectRuntimeConfig } from "@/lib/stripe-config";
import {
  authorizeAndSettle,
  confirmCapturedAndSettle,
  createSignupPaymentStore,
  errorCode,
  releaseCanceledIntent,
  SESSION_EXPAND,
  settleIntent,
  SIGNUP_FLOW,
  type AttemptRecord,
  type ConnectAccountRecord,
  type Settlement,
  type SettlementContext,
  type SignupLedgerEnvironment,
  type SignupPaymentStore,
  type SignupStripeClient,
} from "@/lib/signups/stripe-payment-service";

// Daily backstop for sign-ups payment attempts a webhook never settled: missed completions, crashes
// between capture and confirm, expired sessions and authorizations near their capture deadline. It
// reads the attempts with the service role and writes only through the M1b payment RPCs (granted to
// service_role only), so every step is idempotent and safe to overlap with a live webhook.

export const RECONCILE_BATCH_LIMIT = 100;
const MINUTE = 60 * 1000;
const OPEN_STALE_MS = 15 * MINUTE;
const AUTHORIZED_STALE_MS = 5 * MINUTE;
const CAPTURE_DEADLINE_MARGIN_MS = 24 * 60 * MINUTE;
const CAPTURING_STALE_MS = 2 * MINUTE;

export type SignupReconcileSummary = {
  scanned: number;
  eligible: number;
  confirmed: number;
  captured: number;
  cancelled: number;
  expired: number;
  refunded: number;
  skipped: number;
  failed: number;
};

export type SignupReconcileDependencies = {
  store?: SignupPaymentStore;
  stripe?: SignupStripeClient;
  config?: () => { ledgerEnvironment: SignupLedgerEnvironment };
  now?: () => number;
  limit?: number;
};

/** The thresholds in TypeScript as well as in the query, so a loose filter never acts early. */
export function isReconcileEligible(attempt: AttemptRecord, nowMs: number): boolean {
  const created = Date.parse(attempt.created_at);
  if (attempt.outcome === "open") {
    return Date.parse(attempt.expires_at) <= nowMs || created <= nowMs - OPEN_STALE_MS;
  }
  if (attempt.outcome === "authorized") {
    const captureBefore = attempt.capture_before === null ? Number.POSITIVE_INFINITY : Date.parse(attempt.capture_before);
    return created <= nowMs - AUTHORIZED_STALE_MS || captureBefore <= nowMs + CAPTURE_DEADLINE_MARGIN_MS;
  }
  if (attempt.outcome === "capturing") return created <= nowMs - CAPTURING_STALE_MS;
  return false;
}

class ReconcileSkip extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

function requireOwnership(
  metadata: Stripe.Metadata | null | undefined,
  attempt: AttemptRecord,
  ledgerEnvironment: SignupLedgerEnvironment,
) {
  if (
    metadata?.onzio_flow !== SIGNUP_FLOW ||
    metadata.onzio_club_id !== attempt.club_id ||
    metadata.onzio_ledger_environment !== ledgerEnvironment ||
    metadata.onzio_payment_id !== attempt.payment_id
  ) {
    throw new ReconcileSkip("STRIPE_OBJECT_MISMATCH");
  }
}

async function reconcileWithIntent(
  ctx: SettlementContext,
  attempt: AttemptRecord,
  ledgerEnvironment: SignupLedgerEnvironment,
): Promise<Settlement> {
  const intent = await ctx.stripe.paymentIntents.retrieve(
    attempt.provider_payment_intent_id as string,
    { expand: ["latest_charge"] },
    { stripeAccount: ctx.stripeAccountId },
  );
  requireOwnership(intent.metadata, attempt, ledgerEnvironment);
  return settleIntent(ctx, intent, attempt.provider_checkout_id, intent.amount);
}

async function reconcileWithSession(
  ctx: SettlementContext,
  attempt: AttemptRecord,
  ledgerEnvironment: SignupLedgerEnvironment,
  nowMs: number,
): Promise<Settlement> {
  const options = { stripeAccount: ctx.stripeAccountId };
  const session = await ctx.stripe.checkout.sessions.retrieve(attempt.provider_checkout_id, { expand: SESSION_EXPAND }, options);
  requireOwnership(session.metadata, attempt, ledgerEnvironment);

  if (session.status === "expired") return expire(ctx, session.id, "checkout_session_expired");
  if (session.status === "open") {
    if (Date.parse(attempt.expires_at) > nowMs) return { action: "none", reason: "CHECKOUT_SESSION_OPEN" };
    // Past its recorded expiry: close it now rather than wait for Stripe.
    const expired = await ctx.stripe.checkout.sessions.expire(session.id, {}, options);
    if (expired.status !== "expired") return { action: "none", reason: "CHECKOUT_SESSION_OPEN" };
    return expire(ctx, session.id, "checkout_session_expired");
  }

  const intent = session.payment_intent && typeof session.payment_intent === "object" ? session.payment_intent : null;
  if (!intent) {
    if (session.payment_status === "paid") throw new ReconcileSkip("PAYMENT_INTENT_REQUIRED");
    return { action: "none", reason: "PAYMENT_INTENT_REQUIRED" };
  }
  requireOwnership(intent.metadata, attempt, ledgerEnvironment);
  if (intent.status === "succeeded" || session.payment_status === "paid") {
    return confirmCapturedAndSettle(ctx, intent.id, session.id);
  }
  if (intent.status === "canceled") return releaseCanceledIntent(ctx, intent, session.id);
  if (intent.status === "requires_capture") {
    if (intent.amount_capturable !== session.amount_total) throw new ReconcileSkip("SIGNUP_CAPTURABLE_AMOUNT_MISMATCH");
    return authorizeAndSettle(ctx, intent, session.id);
  }
  return { action: "none", reason: "PAYMENT_INTENT_NOT_SETTLED" };
}

async function expire(ctx: SettlementContext, checkoutSessionId: string, reason: string): Promise<Settlement> {
  const result = await ctx.store.releaseAttempt({
    clubId: ctx.clubId,
    outcome: "expired",
    checkoutSessionId,
    paymentIntentId: null,
    eventId: null,
    reason,
  });
  return result.action === "released"
    ? { action: "expired", attemptId: result.attempt_id }
    : { action: "none", reason: "ALREADY_SETTLED", attemptId: result.attempt_id };
}

function count(summary: SignupReconcileSummary, settlement: Settlement) {
  if (settlement.action === "none") summary.skipped += 1;
  else summary[settlement.action] += 1;
}

/**
 * One bounded, idempotent sweep. A failing attempt is counted and logged; it never stops the batch.
 */
export async function reconcileSignupPaymentAttempts(
  dependencies: SignupReconcileDependencies = {},
): Promise<SignupReconcileSummary> {
  const { ledgerEnvironment } = (dependencies.config ?? getStripeConnectRuntimeConfig)();
  const store = dependencies.store ?? createSignupPaymentStore();
  const now = dependencies.now ?? Date.now;
  const nowMs = now();
  const iso = (offset: number) => new Date(nowMs + offset).toISOString();
  const summary: SignupReconcileSummary = {
    scanned: 0,
    eligible: 0,
    confirmed: 0,
    captured: 0,
    cancelled: 0,
    expired: 0,
    refunded: 0,
    skipped: 0,
    failed: 0,
  };

  const attempts = await store.listReconcileCandidates({
    environment: ledgerEnvironment,
    limit: dependencies.limit ?? RECONCILE_BATCH_LIMIT,
    now: iso(0),
    openBefore: iso(-OPEN_STALE_MS),
    authorizedBefore: iso(-AUTHORIZED_STALE_MS),
    captureBeforeBy: iso(CAPTURE_DEADLINE_MARGIN_MS),
    capturingBefore: iso(-CAPTURING_STALE_MS),
  });
  summary.scanned = attempts.length;
  const eligible = attempts.filter((attempt) => isReconcileEligible(attempt, nowMs));
  summary.eligible = eligible.length;
  if (eligible.length === 0) return summary;

  const stripe = dependencies.stripe ?? getStripeClient();
  const connects = new Map<string, ConnectAccountRecord | null>();

  for (const attempt of eligible) {
    try {
      // Cached per club once read; a failed read is retried for the club's next attempt.
      let record = connects.get(attempt.club_id);
      if (record === undefined) {
        record = await store.findConnectByClub(attempt.club_id);
        connects.set(attempt.club_id, record);
      }
      if (!record || record.environment !== ledgerEnvironment) throw new ReconcileSkip("CONNECT_ACCOUNT_MISSING");
      const ctx: SettlementContext = {
        store,
        stripe,
        clubId: attempt.club_id,
        stripeAccountId: record.stripe_account_id,
        eventId: null,
        now,
      };
      const settlement = attempt.provider_payment_intent_id
        ? await reconcileWithIntent(ctx, attempt, ledgerEnvironment)
        : await reconcileWithSession(ctx, attempt, ledgerEnvironment, nowMs);
      count(summary, settlement);
      if (settlement.action !== "none") {
        console.info(JSON.stringify({
          event: "signup_payment_reconcile.attempt_settled",
          clubId: attempt.club_id,
          attemptId: attempt.id,
          action: settlement.action,
          code: settlement.reason,
        }));
      }
    } catch (error) {
      summary.failed += 1;
      console.error(JSON.stringify({
        event: "signup_payment_reconcile.attempt_failed",
        clubId: attempt.club_id,
        attemptId: attempt.id,
        code: error instanceof ReconcileSkip ? error.code : errorCode(error),
      }));
    }
  }
  return summary;
}
