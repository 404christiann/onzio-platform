import type Stripe from "stripe";
import { revalidateClub } from "@/lib/revalidate-club";
import { createServiceRoleClient } from "@/lib/supabase-service-role";

// Sign-ups v2 Stripe Connect payments. Every sign-ups write goes through the eight M1b payment RPCs
// (supabase/migrations/20261219120000_signups_rpcs_and_views.sql), which are granted to service_role
// only; the reads here are selects. Capped forms authorize first: checkout.session.completed holds
// the spot (record_payment_attempt_authorized), then the server captures and confirms. Uncapped forms
// capture automatically and confirm on completion. Money that arrives for an attempt that cannot keep
// its spot is refunded automatically. Logs carry ids and codes only.

export const SIGNUP_FLOW = "signup_v2";
const PROVIDER = "stripe";

export type SignupLedgerEnvironment = "test" | "production";
export type ProviderEventOutcome = "received" | "applied" | "ignored" | "rejected";
export type AttemptOutcome =
  | "open"
  | "authorized"
  | "capturing"
  | "captured"
  | "cancelled"
  | "expired"
  | "duplicate_cancelled"
  | "duplicate_paid";
type ReleaseOutcome = "cancelled" | "expired" | "duplicate_cancelled";

// ---- Errors -----------------------------------------------------------------------------------

/** A canonical Stripe object that does not match the club, environment or ledger. Never retried. */
export class SignupPaymentContractError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = "SignupPaymentContractError";
  }
}

/** An M1b RPC refused the call. `code` is the contract code the function raised. */
export class SignupPaymentRpcError extends Error {
  constructor(
    readonly code: string,
    readonly sqlstate: string | null,
  ) {
    super(code);
    this.name = "SignupPaymentRpcError";
  }
}

function fail(code: string): never {
  throw new SignupPaymentContractError(code);
}

export function errorCode(error: unknown): string {
  if (error instanceof SignupPaymentContractError || error instanceof SignupPaymentRpcError) return error.code;
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === "string" && /^[a-z0-9_]+$/i.test(code)) return code;
  const type = (error as { type?: unknown } | null)?.type;
  if (typeof type === "string" && /^[A-Za-z]+$/.test(type)) return type;
  return "UNEXPECTED_ERROR";
}

function rpcCode(error: unknown): string | null {
  return error instanceof SignupPaymentRpcError ? error.code : null;
}

// RPC codes that the same call can never get past by retrying.
const DETERMINISTIC_RPC_CODES = new Set([
  "ATTEMPT_CONFLICT",
  "INVALID_OUTCOME",
  "INVALID_REFUND_AMOUNT",
  "PAYMENT_NOT_UNPAID",
  "SIGNUP_NOT_FOUND",
  "SIGNUP_CANCELLED",
  "FORM_FULL",
  "CAPPED_FORM_REQUIRES_MANUAL_CAPTURE",
  "INVALID_PAYMENT_METHOD",
]);

// ---- Store: the eight M1b payment RPCs and the reads they need -------------------------------

type DatabaseError = { code?: string | null; message?: string | null } | null;
type RpcResult = { data: unknown; error: DatabaseError };

/** Minimal client surface (the service-role client in production, a fake in tests). */
export type SignupPaymentsClient = {
  schema(name: "onzio"): {
    rpc(name: string, args: Record<string, unknown>): PromiseLike<RpcResult>;
    from(table: string): unknown;
  };
};

type SelectQuery = {
  select(columns: string): SelectQuery;
  eq(column: string, value: unknown): SelectQuery;
  in(column: string, values: readonly unknown[]): SelectQuery;
  or(filter: string): SelectQuery;
  order(column: string, options: { ascending: boolean }): SelectQuery;
  limit(count: number): SelectQuery;
  maybeSingle(): PromiseLike<RpcResult>;
  then: PromiseLike<RpcResult>["then"];
};

export type ConnectAccountRecord = {
  club_id: string;
  stripe_account_id: string;
  environment: string;
  charges_enabled: boolean;
};

export type AttemptRecord = {
  id: string;
  club_id: string;
  payment_id: string;
  environment: string;
  provider_checkout_id: string;
  provider_payment_intent_id: string | null;
  capture_mode: string;
  outcome: AttemptOutcome;
  expires_at: string;
  capture_before: string | null;
  created_at: string;
};

export type PaymentRecord = {
  id: string;
  signup_id: string;
  amount_cents: number;
  currency: string;
  status: string;
};

export type CreateAttemptResult = { attempt_id: string; payment_id: string; outcome: AttemptOutcome; already_existed: boolean };
export type AuthorizedResult =
  | { action: "capture_intent"; attempt_id: string; payment_id: string; signup_id: string; already_applied: boolean }
  | { action: "cancel_intent"; reason: string; attempt_id: string }
  | { action: "none"; reason: string; attempt_id: string };
export type ConfirmResult =
  | { action: "confirmed"; attempt_id: string; payment_id: string; signup_id: string; already_applied: boolean }
  | { action: "refund_duplicate"; attempt_id: string; payment_id: string }
  | { action: "refund_released"; reason: string; attempt_id: string; payment_id: string };
export type ReleaseResult = { action: "released" | "none"; attempt_id: string; outcome: string };
export type RefundResult = { payment_id: string; status: string; amount_refunded_cents: number; already_applied: boolean };

