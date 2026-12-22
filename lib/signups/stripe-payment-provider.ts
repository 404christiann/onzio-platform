import { randomUUID } from "node:crypto";
import type Stripe from "stripe";
import { getStripeClient } from "@/lib/stripe-client";
import { getStripeConnectRuntimeConfig } from "@/lib/stripe-config";
import type {
  CreateProviderCheckoutInput,
  CreateProviderCheckoutResult,
  PaymentProviderAdapter,
  ResumeProviderCheckoutResult,
} from "@/lib/signups/payment-provider";
import {
  createSignupPaymentStore,
  errorCode,
  SIGNUP_FLOW,
  type SignupLedgerEnvironment,
  type SignupPaymentStore,
  type SignupStripeClient,
} from "@/lib/signups/stripe-payment-service";

// Stripe Checkout for public sign-ups, on the club's connected account. Capped forms authorize only
// (manual capture, card only, Link hidden) so the spot is held before money moves. The attempt is
// recorded through onzio.create_payment_attempt (service_role only) the moment the session exists;
// if that fails the session is expired so no unrecorded checkout stays payable.

/** Stripe's 30-minute minimum Checkout Session lifetime, plus a minute for clock skew. */
export const SIGNUP_CHECKOUT_LIFETIME_SECONDS = 31 * 60;

export type StripeSignupPaymentProviderDependencies = {
  stripe?: () => SignupStripeClient;
  store?: () => SignupPaymentStore;
  config?: () => { ledgerEnvironment: SignupLedgerEnvironment };
  now?: () => number;
};

/**
 * Narrow typing for Checkout's `wallet_options.link.display`, so the field stays checked whether or
 * not the installed SDK declares it yet.
 */
type LinkWalletOptionsParam = { wallet_options?: { link?: { display?: "auto" | "never" } } };

export type SignupCheckoutSessionParams = Stripe.Checkout.SessionCreateParams & LinkWalletOptionsParam;

/**
 * Manual capture renders card only. `payment_method_types` keeps Bank, Klarna and other rails out;
 * `wallet_options.link.display = "never"` hides Link, which would bypass manual capture.
 */
function manualCaptureOptions(): Pick<SignupCheckoutSessionParams, "payment_method_types" | "wallet_options"> {
  return { payment_method_types: ["card"], wallet_options: { link: { display: "never" } } };
}

export function buildSignupCheckoutSessionParams(
  input: CreateProviderCheckoutInput,
  ledgerEnvironment: SignupLedgerEnvironment,
  nowMs: number,
): SignupCheckoutSessionParams {
  const metadata: Record<string, string> = {
    onzio_flow: SIGNUP_FLOW,
    onzio_club_id: input.clubId,
    onzio_signup_id: input.signupId,
    onzio_payment_id: input.paymentId,
    onzio_form_id: input.formId,
    onzio_ledger_environment: ledgerEnvironment,
    onzio_capture_mode: input.captureMode,
  };
  return {
    mode: "payment",
    currency: "usd",
    customer_email: input.contactEmail,
    client_reference_id: input.signupId,
    success_url: input.successUrl,
    cancel_url: input.cancelUrl,
    expires_at: Math.floor(nowMs / 1000) + SIGNUP_CHECKOUT_LIFETIME_SECONDS,
    line_items: [
      {
        quantity: 1,
        price_data: { currency: "usd", unit_amount: input.amountCents, product_data: { name: input.formTitle } },
      },
    ],
    metadata,
    payment_intent_data: { capture_method: input.captureMode, metadata },
    ...(input.captureMode === "manual" ? manualCaptureOptions() : {}),
  };
}

function log(level: "info" | "warn", fields: Record<string, unknown>) {
  const line = JSON.stringify({ event: "signup_payment.checkout", ...fields });
  if (level === "warn") console.warn(line);
  else console.info(line);
}

/** Outcomes where the provider holds or has taken money for the payment. */
const SETTLING_OUTCOMES: readonly string[] = ["authorized", "capturing", "captured"];
/** Final intent statuses of a completed session that took no money. */
const FAILED_INTENT_STATUSES: readonly string[] = ["canceled", "requires_payment_method"];

type StripeSignupDependencies = Pick<StripeSignupPaymentProviderDependencies, "stripe" | "store" | "config">;

