import type Stripe from "stripe";
import { getStripeClient } from "@/lib/stripe-client";
import { getStripeConnectRuntimeConfig } from "@/lib/stripe-config";
import type {
  CreateProviderCheckoutInput,
  CreateProviderCheckoutResult,
  PaymentProviderAdapter,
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

export function createStripeSignupPaymentProvider(
  dependencies: StripeSignupPaymentProviderDependencies = {},
): PaymentProviderAdapter {
  return {
    provider: "stripe",
    async createCheckout(input): Promise<CreateProviderCheckoutResult> {
      const unavailable = (code: string): CreateProviderCheckoutResult => {
        log("warn", { clubId: input.clubId, signupId: input.signupId, outcome: "unavailable", code });
        return { kind: "unavailable", provider: "stripe", reason: "provider_not_configured", statusUrl: input.statusUrl };
      };

      let ledgerEnvironment: SignupLedgerEnvironment;
      try {
        ledgerEnvironment = (dependencies.config ?? getStripeConnectRuntimeConfig)().ledgerEnvironment;
      } catch (error) {
        return unavailable(errorCode(error));
      }

      const store = (dependencies.store ?? createSignupPaymentStore)();
      const connect = await store.findConnectByClub(input.clubId);
      if (!connect) return unavailable("CONNECT_ACCOUNT_MISSING");
      if (connect.environment !== ledgerEnvironment) return unavailable("CONNECT_ENVIRONMENT_MISMATCH");
      if (connect.charges_enabled !== true) return unavailable("CONNECT_CHARGES_DISABLED");

      const stripe: SignupStripeClient = (dependencies.stripe ?? getStripeClient)();
      const stripeAccount = connect.stripe_account_id;
      const session = await stripe.checkout.sessions.create(
        buildSignupCheckoutSessionParams(input, ledgerEnvironment, (dependencies.now ?? Date.now)()),
        { stripeAccount, idempotencyKey: `signup-checkout:${input.clubId}:${input.paymentId}:initial` },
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
        if (attempt.outcome !== "open") return unavailable("ATTEMPT_NOT_OPEN");
      } catch (error) {
        // Compensate: an unrecorded session must not stay payable (for example FORM_FULL raced).
        try {
          await stripe.checkout.sessions.expire(session.id, {}, { stripeAccount });
        } catch (expireError) {
          log("warn", { clubId: input.clubId, signupId: input.signupId, outcome: "expire_failed", code: errorCode(expireError) });
        }
        return unavailable(errorCode(error));
      }

      if (!session.url || !session.url.startsWith("https://")) return unavailable("CHECKOUT_URL_INVALID");
      log("info", { clubId: input.clubId, signupId: input.signupId, outcome: "redirect", captureMode: input.captureMode });
      return { kind: "redirect", provider: "stripe", checkoutUrl: session.url, providerCheckoutId: session.id };
    },
  };
}