export type SignupPaymentStore = {
  recordProviderEvent(input: {
    eventId: string;
    clubId: string;
    environment: SignupLedgerEnvironment;
    eventType: string;
    occurredAt: string;
    payloadDigest: string;
  }): Promise<{ alreadyReceived: boolean; outcome: ProviderEventOutcome }>;
  finishProviderEvent(eventId: string, outcome: Exclude<ProviderEventOutcome, "received">, rejectionCode?: string): Promise<void>;
  createAttempt(input: {
    clubId: string;
    signupId: string;
    environment: SignupLedgerEnvironment;
    checkoutSessionId: string;
    captureMode: "automatic" | "manual";
    expiresAt: string;
    methodId: string | null;
  }): Promise<CreateAttemptResult>;
  recordAuthorized(input: {
    clubId: string;
    checkoutSessionId: string;
    paymentIntentId: string;
    captureBefore: string | null;
    eventId: string | null;
  }): Promise<AuthorizedResult>;
  markCapturing(clubId: string, attemptId: string): Promise<void>;
  confirmCaptured(input: {
    clubId: string;
    paymentIntentId: string;
    checkoutSessionId: string | null;
    eventId: string | null;
  }): Promise<ConfirmResult>;
  releaseAttempt(input: {
    clubId: string;
    outcome: ReleaseOutcome;
    checkoutSessionId: string | null;
    paymentIntentId: string | null;
    eventId: string | null;
    reason: string;
  }): Promise<ReleaseResult>;
  applyRefund(input: {
    clubId: string;
    paymentIntentId: string;
    amountRefundedCents: number;
    eventId: string;
  }): Promise<RefundResult>;
  findConnectByClub(clubId: string): Promise<ConnectAccountRecord | null>;
  findAttemptByIntent(paymentIntentId: string): Promise<AttemptRecord | null>;
  findAttemptByCheckout(clubId: string, checkoutSessionId: string): Promise<AttemptRecord | null>;
  /** The newest checkout attempt for one payment, whatever its outcome. */
  findLatestAttempt(clubId: string, paymentId: string): Promise<AttemptRecord | null>;
  findPaymentForSignup(clubId: string, signupId: string): Promise<{ id: string } | null>;
  findPayment(clubId: string, paymentId: string): Promise<PaymentRecord | null>;
  findPaymentByProviderId(clubId: string, providerPaymentId: string): Promise<PaymentRecord | null>;
  listReconcileCandidates(input: {
    environment: SignupLedgerEnvironment;
    limit: number;
    openBefore: string;
    authorizedBefore: string;
    captureBeforeBy: string;
    capturingBefore: string;
    now: string;
  }): Promise<AttemptRecord[]>;
};

const ATTEMPT_COLUMNS =
  "id,club_id,payment_id,environment,provider_checkout_id,provider_payment_intent_id,capture_mode,outcome,expires_at,capture_before,created_at";
const PAYMENT_COLUMNS = "id,signup_id,amount_cents,currency,status";

function databaseError(error: NonNullable<DatabaseError>): SignupPaymentRpcError {
  const message = (error.message ?? "").trim();
  return new SignupPaymentRpcError(/^[A-Z][A-Z0-9_]*$/.test(message) ? message : "DATABASE_OPERATION_FAILED", error.code ?? null);
}

function objectResult<T>(data: unknown): T {
  if (!data || typeof data !== "object") throw new SignupPaymentRpcError("DATABASE_OPERATION_FAILED", null);
  return data as T;
}

/**
 * A payment took or freed a spot, so the club's program and tryout pages may say "Full" wrongly. The
 * payment is already recorded: a cache failure must not fail it, and those pages expire on their own.
 */
function spotsChanged(clubId: string): void {
  try {
    revalidateClub(clubId);
  } catch {
    console.warn("signup payment: public pages not refreshed", { clubId });
  }
}