type CheckoutContext = {
  store: SignupPaymentStore;
  stripe: SignupStripeClient;
  stripeAccount: string;
  ledgerEnvironment: SignupLedgerEnvironment;
};

type OpenedCheckout =
  | { opened: true; checkoutUrl: string; checkoutId: string }
  | { opened: false; code: string };

/** The club's usable connected account, or the code that says why card payment is unavailable. */
async function connectClub(
  clubId: string,
  dependencies: StripeSignupDependencies,
): Promise<CheckoutContext | { code: string }> {
  let ledgerEnvironment: SignupLedgerEnvironment;
  try {
    ledgerEnvironment = (dependencies.config ?? getStripeConnectRuntimeConfig)().ledgerEnvironment;
  } catch (error) {
    return { code: errorCode(error) };
  }
  const store = (dependencies.store ?? createSignupPaymentStore)();
  const connect = await store.findConnectByClub(clubId);
  if (!connect) return { code: "CONNECT_ACCOUNT_MISSING" };
  if (connect.environment !== ledgerEnvironment) return { code: "CONNECT_ENVIRONMENT_MISMATCH" };
  if (connect.charges_enabled !== true) return { code: "CONNECT_CHARGES_DISABLED" };
  const stripe: SignupStripeClient = (dependencies.stripe ?? getStripeClient)();
  return { store, stripe, stripeAccount: connect.stripe_account_id, ledgerEnvironment };
}

/**
 * Closes the checkout still open for a sign-up after staff mark it paid, waive it or cancel it, so the
 * family can't pay again. Best effort: it never fails the staff action. A payment that got through first
 * is returned by its webhook.
 */
export async function closeOpenSignupCheckout(
  input: { clubId: string; signupId: string },
  dependencies: StripeSignupDependencies = {},
): Promise<void> {
  const { clubId, signupId } = input;
  try {
    const context = await connectClub(clubId, dependencies);
    if ("code" in context) return;
    const { store, stripe, stripeAccount } = context;
    const payment = await store.findPaymentForSignup(clubId, signupId);
    const latest = payment ? await store.findLatestAttempt(clubId, payment.id) : null;
    if (latest?.outcome !== "open") return;
    const session = await stripe.checkout.sessions.retrieve(latest.provider_checkout_id, {}, { stripeAccount });
    if (session.status === "complete") return;
    if (session.status === "open") await stripe.checkout.sessions.expire(session.id, {}, { stripeAccount });
    await store.releaseAttempt({
      clubId,
      outcome: "expired",
      checkoutSessionId: session.id,
      paymentIntentId: null,
      eventId: null,
      reason: "closed_by_staff",
    });
  } catch (error) {
    log("warn", { clubId, signupId, outcome: "close_failed", code: errorCode(error) });
  }
}

