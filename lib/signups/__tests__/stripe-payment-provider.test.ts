import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import type { CreateProviderCheckoutInput } from "@/lib/signups/payment-provider";
import {
  buildSignupCheckoutSessionParams,
  closeOpenSignupCheckout,
  createStripeSignupPaymentProvider,
  SIGNUP_CHECKOUT_LIFETIME_SECONDS,
} from "@/lib/signups/stripe-payment-provider";
import {
  SignupPaymentRpcError,
  type SignupPaymentStore,
  type SignupStripeClient,
} from "@/lib/signups/stripe-payment-service";

const CLUB = "11111111-1111-4111-8111-111111111111";
const SIGNUP = "22222222-2222-4222-8222-222222222222";
const PAYMENT = "33333333-3333-4333-8333-333333333333";
const FORM = "55555555-5555-4555-8555-555555555555";
const METHOD = "77777777-7777-4777-8777-777777777777";
const ATTEMPT = "44444444-4444-4444-8444-444444444444";
const ACCOUNT = "acct_1SignupTest";
const CONTACT_EMAIL = "parent@example.test";
const NOW_MS = Date.UTC(2026, 11, 20, 12, 0, 0);
const EXPIRES_AT_S = Math.floor(NOW_MS / 1000) + SIGNUP_CHECKOUT_LIFETIME_SECONDS;
const STATUS_URL = "https://alpha.example/signup/status/token";

function checkoutInput(overrides: Partial<CreateProviderCheckoutInput> = {}): CreateProviderCheckoutInput {
  return {
    clubId: CLUB,
    signupId: SIGNUP,
    paymentId: PAYMENT,
    formId: FORM,
    formTitle: "Spring Camp",
    methodId: METHOD,
    amountCents: 12_500,
    currency: "usd",
    captureMode: "automatic",
    contactEmail: CONTACT_EMAIL,
    successUrl: `${STATUS_URL}?checkout=success`,
    cancelUrl: `${STATUS_URL}?checkout=cancelled`,
    statusUrl: STATUS_URL,
    ...overrides,
  };
}

let store: { findConnectByClub: Mock; createAttempt: Mock; findLatestAttempt: Mock; findPaymentForSignup: Mock; releaseAttempt: Mock };
let stripe: { checkout: { sessions: { create: Mock; expire: Mock; retrieve: Mock } } };
let logs: string[];

function provider(config: () => { ledgerEnvironment: "test" | "production" } = () => ({ ledgerEnvironment: "test" })) {
  return createStripeSignupPaymentProvider({
    stripe: () => stripe as unknown as SignupStripeClient,
    store: () => store as unknown as SignupPaymentStore,
    config,
    now: () => NOW_MS,
  });
}