/** The store over the M1b RPCs. Defaults to the service-role client, created on first use. */
export function createSignupPaymentStore(client?: SignupPaymentsClient): SignupPaymentStore {
  let resolved = client;
  const onzio = () => {
    resolved ??= createServiceRoleClient() as unknown as SignupPaymentsClient;
    return resolved.schema("onzio");
  };
  const table = (name: string) => onzio().from(name) as SelectQuery;

  async function call(name: string, args: Record<string, unknown>): Promise<unknown> {
    // Absent optional arguments take the SQL default (null).
    const defined = Object.fromEntries(Object.entries(args).filter(([, value]) => value !== undefined));
    const { data, error } = await onzio().rpc(name, defined);
    if (error) throw databaseError(error);
    return data;
  }

  async function read<T>(query: PromiseLike<RpcResult>): Promise<T> {
    const { data, error } = await query;
    if (error) throw databaseError(error);
    return data as T;
  }

  return {
    async recordProviderEvent(input) {
      const result = objectResult<{ already_received?: unknown; outcome?: unknown }>(
        await call("record_payment_provider_event", {
          p_provider: PROVIDER,
          p_event_id: input.eventId,
          p_club_id: input.clubId,
          p_environment: input.environment,
          p_event_type: input.eventType,
          p_occurred_at: input.occurredAt,
          p_payload_digest: input.payloadDigest,
        }),
      );
      const outcome = result.outcome;
      if (outcome !== "received" && outcome !== "applied" && outcome !== "ignored" && outcome !== "rejected") {
        throw new SignupPaymentRpcError("DATABASE_OPERATION_FAILED", null);
      }
      return { alreadyReceived: result.already_received === true, outcome };
    },
    async finishProviderEvent(eventId, outcome, rejectionCode) {
      await call("finish_payment_provider_event", {
        p_provider: PROVIDER,
        p_event_id: eventId,
        p_outcome: outcome,
        p_rejection_code: rejectionCode,
      });
    },
    async createAttempt(input) {
      return objectResult<CreateAttemptResult>(
        await call("create_payment_attempt", {
          p_club_id: input.clubId,
          p_signup_id: input.signupId,
          p_provider: PROVIDER,
          p_environment: input.environment,
          p_provider_checkout_id: input.checkoutSessionId,
          p_capture_mode: input.captureMode,
          p_expires_at: input.expiresAt,
          p_method_id: input.methodId ?? undefined,
        }),
      );
    },
    async recordAuthorized(input) {
      const result = objectResult<AuthorizedResult>(
        await call("record_payment_attempt_authorized", {
          p_club_id: input.clubId,
          p_provider: PROVIDER,
          p_provider_checkout_id: input.checkoutSessionId,
          p_provider_payment_intent_id: input.paymentIntentId,
          // Required argument: null when Stripe reported no authorization expiry.
          p_capture_before: input.captureBefore,
          p_provider_event_id: input.eventId ?? undefined,
        }),
      );
      if (result.action === "capture_intent" && !result.already_applied) spotsChanged(input.clubId);
      return result;
    },
    async markCapturing(clubId, attemptId) {
      await call("mark_payment_attempt_capturing", { p_club_id: clubId, p_attempt_id: attemptId });
    },
    async confirmCaptured(input) {
      const result = objectResult<ConfirmResult>(
        await call("confirm_payment_attempt_captured", {
          p_club_id: input.clubId,
          p_provider: PROVIDER,
          p_provider_payment_intent_id: input.paymentIntentId,
          p_provider_checkout_id: input.checkoutSessionId ?? undefined,
          p_provider_event_id: input.eventId ?? undefined,
        }),
      );
      if (result.action === "confirmed" && !result.already_applied) spotsChanged(input.clubId);
      return result;
    },
    async releaseAttempt(input) {
      const result = objectResult<ReleaseResult>(
        await call("release_payment_attempt", {
          p_club_id: input.clubId,
          p_provider: PROVIDER,
          p_outcome: input.outcome,
          p_provider_checkout_id: input.checkoutSessionId ?? undefined,
          p_provider_payment_intent_id: input.paymentIntentId ?? undefined,
          p_provider_event_id: input.eventId ?? undefined,
          p_reason: input.reason,
        }),
      );
      if (result.action === "released") spotsChanged(input.clubId);
      return result;
    },
    async applyRefund(input) {
      return objectResult<RefundResult>(
        await call("apply_provider_refund_event", {
          p_club_id: input.clubId,
          p_provider: PROVIDER,
          p_provider_payment_id: input.paymentIntentId,
          p_amount_refunded_cents: input.amountRefundedCents,
          p_provider_event_id: input.eventId,
          // A refund never silently cancels the participant's spot.
          p_release_spot: false,
        }),
      );
    },
    async findConnectByClub(clubId) {
      return read<ConnectAccountRecord | null>(
        table("club_stripe_connect")
          .select("club_id,stripe_account_id,environment,charges_enabled")
          .eq("club_id", clubId)
          .maybeSingle(),
      );
    },
    async findAttemptByIntent(paymentIntentId) {
      return read<AttemptRecord | null>(
        table("signup_payment_attempts")
          .select(ATTEMPT_COLUMNS)
          .eq("provider", PROVIDER)
          .eq("provider_payment_intent_id", paymentIntentId)
          .maybeSingle(),
      );
    },
    async findAttemptByCheckout(clubId, checkoutSessionId) {
      return read<AttemptRecord | null>(
        table("signup_payment_attempts")
          .select(ATTEMPT_COLUMNS)
          .eq("club_id", clubId)
          .eq("provider", PROVIDER)
          .eq("provider_checkout_id", checkoutSessionId)
          .maybeSingle(),
      );
    },
    async findLatestAttempt(clubId, paymentId) {
      return read<AttemptRecord | null>(
        table("signup_payment_attempts")
          .select(ATTEMPT_COLUMNS)
          .eq("club_id", clubId)
          .eq("provider", PROVIDER)
          .eq("payment_id", paymentId)
          .order("created_at", { ascending: false })
          .limit(1)
          .maybeSingle(),
      );
    },
    async findPaymentForSignup(clubId, signupId) {
      return read<{ id: string } | null>(
        table("signup_payments").select("id").eq("club_id", clubId).eq("signup_id", signupId).maybeSingle(),
      );
    },
    async findPayment(clubId, paymentId) {
      return read<PaymentRecord | null>(
        table("signup_payments").select(PAYMENT_COLUMNS).eq("club_id", clubId).eq("id", paymentId).maybeSingle(),
      );
    },
    async findPaymentByProviderId(clubId, providerPaymentId) {
      return read<PaymentRecord | null>(
        table("signup_payments")
          .select(PAYMENT_COLUMNS)
          .eq("club_id", clubId)
          .eq("provider", PROVIDER)
          .eq("provider_payment_id", providerPaymentId)
          .maybeSingle(),
      );
    },
    async listReconcileCandidates(input) {
      const rows = await read<AttemptRecord[] | null>(
        table("signup_payment_attempts")
          .select(ATTEMPT_COLUMNS)
          .eq("provider", PROVIDER)
          .eq("environment", input.environment)
          .in("outcome", ["open", "authorized", "capturing"])
          .or(
            [
              `and(outcome.eq.open,or(expires_at.lte.${input.now},created_at.lte.${input.openBefore}))`,
              `and(outcome.eq.authorized,or(created_at.lte.${input.authorizedBefore},capture_before.lte.${input.captureBeforeBy}))`,
              `and(outcome.eq.capturing,created_at.lte.${input.capturingBefore})`,
            ].join(","),
          )
          .order("created_at", { ascending: true })
          .limit(input.limit),
      );
      return Array.isArray(rows) ? rows : [];
    },
  };
}

// ---- Stripe surface ---------------------------------------------------------------------------

/** The Stripe calls this module makes; always on the connected account. */
export type SignupStripeClient = {
  checkout: {
    sessions: Pick<Stripe["checkout"]["sessions"], "create" | "retrieve" | "list" | "expire">;
  };
  paymentIntents: Pick<Stripe["paymentIntents"], "retrieve" | "capture" | "cancel">;
  refunds: Pick<Stripe["refunds"], "create">;
  charges: Pick<Stripe["charges"], "retrieve">;
};

export const SESSION_EXPAND = ["payment_intent", "payment_intent.latest_charge"];

/** Authorization expiry from the expanded latest charge (Unix seconds), never a hardcoded window. */
export function captureBeforeIso(intent: Pick<Stripe.PaymentIntent, "latest_charge">): string | null {
  const charge = intent.latest_charge;
  if (!charge || typeof charge === "string") return null;
  const card = charge.payment_method_details?.card as { capture_before?: unknown } | null | undefined;
  const seconds = card?.capture_before;
  return typeof seconds === "number" && Number.isFinite(seconds) ? new Date(seconds * 1000).toISOString() : null;
}