export function createStripeSignupPaymentProvider(
  dependencies: StripeSignupPaymentProviderDependencies = {},
): PaymentProviderAdapter {
  const now = dependencies.now ?? Date.now;

  function unavailable(input: CreateProviderCheckoutInput, code: string): CreateProviderCheckoutResult {
    log("warn", { clubId: input.clubId, signupId: input.signupId, outcome: "unavailable", code });
    return { kind: "unavailable", provider: "stripe", reason: "provider_not_configured", statusUrl: input.statusUrl };
  }

  /** Creates a session and records its attempt; a session that cannot be recorded is closed again. */
  async function openSession(
    context: CheckoutContext,
    input: CreateProviderCheckoutInput,
    keySuffix: string,
  ): Promise<OpenedCheckout> {
    const { store, stripe, stripeAccount, ledgerEnvironment } = context;
    const session = await stripe.checkout.sessions.create(
      buildSignupCheckoutSessionParams(input, ledgerEnvironment, now()),
      { stripeAccount, idempotencyKey: `signup-checkout:${input.clubId}:${input.paymentId}:${keySuffix}` },
    );

    try {
      const attempt = await store.createAttempt({
        clubId: input.clubId,
        signupId: input.signupId,
        environment: ledgerEnvironment,
        checkoutSessionId: session.id,
        captureMode: input.captureMode,
        expiresAt: new Date(session.expires_at * 1000).toISOString(),
        methodId: input.methodId,
      });
      if (attempt.outcome !== "open") return { opened: false, code: "ATTEMPT_NOT_OPEN" };
    } catch (error) {
      // Compensate: an unrecorded session must not stay payable (for example FORM_FULL raced).
      try {
        await stripe.checkout.sessions.expire(session.id, {}, { stripeAccount });
      } catch (expireError) {
        log("warn", { clubId: input.clubId, signupId: input.signupId, outcome: "expire_failed", code: errorCode(expireError) });
      }
      return { opened: false, code: errorCode(error) };
    }

    if (!session.url || !session.url.startsWith("https://")) return { opened: false, code: "CHECKOUT_URL_INVALID" };
    log("info", { clubId: input.clubId, signupId: input.signupId, outcome: "redirect", captureMode: input.captureMode });
    return { opened: true, checkoutUrl: session.url, checkoutId: session.id };
  }

  const redirect = (checkoutUrl: string, providerCheckoutId: string) =>
    ({ kind: "redirect", provider: "stripe", checkoutUrl, providerCheckoutId }) as const;

  /**
   * Settles the open attempt against its session: reuse it, wait for it, or release it so a new one
   * can open.
   */
  async function settleOpenAttempt(
    context: CheckoutContext,
    input: CreateProviderCheckoutInput,
    attempt: { provider_checkout_id: string; capture_mode: string },
  ): Promise<ResumeProviderCheckoutResult | null> {
    const { store, stripe, stripeAccount } = context;
    const session = await stripe.checkout.sessions.retrieve(
      attempt.provider_checkout_id,
      { expand: ["payment_intent"] },
      { stripeAccount },
    );
    const intent = session.payment_intent && typeof session.payment_intent === "object" ? session.payment_intent : null;

    if (session.status === "complete" && !(intent && FAILED_INTENT_STATUSES.includes(intent.status))) {
      return { kind: "processing", provider: "stripe" };
    }
    if (session.status === "open") {
      // An automatic-capture session on a form that is capped now would skip the spot check.
      if (attempt.capture_mode === input.captureMode && session.url?.startsWith("https://")) {
        return redirect(session.url, session.id);
      }
      await stripe.checkout.sessions.expire(session.id, {}, { stripeAccount });
    }
    const failed = session.status === "complete";
    await store.releaseAttempt({
      clubId: input.clubId,
      outcome: failed ? "cancelled" : "expired",
      checkoutSessionId: session.id,
      paymentIntentId: failed ? intent?.id ?? null : null,
      eventId: null,
      reason: failed ? "payment_failed" : "checkout_session_expired",
    });
    return null;
  }

  return {
    provider: "stripe",
    async createCheckout(input): Promise<CreateProviderCheckoutResult> {
      const context = await connectClub(input.clubId, dependencies);
      if ("code" in context) return unavailable(input, context.code);
      const result = await openSession(context, input, "initial");
      return result.opened ? redirect(result.checkoutUrl, result.checkoutId) : unavailable(input, result.code);
    },

    async resumeCheckout(input): Promise<ResumeProviderCheckoutResult> {
      const context = await connectClub(input.clubId, dependencies);
      if ("code" in context) return unavailable(input, context.code);

      const joinOrSettle = async (): Promise<ResumeProviderCheckoutResult | null> => {
        const latest = await context.store.findLatestAttempt(input.clubId, input.paymentId);
        if (latest && SETTLING_OUTCOMES.includes(latest.outcome)) return { kind: "processing", provider: "stripe" };
        return latest?.outcome === "open" ? settleOpenAttempt(context, input, latest) : null;
      };

      const current = await joinOrSettle();
      if (current) return current;
      const result = await openSession(context, input, `resume:${randomUUID()}`);
      if (result.opened) return redirect(result.checkoutUrl, result.checkoutId);
      // Another tab got there first. The database refused ours and it is closed, so join theirs.
      if (result.code === "PAYMENT_ATTEMPT_ACTIVE") return (await joinOrSettle()) ?? unavailable(input, result.code);
      if (result.code === "FORM_FULL") return { kind: "full", provider: "stripe" };
      if (result.code === "SIGNUP_CANCELLED") return { kind: "not_due", provider: "stripe" };
      if (result.code === "PAYMENT_NOT_UNPAID") return { kind: "processing", provider: "stripe" };
      return unavailable(input, result.code);
    },
  };
}