beforeEach(() => {
  store = {
    findConnectByClub: vi.fn().mockResolvedValue({
      club_id: CLUB, stripe_account_id: ACCOUNT, environment: "test", charges_enabled: true,
    }),
    createAttempt: vi.fn().mockResolvedValue({ attempt_id: ATTEMPT, payment_id: PAYMENT, outcome: "open", already_existed: false }),
    findLatestAttempt: vi.fn().mockResolvedValue(null),
    findPaymentForSignup: vi.fn(),
    releaseAttempt: vi.fn().mockResolvedValue({ action: "released", attempt_id: ATTEMPT, outcome: "expired" }),
  };
  stripe = {
    checkout: {
      sessions: {
        create: vi.fn().mockResolvedValue({
          id: "cs_1", url: "https://checkout.stripe.com/c/pay/cs_1", expires_at: EXPIRES_AT_S, payment_intent: null,
        }),
        expire: vi.fn().mockResolvedValue({ id: "cs_1", status: "expired" }),
        retrieve: vi.fn(),
      },
    },
  };
  logs = [];
  for (const level of ["info", "warn", "error"] as const) {
    vi.spyOn(console, level).mockImplementation((line: unknown) => {
      logs.push(String(line));
    });
  }
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("Stripe sign-ups Checkout adapter", () => {
  it("creates an automatic-capture session on the connected account and records the attempt", async () => {
    const result = await provider().createCheckout(checkoutInput());

    expect(result).toEqual({
      kind: "redirect", provider: "stripe", checkoutUrl: "https://checkout.stripe.com/c/pay/cs_1", providerCheckoutId: "cs_1",
    });
    const metadata = {
      onzio_flow: "signup_v2",
      onzio_club_id: CLUB,
      onzio_signup_id: SIGNUP,
      onzio_payment_id: PAYMENT,
      onzio_form_id: FORM,
      onzio_ledger_environment: "test",
      onzio_capture_mode: "automatic",
    };
    expect(stripe.checkout.sessions.create).toHaveBeenCalledWith(
      {
        mode: "payment",
        currency: "usd",
        customer_email: CONTACT_EMAIL,
        client_reference_id: SIGNUP,
        success_url: `${STATUS_URL}?checkout=success`,
        cancel_url: `${STATUS_URL}?checkout=cancelled`,
        expires_at: EXPIRES_AT_S,
        line_items: [
          { quantity: 1, price_data: { currency: "usd", unit_amount: 12_500, product_data: { name: "Spring Camp" } } },
        ],
        metadata,
        payment_intent_data: { capture_method: "automatic", metadata },
      },
      { stripeAccount: ACCOUNT, idempotencyKey: `signup-checkout:${CLUB}:${PAYMENT}:initial` },
    );
    // The intent does not exist yet; the attempt is keyed by the session.
    expect(store.createAttempt).toHaveBeenCalledWith({
      clubId: CLUB,
      signupId: SIGNUP,
      environment: "test",
      checkoutSessionId: "cs_1",
      captureMode: "automatic",
      expiresAt: new Date(EXPIRES_AT_S * 1000).toISOString(),
      methodId: METHOD,
    });
    expect(stripe.checkout.sessions.expire).not.toHaveBeenCalled();
  });

  it("keeps the session open at least Stripe's 30-minute minimum", () => {
    expect(SIGNUP_CHECKOUT_LIFETIME_SECONDS).toBeGreaterThanOrEqual(30 * 60);
    expect(SIGNUP_CHECKOUT_LIFETIME_SECONDS).toBeLessThanOrEqual(24 * 60 * 60);
  });

  it("authorizes only on a capped form: manual capture, card only, Link hidden", async () => {
    await provider().createCheckout(checkoutInput({ captureMode: "manual" }));

    const [params] = stripe.checkout.sessions.create.mock.calls[0];
    expect(params.payment_method_types).toEqual(["card"]);
    expect(params.wallet_options).toEqual({ link: { display: "never" } });
    expect(params.payment_intent_data).toEqual({
      capture_method: "manual",
      metadata: expect.objectContaining({ onzio_flow: "signup_v2", onzio_capture_mode: "manual" }),
    });
    expect(params.metadata).toEqual(params.payment_intent_data.metadata);
    expect(store.createAttempt).toHaveBeenCalledWith(expect.objectContaining({ captureMode: "manual" }));
  });

  it("leaves payment methods to Stripe on an uncapped form", () => {
    const params = buildSignupCheckoutSessionParams(checkoutInput(), "production", NOW_MS);
    expect(params).not.toHaveProperty("payment_method_types");
    expect(params).not.toHaveProperty("wallet_options");
    expect(params.metadata).toMatchObject({ onzio_ledger_environment: "production" });
  });

  it("is unavailable without touching Stripe when the Stripe configuration is invalid", async () => {
    const result = await provider(() => {
      throw Object.assign(new Error("STRIPE_SECRET_KEY is required."), { code: "STRIPE_CONFIGURATION_MISSING" });
    }).createCheckout(checkoutInput());

    expect(result).toEqual({ kind: "unavailable", provider: "stripe", reason: "provider_not_configured", statusUrl: STATUS_URL });
    expect(store.findConnectByClub).not.toHaveBeenCalled();
    expect(stripe.checkout.sessions.create).not.toHaveBeenCalled();
    expect(logs.join("\n")).toContain("STRIPE_CONFIGURATION_MISSING");
    expect(logs.join("\n")).not.toContain("STRIPE_SECRET_KEY");
  });

  it.each([
    ["no connected account", null, "CONNECT_ACCOUNT_MISSING"],
    ["an account in the other environment", { club_id: CLUB, stripe_account_id: ACCOUNT, environment: "production", charges_enabled: true }, "CONNECT_ENVIRONMENT_MISMATCH"],
    ["charges disabled", { club_id: CLUB, stripe_account_id: ACCOUNT, environment: "test", charges_enabled: false }, "CONNECT_CHARGES_DISABLED"],
  ])("is unavailable with %s", async (_label, connect, code) => {
    store.findConnectByClub.mockResolvedValue(connect);

    const result = await provider().createCheckout(checkoutInput());
    expect(result).toMatchObject({ kind: "unavailable", statusUrl: STATUS_URL });
    expect(store.findConnectByClub).toHaveBeenCalledWith(CLUB);
    expect(stripe.checkout.sessions.create).not.toHaveBeenCalled();
    expect(logs.join("\n")).toContain(code);
  });

  it.each(["FORM_FULL", "SIGNUP_CANCELLED", "PAYMENT_NOT_UNPAID", "CAPPED_FORM_REQUIRES_MANUAL_CAPTURE"])(
    "expires the session when the attempt cannot be recorded (%s)",
    async (code) => {
      store.createAttempt.mockRejectedValue(new SignupPaymentRpcError(code, "P0001"));

      const result = await provider().createCheckout(checkoutInput({ captureMode: "manual" }));
      expect(result).toMatchObject({ kind: "unavailable", reason: "provider_not_configured" });
      expect(stripe.checkout.sessions.expire).toHaveBeenCalledWith("cs_1", {}, { stripeAccount: ACCOUNT });
      expect(logs.join("\n")).toContain(code);
    },
  );

  it("is still unavailable when the compensating expire also fails", async () => {
    store.createAttempt.mockRejectedValue(new SignupPaymentRpcError("FORM_FULL", "P0001"));
    stripe.checkout.sessions.expire.mockRejectedValue(Object.assign(new Error("down"), { type: "StripeConnectionError" }));

    const result = await provider().createCheckout(checkoutInput({ captureMode: "manual" }));
    expect(result.kind).toBe("unavailable");
    expect(logs.join("\n")).toContain("expire_failed");
  });

  it("is unavailable when a replayed attempt is no longer open", async () => {
    store.createAttempt.mockResolvedValue({ attempt_id: ATTEMPT, payment_id: PAYMENT, outcome: "expired", already_existed: true });
    expect((await provider().createCheckout(checkoutInput())).kind).toBe("unavailable");
  });

  it("is unavailable when Stripe returns a non-https checkout url", async () => {
    stripe.checkout.sessions.create.mockResolvedValue({ id: "cs_1", url: "http://checkout.example/cs_1", expires_at: EXPIRES_AT_S });
    expect((await provider().createCheckout(checkoutInput())).kind).toBe("unavailable");
    stripe.checkout.sessions.create.mockResolvedValue({ id: "cs_1", url: null, expires_at: EXPIRES_AT_S });
    expect((await provider().createCheckout(checkoutInput())).kind).toBe("unavailable");
  });

  it("lets a Stripe failure propagate so the submit flow falls back to the status page", async () => {
    stripe.checkout.sessions.create.mockRejectedValue(new Error("stripe down"));
    await expect(provider().createCheckout(checkoutInput())).rejects.toThrow("stripe down");
    expect(store.createAttempt).not.toHaveBeenCalled();
  });

  it("never logs the participant's email or the checkout url", async () => {
    await provider().createCheckout(checkoutInput());
    store.createAttempt.mockRejectedValue(new SignupPaymentRpcError("FORM_FULL", "P0001"));
    await provider().createCheckout(checkoutInput());
    expect(logs.length).toBeGreaterThan(0);
    for (const line of logs) {
      expect(line).not.toContain(CONTACT_EMAIL);
      expect(line).not.toContain("checkout.stripe.com");
      expect(() => JSON.parse(line)).not.toThrow();
    }
  });
});

describe("resuming a checkout from the status page", () => {
  const OLD_URL = "https://checkout.stripe.com/c/pay/cs_old";
  const latest = (outcome: string, captureMode = "automatic") => {
    store.findLatestAttempt.mockResolvedValue({
      id: ATTEMPT, club_id: CLUB, payment_id: PAYMENT, provider_checkout_id: "cs_old", outcome, capture_mode: captureMode,
    });
  };
  const oldSession = (session: Record<string, unknown>) =>
    stripe.checkout.sessions.retrieve.mockResolvedValue({ id: "cs_old", url: OLD_URL, payment_intent: null, ...session });
  const newRedirect = {
    kind: "redirect", provider: "stripe", checkoutUrl: "https://checkout.stripe.com/c/pay/cs_1", providerCheckoutId: "cs_1",
  };

  it.each([[null], ["expired"], ["cancelled"], ["duplicate_cancelled"]])(
    "opens a new session when the last attempt is %s",
    async (outcome) => {
      if (outcome) latest(outcome);
      expect(await provider().resumeCheckout(checkoutInput())).toEqual(newRedirect);
      expect(store.findLatestAttempt).toHaveBeenCalledWith(CLUB, PAYMENT);
      expect(store.createAttempt).toHaveBeenCalledWith(expect.objectContaining({ checkoutSessionId: "cs_1", methodId: METHOD }));
      const [, options] = stripe.checkout.sessions.create.mock.calls[0];
      expect(options.stripeAccount).toBe(ACCOUNT);
      // Never the first checkout's key: Stripe would replay that session or refuse the new parameters.
      expect(options.idempotencyKey).not.toContain(":initial");
    },
  );

  it("never reuses a key, so a retry is not answered with a session that was already closed", async () => {
    await provider().resumeCheckout(checkoutInput());
    await provider().resumeCheckout(checkoutInput());
    const keys = stripe.checkout.sessions.create.mock.calls.map(([, options]) => options.idempotencyKey);
    expect(new Set(keys).size).toBe(2);
  });

  it("joins the other tab's checkout when both clicked at once, and closes its own", async () => {
    store.findLatestAttempt.mockResolvedValueOnce(null).mockResolvedValue({
      id: ATTEMPT, club_id: CLUB, payment_id: PAYMENT, provider_checkout_id: "cs_old", outcome: "open", capture_mode: "automatic",
    });
    store.createAttempt.mockRejectedValue(new SignupPaymentRpcError("PAYMENT_ATTEMPT_ACTIVE", "55000"));
    oldSession({ status: "open" });
    expect(await provider().resumeCheckout(checkoutInput())).toEqual({
      kind: "redirect", provider: "stripe", checkoutUrl: OLD_URL, providerCheckoutId: "cs_old",
    });
    expect(stripe.checkout.sessions.create).toHaveBeenCalledTimes(1);
    expect(stripe.checkout.sessions.expire).toHaveBeenCalledWith("cs_1", {}, { stripeAccount: ACCOUNT });
  });

  it("returns to the session that is still open instead of opening a second payable one", async () => {
    latest("open");
    oldSession({ status: "open" });
    expect(await provider().resumeCheckout(checkoutInput())).toEqual({
      kind: "redirect", provider: "stripe", checkoutUrl: OLD_URL, providerCheckoutId: "cs_old",
    });
    expect(stripe.checkout.sessions.create).not.toHaveBeenCalled();
    expect(store.createAttempt).not.toHaveBeenCalled();
  });

  it("closes an open session that would skip the spot limit the form has now", async () => {
    latest("open", "automatic");
    oldSession({ status: "open" });
    expect(await provider().resumeCheckout(checkoutInput({ captureMode: "manual" }))).toEqual(newRedirect);
    expect(stripe.checkout.sessions.expire).toHaveBeenCalledWith("cs_old", {}, { stripeAccount: ACCOUNT });
    expect(store.releaseAttempt).toHaveBeenCalledWith(expect.objectContaining({ checkoutSessionId: "cs_old", outcome: "expired" }));
  });

  it("releases an expired session's attempt, then opens a new one", async () => {
    latest("open");
    oldSession({ status: "expired", url: null });
    expect(await provider().resumeCheckout(checkoutInput())).toEqual(newRedirect);
    expect(store.releaseAttempt).toHaveBeenCalledWith(expect.objectContaining({ clubId: CLUB, checkoutSessionId: "cs_old", outcome: "expired" }));
  });

  it.each(["authorized", "capturing", "captured"])("never asks for a second payment while the last one is %s", async (outcome) => {
    latest(outcome);
    expect(await provider().resumeCheckout(checkoutInput())).toEqual({ kind: "processing", provider: "stripe" });
    expect(stripe.checkout.sessions.create).not.toHaveBeenCalled();
  });

  it.each(["succeeded", "requires_capture", "processing"])(
    "never asks for a second payment when Stripe has the payment (%s) but its webhook has not arrived",
    async (status) => {
      latest("open");
      oldSession({ status: "complete", url: null, payment_intent: { id: "pi_1", status } });
      expect(await provider().resumeCheckout(checkoutInput())).toEqual({ kind: "processing", provider: "stripe" });
      expect(stripe.checkout.sessions.create).not.toHaveBeenCalled();
      expect(store.releaseAttempt).not.toHaveBeenCalled();
    },
  );

  it.each(["canceled", "requires_payment_method"])("opens a new session when the completed payment failed (%s)", async (status) => {
    latest("open");
    oldSession({ status: "complete", url: null, payment_intent: { id: "pi_1", status } });
    expect(await provider().resumeCheckout(checkoutInput())).toEqual(newRedirect);
    expect(store.releaseAttempt).toHaveBeenCalledWith(
      expect.objectContaining({ checkoutSessionId: "cs_old", paymentIntentId: "pi_1", outcome: "cancelled" }),
    );
  });

  it("reports a form that filled up while the session was opening, and closes that session", async () => {
    store.createAttempt.mockRejectedValue(new SignupPaymentRpcError("FORM_FULL", "P0001"));
    expect(await provider().resumeCheckout(checkoutInput({ captureMode: "manual" }))).toEqual({ kind: "full", provider: "stripe" });
    expect(stripe.checkout.sessions.expire).toHaveBeenCalledWith("cs_1", {}, { stripeAccount: ACCOUNT });
  });

  it("reports a sign-up staff cancelled while the session was opening, and closes that session", async () => {
    store.createAttempt.mockRejectedValue(new SignupPaymentRpcError("SIGNUP_CANCELLED", "55000"));
    expect(await provider().resumeCheckout(checkoutInput())).toEqual({ kind: "not_due", provider: "stripe" });
    expect(stripe.checkout.sessions.expire).toHaveBeenCalledWith("cs_1", {}, { stripeAccount: ACCOUNT });
  });

  it("waits when the payment settled while the session was opening, and closes that session", async () => {
    store.createAttempt.mockRejectedValue(new SignupPaymentRpcError("PAYMENT_NOT_UNPAID", "55000"));
    expect(await provider().resumeCheckout(checkoutInput())).toEqual({ kind: "processing", provider: "stripe" });
    expect(stripe.checkout.sessions.expire).toHaveBeenCalledWith("cs_1", {}, { stripeAccount: ACCOUNT });
  });

  it("is unavailable when the database refuses the session for any other reason, and closes that session", async () => {
    store.createAttempt.mockRejectedValue(new SignupPaymentRpcError("INVALID_PAYMENT_METHOD", "22023"));
    expect(await provider().resumeCheckout(checkoutInput())).toMatchObject({ kind: "unavailable" });
    expect(stripe.checkout.sessions.expire).toHaveBeenCalledWith("cs_1", {}, { stripeAccount: ACCOUNT });
  });

  it("is unavailable when the club cannot take card payments", async () => {
    store.findConnectByClub.mockResolvedValue(null);
    expect(await provider().resumeCheckout(checkoutInput())).toMatchObject({ kind: "unavailable" });
    expect(store.findLatestAttempt).not.toHaveBeenCalled();
  });
});

describe("closing a checkout staff no longer want paid", () => {
  const close = () =>
    closeOpenSignupCheckout(
      { clubId: CLUB, signupId: SIGNUP },
      {
        stripe: () => stripe as unknown as SignupStripeClient,
        store: () => store as unknown as SignupPaymentStore,
        config: () => ({ ledgerEnvironment: "test" }),
      },
    );
  const attempt = (outcome: string) =>
    store.findLatestAttempt.mockResolvedValue({ id: ATTEMPT, provider_checkout_id: "cs_old", outcome, capture_mode: "automatic" });

  beforeEach(() => {
    store.findPaymentForSignup.mockResolvedValue({ id: PAYMENT });
  });

  it("closes the open session and releases its attempt", async () => {
    attempt("open");
    stripe.checkout.sessions.retrieve.mockResolvedValue({ id: "cs_old", status: "open" });
    await close();
    expect(store.findPaymentForSignup).toHaveBeenCalledWith(CLUB, SIGNUP);
    expect(stripe.checkout.sessions.expire.mock.calls[0][0]).toBe("cs_old");
    expect(store.releaseAttempt).toHaveBeenCalledWith(expect.objectContaining({ checkoutSessionId: "cs_old", outcome: "expired" }));
  });

  it("leaves a completed session to its webhook, which returns the money", async () => {
    attempt("open");
    stripe.checkout.sessions.retrieve.mockResolvedValue({ id: "cs_old", status: "complete" });
    await close();
    expect(stripe.checkout.sessions.expire).not.toHaveBeenCalled();
    expect(store.releaseAttempt).not.toHaveBeenCalled();
  });

  it("asks Stripe nothing when no checkout is open", async () => {
    attempt("captured");
    await close();
    store.findPaymentForSignup.mockResolvedValue(null);
    await close();
    expect(stripe.checkout.sessions.retrieve).not.toHaveBeenCalled();
  });

  it("never fails the staff action it follows", async () => {
    attempt("open");
    stripe.checkout.sessions.retrieve.mockRejectedValue(new Error("stripe down"));
    await expect(close()).resolves.toBeUndefined();
    store.findPaymentForSignup.mockRejectedValue(new Error("db down"));
    await expect(close()).resolves.toBeUndefined();
  });
});

describe("provider wiring", () => {
  const source = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");

  it("registers the Stripe adapter for public sign-ups while keeping test injection", () => {
    const service = source("lib/signup-public-service.ts");
    expect(service).toContain('import { createStripeSignupPaymentProvider } from "@/lib/signups/stripe-payment-provider";');
    expect(service).toMatch(/createPaymentProviderRegistry\(\{\s*stripe: createStripeSignupPaymentProvider\(\),?\s*\}\)/);
    expect(service).toContain("input.paymentProviders ??");
  });

  it("keeps the provider seam pure", () => {
    const seam = source("lib/signups/payment-provider.ts");
    expect(seam).not.toMatch(/from\s+["'](stripe|@\/lib\/supabase-service-r[o]le|@\/lib\/stripe-client)["']/);
  });
});