function intentFrom(value: string | Stripe.PaymentIntent | null): Stripe.PaymentIntent | null {
  return value && typeof value === "object" ? value : null;
}

function intentIdFrom(value: string | Stripe.PaymentIntent | null): string | null {
  if (typeof value === "string") return value || null;
  return value?.id ?? null;
}

function isSignupMetadata(metadata: Stripe.Metadata | null | undefined): boolean {
  return metadata?.onzio_flow === SIGNUP_FLOW;
}

// Stripe errors after which a capture can never succeed; the intent is re-read to settle.
const PERMANENT_CAPTURE_CODES = new Set([
  "charge_expired_for_capture",
  "payment_intent_unexpected_state",
  "amount_too_large",
  "resource_missing",
]);

function stripeCode(error: unknown): string | null {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" ? code : null;
}

function log(level: "info" | "warn" | "error", fields: Record<string, unknown>) {
  const line = JSON.stringify(fields);
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.info(line);
}

// ---- Settlement engine (shared by the webhook and the reconcile cron) -------------------------

export type SettlementAction = "confirmed" | "captured" | "cancelled" | "expired" | "refunded" | "none";
export type Settlement = { action: SettlementAction; reason?: string; attemptId?: string };

export type SettlementContext = {
  store: SignupPaymentStore;
  stripe: SignupStripeClient;
  clubId: string;
  stripeAccountId: string;
  /** The Stripe event being applied; null from the reconcile cron. */
  eventId: string | null;
  now?: () => number;
};

function releaseOutcomeFor(intent: Pick<Stripe.PaymentIntent, "cancellation_reason">): "expired" | "cancelled" {
  return intent.cancellation_reason === "automatic" ? "expired" : "cancelled";
}

/** Voids an authorization. An intent that is already canceled counts as done. */
async function cancelIntent(ctx: SettlementContext, intentId: string, attemptId: string): Promise<void> {
  try {
    await ctx.stripe.paymentIntents.cancel(
      intentId,
      { cancellation_reason: "abandoned" },
      { stripeAccount: ctx.stripeAccountId, idempotencyKey: `signup-cancel:${ctx.clubId}:${attemptId}` },
    );
  } catch (error) {
    const current = await ctx.stripe.paymentIntents.retrieve(intentId, {}, { stripeAccount: ctx.stripeAccountId });
    if (current.status !== "canceled") throw error;
  }
}

/** Refunds money that arrived for an attempt that cannot keep a spot. Idempotent per attempt. */
async function refundIntent(ctx: SettlementContext, intentId: string, attemptId: string): Promise<void> {
  try {
    await ctx.stripe.refunds.create(
      { payment_intent: intentId },
      { stripeAccount: ctx.stripeAccountId, idempotencyKey: `signup-auto-refund:${ctx.clubId}:${attemptId}` },
    );
  } catch (error) {
    if (stripeCode(error) !== "charge_already_refunded") throw error;
  }
}

/** confirm_payment_attempt_captured, then refund a duplicate or released payment. */
export async function confirmCapturedAndSettle(
  ctx: SettlementContext,
  intentId: string,
  checkoutSessionId: string | null,
): Promise<Settlement> {
  const result = await ctx.store.confirmCaptured({
    clubId: ctx.clubId,
    paymentIntentId: intentId,
    checkoutSessionId,
    eventId: ctx.eventId,
  });
  if (result.action === "confirmed") return { action: "confirmed", attemptId: result.attempt_id };

  await refundIntent(ctx, intentId, result.attempt_id);
  const reason = result.action === "refund_duplicate" ? "DUPLICATE_PAYMENT" : result.reason;
  if (result.action === "refund_released") {
    // An open attempt keeps no spot once refunded; close it so the reconcile cron stops returning to it.
    await ctx.store.releaseAttempt({
      clubId: ctx.clubId,
      outcome: "cancelled",
      checkoutSessionId,
      paymentIntentId: intentId,
      eventId: ctx.eventId,
      reason: `refunded_${reason.toLowerCase()}`,
    });
  }
  log("warn", {
    event: "signup_payment.auto_refund",
    clubId: ctx.clubId,
    attemptId: result.attempt_id,
    action: result.action,
    code: reason,
  });
  return { action: "refunded", reason, attemptId: result.attempt_id };
}

/** Releases the hold for an intent Stripe canceled (expired authorization or a voided one). */
export async function releaseCanceledIntent(
  ctx: SettlementContext,
  intent: Pick<Stripe.PaymentIntent, "id" | "cancellation_reason">,
  checkoutSessionId: string | null,
): Promise<Settlement> {
  const outcome = releaseOutcomeFor(intent);
  const result = await ctx.store.releaseAttempt({
    clubId: ctx.clubId,
    outcome,
    checkoutSessionId,
    paymentIntentId: intent.id,
    eventId: ctx.eventId,
    reason: intent.cancellation_reason ?? "payment_intent_canceled",
  });
  return result.action === "released"
    ? { action: outcome, attemptId: result.attempt_id }
    : { action: "none", reason: "ALREADY_SETTLED", attemptId: result.attempt_id };
}

/**
 * Capture an authorization whose attempt holds the spot: mark capturing, capture with a per-attempt
 * idempotency key, then confirm. A crash anywhere in between is safe to repeat.
 */
async function captureAndConfirm(
  ctx: SettlementContext,
  intent: Stripe.PaymentIntent,
  attemptId: string,
  checkoutSessionId: string | null,
): Promise<Settlement> {
  await ctx.store.markCapturing(ctx.clubId, attemptId);
  let captured: Stripe.PaymentIntent;
  try {
    captured = await ctx.stripe.paymentIntents.capture(
      intent.id,
      {},
      { stripeAccount: ctx.stripeAccountId, idempotencyKey: `signup-capture:${ctx.clubId}:${attemptId}` },
    );
  } catch (error) {
    const code = stripeCode(error);
    if (!code || !PERMANENT_CAPTURE_CODES.has(code)) throw error;
    const current = await ctx.stripe.paymentIntents.retrieve(intent.id, {}, { stripeAccount: ctx.stripeAccountId });
    if (current.status === "succeeded") return confirmCapturedAndSettle(ctx, intent.id, checkoutSessionId);
    if (current.status === "canceled") {
      const result = await ctx.store.releaseAttempt({
        clubId: ctx.clubId,
        outcome: "expired",
        checkoutSessionId,
        paymentIntentId: intent.id,
        eventId: ctx.eventId,
        reason: code,
      });
      return { action: result.action === "released" ? "expired" : "none", reason: code, attemptId };
    }
    throw error;
  }
  if (captured.status !== "succeeded") {
    // Still settling at Stripe; payment_intent.succeeded or the reconcile cron confirms it.
    return { action: "none", reason: "CAPTURE_PENDING", attemptId };
  }
  const settled = await confirmCapturedAndSettle(ctx, intent.id, checkoutSessionId);
  return settled.action === "confirmed" ? { ...settled, action: "captured" } : settled;
}

/** Manual capture: hold the spot (or learn it is gone), then capture or void the authorization. */
export async function authorizeAndSettle(
  ctx: SettlementContext,
  intent: Stripe.PaymentIntent,
  checkoutSessionId: string,
): Promise<Settlement> {
  const now = (ctx.now ?? Date.now)();
  const captureBefore = captureBeforeIso(intent);
  if (captureBefore !== null && Date.parse(captureBefore) <= now) {
    // The authorization can no longer be captured: void it and release the attempt.
    const attempt = await ctx.store.findAttemptByIntent(intent.id);
    await cancelIntent(ctx, intent.id, attempt?.id ?? checkoutSessionId);
    const result = await ctx.store.releaseAttempt({
      clubId: ctx.clubId,
      outcome: "expired",
      checkoutSessionId,
      paymentIntentId: intent.id,
      eventId: ctx.eventId,
      reason: "capture_window_passed",
    });
    return { action: result.action === "released" ? "expired" : "none", reason: "CAPTURE_WINDOW_PASSED", attemptId: result.attempt_id };
  }

  const authorized = await ctx.store.recordAuthorized({
    clubId: ctx.clubId,
    checkoutSessionId,
    paymentIntentId: intent.id,
    captureBefore,
    eventId: ctx.eventId,
  });
  if (authorized.action === "cancel_intent") {
    await cancelIntent(ctx, intent.id, authorized.attempt_id);
    log("info", {
      event: "signup_payment.authorization_voided",
      clubId: ctx.clubId,
      attemptId: authorized.attempt_id,
      code: authorized.reason,
    });
    return { action: "cancelled", reason: authorized.reason, attemptId: authorized.attempt_id };
  }
  if (authorized.action === "none") return { action: "none", reason: authorized.reason, attemptId: authorized.attempt_id };
  return captureAndConfirm(ctx, intent, authorized.attempt_id, checkoutSessionId);
}

/** Settles an intent by its canonical status. Unsettled statuses are left for a later event. */
export async function settleIntent(
  ctx: SettlementContext,
  intent: Stripe.PaymentIntent,
  checkoutSessionId: string | null,
  amountCents: number,
): Promise<Settlement> {
  if (intent.status === "succeeded") return confirmCapturedAndSettle(ctx, intent.id, checkoutSessionId);
  if (intent.status === "canceled") return releaseCanceledIntent(ctx, intent, checkoutSessionId);
  if (intent.status === "requires_capture") {
    if (intent.amount_capturable !== amountCents) fail("SIGNUP_CAPTURABLE_AMOUNT_MISMATCH");
    if (!checkoutSessionId) fail("CHECKOUT_SESSION_REQUIRED");
    return authorizeAndSettle(ctx, intent, checkoutSessionId);
  }
  return { action: "none", reason: "PAYMENT_INTENT_NOT_SETTLED" };
}

// ---- Canonical validation ---------------------------------------------------------------------

type CanonicalScope = { clubId: string; ledgerEnvironment: SignupLedgerEnvironment };

/** Shared metadata invariants; returns the payment the object pays for. */
async function validateMetadata(
  store: SignupPaymentStore,
  scope: CanonicalScope,
  metadata: Stripe.Metadata | null | undefined,
): Promise<PaymentRecord> {
  if (!isSignupMetadata(metadata)) fail("SIGNUP_FLOW_MISMATCH");
  if (metadata?.onzio_club_id !== scope.clubId) fail("SIGNUP_CLUB_MISMATCH");
  if (metadata?.onzio_ledger_environment !== scope.ledgerEnvironment) fail("SIGNUP_ENVIRONMENT_MISMATCH");
  const paymentId = metadata?.onzio_payment_id;
  if (!paymentId) fail("SIGNUP_PAYMENT_METADATA_REQUIRED");
  const payment = await store.findPayment(scope.clubId, paymentId);
  if (!payment) fail("SIGNUP_PAYMENT_NOT_FOUND");
  if (metadata?.onzio_signup_id !== payment.signup_id) fail("SIGNUP_PAYMENT_MISMATCH");
  if (payment.currency !== "usd") fail("SIGNUP_CURRENCY_MISMATCH");
  return payment;
}

export async function validateCanonicalSession(
  store: SignupPaymentStore,
  scope: CanonicalScope,
  session: Stripe.Checkout.Session,
): Promise<{ payment: PaymentRecord; intent: Stripe.PaymentIntent }> {
  const payment = await validateMetadata(store, scope, session.metadata);
  if (session.client_reference_id !== payment.signup_id) fail("SIGNUP_PAYMENT_MISMATCH");
  if (session.mode !== "payment") fail("SIGNUP_CHECKOUT_MODE_MISMATCH");
  if (session.currency !== "usd") fail("SIGNUP_CURRENCY_MISMATCH");
  if (session.amount_total !== payment.amount_cents) fail("SIGNUP_AMOUNT_MISMATCH");
  const intent = intentFrom(session.payment_intent);
  if (!intent) fail("PAYMENT_INTENT_REQUIRED");
  validateIntentFields(scope, intent, payment);
  return { payment, intent };
}

function validateIntentFields(scope: CanonicalScope, intent: Stripe.PaymentIntent, payment: PaymentRecord) {
  if (!isSignupMetadata(intent.metadata)) fail("SIGNUP_FLOW_MISMATCH");
  if (intent.metadata.onzio_club_id !== scope.clubId) fail("SIGNUP_CLUB_MISMATCH");
  if (intent.metadata.onzio_ledger_environment !== scope.ledgerEnvironment) fail("SIGNUP_ENVIRONMENT_MISMATCH");
  if (intent.metadata.onzio_payment_id !== payment.id) fail("SIGNUP_PAYMENT_MISMATCH");
  if (intent.currency !== "usd") fail("SIGNUP_CURRENCY_MISMATCH");
  if (intent.amount !== payment.amount_cents) fail("SIGNUP_AMOUNT_MISMATCH");
}

export async function validateCanonicalIntent(
  store: SignupPaymentStore,
  scope: CanonicalScope,
  intent: Stripe.PaymentIntent,
): Promise<PaymentRecord> {
  const payment = await validateMetadata(store, scope, intent.metadata);
  validateIntentFields(scope, intent, payment);
  return payment;
}

// ---- Webhook handlers -------------------------------------------------------------------------

export type SignupWebhookResult = { status: 200 | 500; body: Record<string, unknown> };

export type SignupWebhookInput = {
  event: Pick<Stripe.Event, "id" | "type" | "created" | "data">;
  stripe: SignupStripeClient;
  stripeAccountId: string;
  /** The club that owns the verified connected account. */
  clubId: string;
  ledgerEnvironment: SignupLedgerEnvironment;
  /** SHA-256 of signupEventDigestSource(event). */
  payloadDigest: string;
  store?: SignupPaymentStore;
  now?: () => number;
};

/**
 * The part of an event that never changes between Stripe redeliveries. The raw body does change
 * (pending_webhooks, request), and record_payment_provider_event refuses a second digest for the
 * same event id, which would block the crash-recovery retry it exists to allow.
 */
export function signupEventDigestSource(
  event: Pick<Stripe.Event, "id" | "type" | "created" | "account" | "livemode" | "data">,
): string {
  return JSON.stringify({
    id: event.id,
    type: event.type,
    created: event.created,
    account: event.account ?? null,
    livemode: event.livemode,
    data: event.data,
  });
}

/**
 * Whether the Connect webhook must route this event to sign-ups before the legacy registration path.
 * payment_intent.* events are always sign-ups' (the handlers ignore non-sign-ups intents); a checkout
 * session is sign-ups' when its signed payload carries the flow marker. Refunds are classified
 * canonically by isSignupRefundCharge once the connected account is known.
 */
export function isSignupConnectEvent(event: Pick<Stripe.Event, "type" | "data">): boolean {
  if (event.type === "payment_intent.succeeded" || event.type === "payment_intent.canceled") return true;
  if (event.type !== "checkout.session.completed") return false;
  const object = event.data.object as unknown as { metadata?: Stripe.Metadata | null } | null;
  return isSignupMetadata(object?.metadata);
}

/** The canonical charge for a refund event, with its intent expanded. */
export function retrieveRefundCharge(stripe: SignupStripeClient, chargeId: string, stripeAccountId: string) {
  return stripe.charges.retrieve(chargeId, { expand: ["payment_intent"] }, { stripeAccount: stripeAccountId });
}

/**
 * A refund belongs to sign-ups by its charge or intent metadata or, failing both, by a recorded
 * sign-ups payment for the intent. `isRegistrationPayment` lets a registration refund skip the
 * sign-ups lookup entirely.
 */
export async function isSignupRefundCharge(
  charge: Stripe.Charge,
  clubId: string,
  options: {
    isRegistrationPayment?: (paymentIntentId: string) => Promise<boolean>;
    store?: SignupPaymentStore;
  } = {},
): Promise<boolean> {
  if (isSignupMetadata(charge.metadata)) return true;
  if (isSignupMetadata(intentFrom(charge.payment_intent)?.metadata)) return true;
  const intentId = intentIdFrom(charge.payment_intent);
  if (!intentId) return false;
  if (options.isRegistrationPayment && (await options.isRegistrationPayment(intentId))) return false;
  const store = options.store ?? createSignupPaymentStore();
  return (await store.findPaymentByProviderId(clubId, intentId)) !== null;
}

type Applied = { outcome: "applied" | "ignored"; code?: string; settlement?: Settlement };

/** A canonical read that fails before the event is claimed answers 500 so Stripe redelivers. */
async function guarded(
  input: SignupWebhookInput,
  run: () => Promise<SignupWebhookResult>,
): Promise<SignupWebhookResult> {
  try {
    return await run();
  } catch (error) {
    log("error", {
      event: "signup_payment.webhook",
      eventId: input.event.id,
      eventType: input.event.type,
      clubId: input.clubId,
      outcome: "failed",
      code: errorCode(error),
    });
    return { status: 500, body: { error: "SIGNUP_EVENT_PROCESSING_FAILED" } };
  }
}

/** Claim the event, run the transition, finish the event. The shared inbox discipline. */
async function processEvent(
  input: SignupWebhookInput,
  store: SignupPaymentStore,
  apply: () => Promise<Applied>,
): Promise<SignupWebhookResult> {
  const { event, clubId } = input;
  const base = { event: "signup_payment.webhook", eventId: event.id, eventType: event.type, clubId };
  let claim: { alreadyReceived: boolean; outcome: ProviderEventOutcome };
  try {
    claim = await store.recordProviderEvent({
      eventId: event.id,
      clubId,
      environment: input.ledgerEnvironment,
      eventType: event.type,
      occurredAt: new Date(event.created * 1000).toISOString(),
      payloadDigest: input.payloadDigest,
    });
  } catch (error) {
    if (rpcCode(error) === "PAYLOAD_DIGEST_MISMATCH") {
      log("error", { ...base, outcome: "rejected", code: "PAYLOAD_DIGEST_MISMATCH" });
      return { status: 200, body: { received: true, rejected: "PAYLOAD_DIGEST_MISMATCH" } };
    }
    log("error", { ...base, outcome: "failed", code: errorCode(error) });
    return { status: 500, body: { error: "SIGNUP_EVENT_PROCESSING_FAILED" } };
  }
  if (claim.alreadyReceived && claim.outcome !== "received") {
    return { status: 200, body: { received: true, duplicate: true, outcome: claim.outcome } };
  }
  // already_received with outcome "received": an earlier delivery stopped mid-flight; every step is
  // idempotent, so finish it now.

  try {
    const applied = await apply();
    // rejection_code records why an event was ignored; an applied event carries none.
    await store.finishProviderEvent(event.id, applied.outcome, applied.outcome === "ignored" ? applied.code : undefined);
    log("info", {
      ...base,
      outcome: applied.outcome,
      action: applied.settlement?.action,
      attemptId: applied.settlement?.attemptId,
      code: applied.code ?? applied.settlement?.reason,
      resumed: claim.alreadyReceived,
    });
    return {
      status: 200,
      body: {
        received: true,
        outcome: applied.outcome,
        ...(applied.settlement ? { action: applied.settlement.action } : {}),
        ...(applied.code ? { code: applied.code } : {}),
      },
    };
  } catch (error) {
    const code = errorCode(error);
    const deterministic = error instanceof SignupPaymentContractError ||
      (error instanceof SignupPaymentRpcError && DETERMINISTIC_RPC_CODES.has(error.code));
    if (!deterministic) {
      // Transient (network, Stripe 5xx, database): leave the event "received" so Stripe redelivers;
      // the reconcile cron is the backstop.
      log("error", { ...base, outcome: "failed", code });
      return { status: 500, body: { error: "SIGNUP_EVENT_PROCESSING_FAILED" } };
    }
    try {
      await store.finishProviderEvent(event.id, "rejected", code);
    } catch (finishError) {
      log("error", { ...base, outcome: "failed", code: errorCode(finishError) });
      return { status: 500, body: { error: "SIGNUP_EVENT_PROCESSING_FAILED" } };
    }
    log("warn", { ...base, outcome: "rejected", code });
    return { status: 200, body: { received: true, rejected: code } };
  }
}

// A completed checkout with no recorded attempt is retried for this long (the attempt may still be
// committing); after that the money is voided, because no attempt can ever hold its spot.
const ORPHAN_CHECKOUT_GRACE_MS = 10 * 60 * 1000;

export function handleSignupCheckoutCompleted(input: SignupWebhookInput): Promise<SignupWebhookResult> {
  return guarded(input, () => checkoutCompleted(input));
}

async function checkoutCompleted(input: SignupWebhookInput): Promise<SignupWebhookResult> {
  const store = input.store ?? createSignupPaymentStore();
  const opts = { stripeAccount: input.stripeAccountId };
  const eventSession = input.event.data.object as Stripe.Checkout.Session;
  const session = await input.stripe.checkout.sessions.retrieve(eventSession.id, { expand: SESSION_EXPAND }, opts);

  return processEvent(input, store, async () => {
    const scope = { clubId: input.clubId, ledgerEnvironment: input.ledgerEnvironment };
    const { payment, intent } = await validateCanonicalSession(store, scope, session);
    if (session.status !== "complete") return { outcome: "ignored", code: "CHECKOUT_SESSION_NOT_COMPLETE" };
    const ctx = settlementContext(input, store);
    const now = (input.now ?? Date.now)();
    try {
      const settlement = await settleIntent(ctx, intent, session.id, payment.amount_cents);
      if (settlement.action === "none" && settlement.reason === "PAYMENT_INTENT_NOT_SETTLED") {
        // Delayed payment still processing: no RPC ran, so an orphan checkout (no recorded attempt)
        // would otherwise be marked applied and never refunded once the intent succeeds.
        const attempt = await store.findAttemptByCheckout(input.clubId, session.id);
        if (!attempt) {
          if (now - input.event.created * 1000 < ORPHAN_CHECKOUT_GRACE_MS) {
            throw new SignupPaymentRpcError("ATTEMPT_NOT_FOUND", "P0002");
          }
          // payment_intent.succeeded owns the refund once the money actually arrives.
          return { outcome: "ignored", code: "ORPHAN_CHECKOUT_UNSETTLED" };
        }
      }
      return { outcome: "applied", settlement };
    } catch (error) {
      if (rpcCode(error) !== "ATTEMPT_NOT_FOUND") throw error;
      if (now - input.event.created * 1000 < ORPHAN_CHECKOUT_GRACE_MS) throw error;
      // Orphan checkout: the attempt was never recorded (its compensating expire also failed).
      if (intent.status === "requires_capture") await cancelIntent(ctx, intent.id, session.id);
      else if (intent.status === "succeeded") await refundIntent(ctx, intent.id, session.id);
      fail("ATTEMPT_NOT_FOUND");
    }
  });
}

function settlementContext(input: SignupWebhookInput, store: SignupPaymentStore): SettlementContext {
  return {
    store,
    stripe: input.stripe,
    clubId: input.clubId,
    stripeAccountId: input.stripeAccountId,
    eventId: input.event.id,
    now: input.now,
  };
}

/** The checkout session an intent belongs to, for an attempt that does not know its intent yet. */
async function checkoutSessionForIntent(
  store: SignupPaymentStore,
  stripe: SignupStripeClient,
  intentId: string,
  stripeAccountId: string,
): Promise<string | null> {
  const attempt = await store.findAttemptByIntent(intentId);
  if (attempt) return attempt.provider_checkout_id;
  const sessions = await stripe.checkout.sessions.list({ payment_intent: intentId, limit: 1 }, { stripeAccount: stripeAccountId });
  return sessions.data[0]?.id ?? null;
}

/**
 * payment_intent.succeeded for an intent with no recorded attempt. When its checkout session has no
 * attempt either, the checkout is an orphan whose money is refunded once the grace window (measured
 * from the session's creation) has passed; inside it the event is retried. Returns normally (the
 * caller ignores the event) when no session exists or an attempt is recorded for the session.
 */
async function refundOrphanSuccess(
  input: SignupWebhookInput,
  store: SignupPaymentStore,
  intentId: string,
  checkoutSessionId: string | null,
  notFound: unknown,
): Promise<void> {
  const opts = { stripeAccount: input.stripeAccountId };
  let session: { id: string; created: number } | undefined;
  if (checkoutSessionId) {
    session = await input.stripe.checkout.sessions.retrieve(checkoutSessionId, {}, opts);
  } else {
    session = (await input.stripe.checkout.sessions.list({ payment_intent: intentId, limit: 1 }, opts)).data[0];
  }
  if (!session) return;
  if (await store.findAttemptByCheckout(input.clubId, session.id)) return;
  const now = (input.now ?? Date.now)();
  if (now - session.created * 1000 < ORPHAN_CHECKOUT_GRACE_MS) throw notFound;
  await refundIntent(settlementContext(input, store), intentId, session.id);
  log("warn", {
    event: "signup_payment.orphan_refunded",
    clubId: input.clubId,
    eventId: input.event.id,
    checkoutSessionId: session.id,
    paymentIntentId: intentId,
    code: "ATTEMPT_NOT_FOUND",
  });
  fail("ATTEMPT_NOT_FOUND");
}

type IntentSettler = (
  ctx: SettlementContext,
  intent: Stripe.PaymentIntent,
  checkoutSessionId: string | null,
) => Promise<Settlement>;

function handleIntentEvent(
  input: SignupWebhookInput,
  expand: string[],
  settle: IntentSettler,
  expectedStatus: Stripe.PaymentIntent.Status,
): Promise<SignupWebhookResult> {
  return guarded(input, () => intentEvent(input, expand, settle, expectedStatus));
}

async function intentEvent(
  input: SignupWebhookInput,
  expand: string[],
  settle: IntentSettler,
  expectedStatus: Stripe.PaymentIntent.Status,
): Promise<SignupWebhookResult> {
  const store = input.store ?? createSignupPaymentStore();
  const eventIntent = input.event.data.object as Stripe.PaymentIntent;
  const intent = await input.stripe.paymentIntents.retrieve(
    eventIntent.id,
    expand.length > 0 ? { expand } : {},
    { stripeAccount: input.stripeAccountId },
  );
  // Registration and other intents on the same account are not sign-ups' and leave no ledger row.
  if (!isSignupMetadata(intent.metadata)) return { status: 200, body: { received: true, ignored: true } };

  return processEvent(input, store, async () => {
    await validateCanonicalIntent(store, { clubId: input.clubId, ledgerEnvironment: input.ledgerEnvironment }, intent);
    if (intent.status !== expectedStatus) return { outcome: "ignored", code: "PAYMENT_INTENT_STATUS_CHANGED" };
    const checkoutSessionId = await checkoutSessionForIntent(store, input.stripe, intent.id, input.stripeAccountId);
    try {
      return { outcome: "applied", settlement: await settle(settlementContext(input, store), intent, checkoutSessionId) };
    } catch (error) {
      // No attempt for this intent: the checkout.session.completed handler owns orphan checkouts.
      if (rpcCode(error) !== "ATTEMPT_NOT_FOUND") throw error;
      if (expectedStatus === "succeeded") await refundOrphanSuccess(input, store, intent.id, checkoutSessionId, error);
      return { outcome: "ignored", code: "ATTEMPT_NOT_FOUND" };
    }
  });
}

/** Capture confirmed (ours, or an automatic capture), possibly before checkout.session.completed. */
export function handleSignupPaymentIntentSucceeded(input: SignupWebhookInput): Promise<SignupWebhookResult> {
  return handleIntentEvent(
    input,
    ["latest_charge"],
    (ctx, intent, checkoutSessionId) => confirmCapturedAndSettle(ctx, intent.id, checkoutSessionId),
    "succeeded",
  );
}

/** Authorization voided or expired at Stripe: release the hold. */
export function handleSignupPaymentIntentCanceled(input: SignupWebhookInput): Promise<SignupWebhookResult> {
  return handleIntentEvent(input, [], (ctx, intent, checkoutSessionId) => releaseCanceledIntent(ctx, intent, checkoutSessionId), "canceled");
}

/** Cumulative refund from the canonical charge. Never cancels the spot. */
export function handleSignupChargeRefunded(
  input: SignupWebhookInput & { charge: Stripe.Charge },
): Promise<SignupWebhookResult> {
  const store = input.store ?? createSignupPaymentStore();
  const { charge } = input;
  return guarded(input, () => processEvent(input, store, async () => {
    const intent = intentFrom(charge.payment_intent);
    const metadata = isSignupMetadata(charge.metadata) ? charge.metadata : intent?.metadata;
    if (isSignupMetadata(metadata)) {
      if (metadata?.onzio_club_id !== input.clubId) fail("SIGNUP_CLUB_MISMATCH");
      if (metadata?.onzio_ledger_environment !== input.ledgerEnvironment) fail("SIGNUP_ENVIRONMENT_MISMATCH");
    }
    const intentId = intentIdFrom(charge.payment_intent);
    if (!intentId) fail("PAYMENT_INTENT_REQUIRED");
    if (charge.currency !== "usd") fail("SIGNUP_CURRENCY_MISMATCH");
    if (!(charge.amount_refunded > 0)) fail("SIGNUP_REFUND_AMOUNT_INVALID");
    try {
      const result = await store.applyRefund({
        clubId: input.clubId,
        paymentIntentId: intentId,
        amountRefundedCents: charge.amount_refunded,
        eventId: input.event.id,
      });
      return { outcome: "applied", code: result.already_applied ? "ALREADY_APPLIED" : undefined };
    } catch (error) {
      // Our own refund of a duplicate or released payment: that intent never paid a sign-up.
      const code = rpcCode(error);
      if (code === "PAYMENT_NOT_FOUND" || code === "PAYMENT_NOT_PAID") return { outcome: "ignored", code };
      throw error;
    }
  }));
}
