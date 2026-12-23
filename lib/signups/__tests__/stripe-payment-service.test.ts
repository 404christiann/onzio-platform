import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";

const revalidateClub = vi.hoisted(() => vi.fn());
vi.mock("@/lib/revalidate-club", () => ({ revalidateClub }));

import {
  captureBeforeIso,
  createSignupPaymentStore,
  handleSignupChargeRefunded,
  handleSignupCheckoutCompleted,
  handleSignupPaymentIntentCanceled,
  handleSignupPaymentIntentSucceeded,
  isSignupConnectEvent,
  isSignupRefundCharge,
  SESSION_EXPAND,
  signupEventDigestSource,
  SignupPaymentRpcError,
  type SignupPaymentsClient,
  type SignupPaymentStore,
  type SignupStripeClient,
  type SignupWebhookInput,
} from "@/lib/signups/stripe-payment-service";

const CLUB = "11111111-1111-4111-8111-111111111111";
const OTHER_CLUB = "99999999-9999-4999-8999-999999999999";
const SIGNUP = "22222222-2222-4222-8222-222222222222";
const PAYMENT = "33333333-3333-4333-8333-333333333333";
const ATTEMPT = "44444444-4444-4444-8444-444444444444";
const ACCOUNT = "acct_1SignupTest";
const CONTACT_EMAIL = "parent@example.test";
const NOW_MS = Date.UTC(2026, 11, 20, 12, 0, 0);
const NOW_S = NOW_MS / 1000;
const CAPTURE_BEFORE_S = NOW_S + 6 * 24 * 60 * 60 + 1234;
const AMOUNT = 12_500;

type FakeStore = Record<keyof SignupPaymentStore, Mock>;

function metadata(overrides: Record<string, string> = {}) {
  return {
    onzio_flow: "signup_v2",
    onzio_club_id: CLUB,
    onzio_signup_id: SIGNUP,
    onzio_payment_id: PAYMENT,
    onzio_form_id: "55555555-5555-4555-8555-555555555555",
    onzio_ledger_environment: "test",
    onzio_capture_mode: "manual",
    ...overrides,
  };
}

function intent(overrides: Record<string, unknown> = {}) {
  return {
    id: "pi_1",
    object: "payment_intent",
    status: "requires_capture",
    amount: AMOUNT,
    amount_capturable: AMOUNT,
    currency: "usd",
    cancellation_reason: null,
    metadata: metadata(),
    latest_charge: { id: "ch_1", payment_method_details: { card: { capture_before: CAPTURE_BEFORE_S } } },
    ...overrides,
  };
}

function session(overrides: Record<string, unknown> = {}) {
  return {
    id: "cs_1",
    object: "checkout.session",
    created: NOW_S - 60,
    mode: "payment",
    status: "complete",
    payment_status: "unpaid",
    currency: "usd",
    amount_total: AMOUNT,
    client_reference_id: SIGNUP,
    customer_email: CONTACT_EMAIL,
    metadata: metadata(),
    payment_intent: intent(),
    ...overrides,
  };
}

function makeStore(): FakeStore {
  return {
    recordProviderEvent: vi.fn().mockResolvedValue({ alreadyReceived: false, outcome: "received" }),
    finishProviderEvent: vi.fn().mockResolvedValue(undefined),
    createAttempt: vi.fn(),
    recordAuthorized: vi.fn().mockResolvedValue({
      action: "capture_intent", attempt_id: ATTEMPT, payment_id: PAYMENT, signup_id: SIGNUP, already_applied: false,
    }),
    markCapturing: vi.fn().mockResolvedValue(undefined),
    confirmCaptured: vi.fn().mockResolvedValue({
      action: "confirmed", attempt_id: ATTEMPT, payment_id: PAYMENT, signup_id: SIGNUP, already_applied: false,
    }),
    releaseAttempt: vi.fn().mockResolvedValue({ action: "released", attempt_id: ATTEMPT, outcome: "expired" }),
    applyRefund: vi.fn().mockResolvedValue({
      payment_id: PAYMENT, status: "refunded", amount_refunded_cents: 4_000, already_applied: false,
    }),
    findConnectByClub: vi.fn(),
    findAttemptByIntent: vi.fn().mockResolvedValue(null),
    findAttemptByCheckout: vi.fn().mockResolvedValue(null),
    findLatestAttempt: vi.fn(),
    findPaymentForSignup: vi.fn(),
    findPayment: vi.fn().mockResolvedValue({
      id: PAYMENT, signup_id: SIGNUP, amount_cents: AMOUNT, currency: "usd", status: "unpaid",
    }),
    findPaymentByProviderId: vi.fn().mockResolvedValue(null),
    listReconcileCandidates: vi.fn(),
  };
}

function makeStripe() {
  return {
    checkout: {
      sessions: {
        create: vi.fn(),
        retrieve: vi.fn().mockResolvedValue(session()),
        list: vi.fn().mockResolvedValue({ data: [{ id: "cs_1" }] }),
        expire: vi.fn(),
      },
    },
    paymentIntents: {
      retrieve: vi.fn().mockResolvedValue(intent()),
      capture: vi.fn().mockResolvedValue(intent({ status: "succeeded", amount_capturable: 0 })),
      cancel: vi.fn().mockResolvedValue(intent({ status: "canceled", cancellation_reason: "abandoned" })),
    },
    refunds: { create: vi.fn().mockResolvedValue({ id: "re_1" }) },
    charges: { retrieve: vi.fn() },
  };
}

function stripeError(code: string | undefined, type = "StripeInvalidRequestError") {
  return Object.assign(new Error("stripe said no"), { code, type });
}

let store: FakeStore;
let stripe: ReturnType<typeof makeStripe>;
let logs: string[];

function event(type: string, object: Record<string, unknown>, overrides: Record<string, unknown> = {}) {
  return { id: `evt_${type.replaceAll(".", "_")}`, type, created: NOW_S - 60, data: { object }, ...overrides };
}

function input(eventValue: ReturnType<typeof event>, overrides: Partial<SignupWebhookInput> = {}): SignupWebhookInput {
  return {
    event: eventValue as unknown as SignupWebhookInput["event"],
    stripe: stripe as unknown as SignupStripeClient,
    stripeAccountId: ACCOUNT,
    clubId: CLUB,
    ledgerEnvironment: "test",
    payloadDigest: "d".repeat(64),
    store: store as unknown as SignupPaymentStore,
    now: () => NOW_MS,
    ...overrides,
  };
}

const checkoutEvent = (overrides: Record<string, unknown> = {}) =>
  event("checkout.session.completed", { id: "cs_1", metadata: metadata() }, overrides);
const succeededEvent = () => event("payment_intent.succeeded", { id: "pi_1" });
const canceledEvent = () => event("payment_intent.canceled", { id: "pi_1" });

beforeEach(() => {
  store = makeStore();
  stripe = makeStripe();
  logs = [];
  for (const level of ["info", "warn", "error", "log"] as const) {
    vi.spyOn(console, level).mockImplementation((line: unknown) => {
      logs.push(String(line));
    });
  }
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("checkout.session.completed, manual capture (capped form)", () => {
  it("retrieves the canonical session, holds the spot, captures and confirms", async () => {
    const result = await handleSignupCheckoutCompleted(input(checkoutEvent()));

    expect(result).toEqual({ status: 200, body: { received: true, outcome: "applied", action: "captured" } });
    expect(stripe.checkout.sessions.retrieve).toHaveBeenCalledWith(
      "cs_1", { expand: SESSION_EXPAND }, { stripeAccount: ACCOUNT },
    );
    expect(SESSION_EXPAND).toEqual(["payment_intent", "payment_intent.latest_charge"]);
    expect(store.recordProviderEvent).toHaveBeenCalledWith({
      eventId: "evt_checkout_session_completed",
      clubId: CLUB,
      environment: "test",
      eventType: "checkout.session.completed",
      occurredAt: new Date((NOW_S - 60) * 1000).toISOString(),
      payloadDigest: "d".repeat(64),
    });
    expect(store.recordAuthorized).toHaveBeenCalledWith({
      clubId: CLUB,
      checkoutSessionId: "cs_1",
      paymentIntentId: "pi_1",
      captureBefore: new Date(CAPTURE_BEFORE_S * 1000).toISOString(),
      eventId: "evt_checkout_session_completed",
    });
    expect(store.markCapturing).toHaveBeenCalledWith(CLUB, ATTEMPT);
    expect(stripe.paymentIntents.capture).toHaveBeenCalledWith(
      "pi_1", {}, { stripeAccount: ACCOUNT, idempotencyKey: `signup-capture:${CLUB}:${ATTEMPT}` },
    );
    expect(store.confirmCaptured).toHaveBeenCalledWith({
      clubId: CLUB, paymentIntentId: "pi_1", checkoutSessionId: "cs_1", eventId: "evt_checkout_session_completed",
    });
    expect(store.finishProviderEvent).toHaveBeenCalledWith("evt_checkout_session_completed", "applied", undefined);
    // Order: hold, mark capturing, capture, confirm, finish.
    const order = [
      store.recordAuthorized, store.markCapturing, stripe.paymentIntents.capture, store.confirmCaptured, store.finishProviderEvent,
    ].map((fn) => fn.mock.invocationCallOrder[0]);
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  it("reads capture_before from the latest charge and passes null when Stripe reports none", async () => {
    stripe.checkout.sessions.retrieve.mockResolvedValue(session({ payment_intent: intent({ latest_charge: "ch_unexpanded" }) }));
    await handleSignupCheckoutCompleted(input(checkoutEvent()));
    expect(store.recordAuthorized).toHaveBeenCalledWith(expect.objectContaining({ captureBefore: null }));

    expect(captureBeforeIso({ latest_charge: null })).toBeNull();
    expect(captureBeforeIso({ latest_charge: { payment_method_details: { card: {} } } } as never)).toBeNull();
    expect(captureBeforeIso({ latest_charge: { payment_method_details: { card: { capture_before: 1_800_000_000 } } } } as never))
      .toBe(new Date(1_800_000_000_000).toISOString());
  });

  it.each(["FORM_FULL", "ALREADY_PAID", "SIGNUP_CANCELLED", "ATTEMPT_RELEASED"])(
    "voids the authorization when the hold is refused (%s)",
    async (reason) => {
      store.recordAuthorized.mockResolvedValue({ action: "cancel_intent", reason, attempt_id: ATTEMPT });

      const result = await handleSignupCheckoutCompleted(input(checkoutEvent()));

      expect(result.body).toEqual({ received: true, outcome: "applied", action: "cancelled" });
      expect(stripe.paymentIntents.cancel).toHaveBeenCalledWith(
        "pi_1",
        { cancellation_reason: "abandoned" },
        { stripeAccount: ACCOUNT, idempotencyKey: `signup-cancel:${CLUB}:${ATTEMPT}` },
      );
      expect(stripe.paymentIntents.capture).not.toHaveBeenCalled();
      expect(store.markCapturing).not.toHaveBeenCalled();
      expect(store.finishProviderEvent).toHaveBeenCalledWith(expect.any(String), "applied", undefined);
    },
  );

  it("treats an intent that is already canceled as voided", async () => {
    store.recordAuthorized.mockResolvedValue({ action: "cancel_intent", reason: "FORM_FULL", attempt_id: ATTEMPT });
    stripe.paymentIntents.cancel.mockRejectedValue(stripeError("payment_intent_unexpected_state"));
    stripe.paymentIntents.retrieve.mockResolvedValue(intent({ status: "canceled" }));

    const result = await handleSignupCheckoutCompleted(input(checkoutEvent()));
    expect(result.status).toBe(200);
    expect(store.finishProviderEvent).toHaveBeenCalledWith(expect.any(String), "applied", undefined);
  });

  it("answers 500 and leaves the event open when the void cannot be confirmed", async () => {
    store.recordAuthorized.mockResolvedValue({ action: "cancel_intent", reason: "FORM_FULL", attempt_id: ATTEMPT });
    stripe.paymentIntents.cancel.mockRejectedValue(stripeError(undefined, "StripeConnectionError"));
    stripe.paymentIntents.retrieve.mockResolvedValue(intent());

    const result = await handleSignupCheckoutCompleted(input(checkoutEvent()));
    expect(result).toEqual({ status: 500, body: { error: "SIGNUP_EVENT_PROCESSING_FAILED" } });
    expect(store.finishProviderEvent).not.toHaveBeenCalled();
  });

  it("finishes ignored when the attempt was already captured", async () => {
    store.recordAuthorized.mockResolvedValue({ action: "none", reason: "ALREADY_CAPTURED", attempt_id: ATTEMPT });
    const result = await handleSignupCheckoutCompleted(input(checkoutEvent()));
    expect(result.body).toMatchObject({ outcome: "applied", action: "none" });
    expect(stripe.paymentIntents.capture).not.toHaveBeenCalled();
  });

  it("confirms after a permanent capture error when Stripe shows the intent succeeded", async () => {
    stripe.paymentIntents.capture.mockRejectedValue(stripeError("payment_intent_unexpected_state"));
    stripe.paymentIntents.retrieve.mockResolvedValue(intent({ status: "succeeded" }));

    const result = await handleSignupCheckoutCompleted(input(checkoutEvent()));
    expect(result.body).toMatchObject({ outcome: "applied", action: "confirmed" });
    expect(store.confirmCaptured).toHaveBeenCalledTimes(1);
  });

  it("releases the attempt as expired when the authorization lapsed before capture", async () => {
    stripe.paymentIntents.capture.mockRejectedValue(stripeError("charge_expired_for_capture"));
    stripe.paymentIntents.retrieve.mockResolvedValue(intent({ status: "canceled", cancellation_reason: "automatic" }));

    const result = await handleSignupCheckoutCompleted(input(checkoutEvent()));
    expect(result.body).toMatchObject({ outcome: "applied", action: "expired" });
    expect(store.releaseAttempt).toHaveBeenCalledWith({
      clubId: CLUB,
      outcome: "expired",
      checkoutSessionId: "cs_1",
      paymentIntentId: "pi_1",
      eventId: "evt_checkout_session_completed",
      reason: "charge_expired_for_capture",
    });
    expect(store.confirmCaptured).not.toHaveBeenCalled();
  });

  it.each([
    ["a network failure", stripeError(undefined, "StripeConnectionError")],
    ["a Stripe 5xx", stripeError(undefined, "StripeAPIError")],
    ["a rate limit", stripeError("rate_limit", "StripeRateLimitError")],
  ])("answers 500 without finishing the event on %s during capture", async (_label, error) => {
    stripe.paymentIntents.capture.mockRejectedValue(error);

    const result = await handleSignupCheckoutCompleted(input(checkoutEvent()));
    expect(result.status).toBe(500);
    expect(store.finishProviderEvent).not.toHaveBeenCalled();
    expect(store.confirmCaptured).not.toHaveBeenCalled();
  });

  it("leaves a capture still settling at Stripe for payment_intent.succeeded", async () => {
    stripe.paymentIntents.capture.mockResolvedValue(intent({ status: "processing" }));
    const result = await handleSignupCheckoutCompleted(input(checkoutEvent()));
    expect(result.body).toMatchObject({ outcome: "applied", action: "none" });
    expect(store.confirmCaptured).not.toHaveBeenCalled();
  });

  it("answers 500 when the capturing mark races a release, so the redelivery voids the intent", async () => {
    store.markCapturing.mockRejectedValue(new SignupPaymentRpcError("INVALID_ATTEMPT_STATE", "55000"));
    const result = await handleSignupCheckoutCompleted(input(checkoutEvent()));
    expect(result.status).toBe(500);
    expect(stripe.paymentIntents.capture).not.toHaveBeenCalled();
  });
});

describe("crash recovery and duplicate delivery", () => {
  it.each(["applied", "ignored", "rejected"])("returns a terminal duplicate (%s) without touching anything", async (outcome) => {
    store.recordProviderEvent.mockResolvedValue({ alreadyReceived: true, outcome });

    const result = await handleSignupCheckoutCompleted(input(checkoutEvent()));
    expect(result).toEqual({ status: 200, body: { received: true, duplicate: true, outcome } });
    expect(store.recordAuthorized).not.toHaveBeenCalled();
    expect(stripe.paymentIntents.capture).not.toHaveBeenCalled();
    expect(store.finishProviderEvent).not.toHaveBeenCalled();
  });

  it("finishes an event a crashed worker left received, repeating the same idempotent capture", async () => {
    store.recordProviderEvent.mockResolvedValue({ alreadyReceived: true, outcome: "received" });
    store.recordAuthorized.mockResolvedValue({
      action: "capture_intent", attempt_id: ATTEMPT, payment_id: PAYMENT, signup_id: SIGNUP, already_applied: true,
    });

    const result = await handleSignupCheckoutCompleted(input(checkoutEvent()));
    expect(result.body).toMatchObject({ outcome: "applied", action: "captured" });
    expect(stripe.paymentIntents.capture).toHaveBeenCalledWith(
      "pi_1", {}, expect.objectContaining({ idempotencyKey: `signup-capture:${CLUB}:${ATTEMPT}` }),
    );
    expect(store.finishProviderEvent).toHaveBeenCalledWith(expect.any(String), "applied", undefined);
    expect(logs.some((line) => line.includes('"resumed":true'))).toBe(true);
  });

  it("confirms on redelivery after a crash between capture and confirm", async () => {
    // Stripe already captured: the session now shows a succeeded intent.
    stripe.checkout.sessions.retrieve.mockResolvedValue(session({ payment_intent: intent({ status: "succeeded" }) }));
    store.recordProviderEvent.mockResolvedValue({ alreadyReceived: true, outcome: "received" });

    const result = await handleSignupCheckoutCompleted(input(checkoutEvent()));
    expect(result.body).toMatchObject({ outcome: "applied", action: "confirmed" });
    expect(stripe.paymentIntents.capture).not.toHaveBeenCalled();
    expect(store.confirmCaptured).toHaveBeenCalledWith(expect.objectContaining({ paymentIntentId: "pi_1", checkoutSessionId: "cs_1" }));
  });

  it("answers 200 rejected for a payload digest that differs from the stored one", async () => {
    store.recordProviderEvent.mockRejectedValue(new SignupPaymentRpcError("PAYLOAD_DIGEST_MISMATCH", "23505"));
    const result = await handleSignupCheckoutCompleted(input(checkoutEvent()));
    expect(result).toEqual({ status: 200, body: { received: true, rejected: "PAYLOAD_DIGEST_MISMATCH" } });
    expect(store.recordAuthorized).not.toHaveBeenCalled();
  });

  it("answers 500 when the event inbox is unavailable", async () => {
    store.recordProviderEvent.mockRejectedValue(new SignupPaymentRpcError("DATABASE_OPERATION_FAILED", null));
    const result = await handleSignupCheckoutCompleted(input(checkoutEvent()));
    expect(result.status).toBe(500);
    expect(store.recordAuthorized).not.toHaveBeenCalled();
  });

  it("answers 500 without claiming the event when the canonical read fails", async () => {
    stripe.checkout.sessions.retrieve.mockRejectedValue(stripeError(undefined, "StripeConnectionError"));
    const result = await handleSignupCheckoutCompleted(input(checkoutEvent()));
    expect(result.status).toBe(500);
    expect(store.recordProviderEvent).not.toHaveBeenCalled();
  });

  it("answers 500 when finishing the event fails, so Stripe redelivers", async () => {
    store.finishProviderEvent.mockRejectedValue(new SignupPaymentRpcError("DATABASE_OPERATION_FAILED", null));
    const result = await handleSignupCheckoutCompleted(input(checkoutEvent()));
    expect(result.status).toBe(500);
  });

  it("digests only the parts of an event that survive redelivery", () => {
    const base = { id: "evt_1", type: "payment_intent.succeeded", created: NOW_S, account: ACCOUNT, livemode: false, data: { object: { id: "pi_1" } } };
    const first = signupEventDigestSource({ ...base, pending_webhooks: 1, request: { id: null } } as never);
    const retry = signupEventDigestSource({ ...base, pending_webhooks: 3, request: { id: "req_1" } } as never);
    expect(retry).toBe(first);
    expect(signupEventDigestSource({ ...base, data: { object: { id: "pi_2" } } } as never)).not.toBe(first);
  });
});

describe("checkout.session.completed, automatic capture (uncapped form)", () => {
  beforeEach(() => {
    stripe.checkout.sessions.retrieve.mockResolvedValue(session({
      payment_status: "paid",
      metadata: metadata({ onzio_capture_mode: "automatic" }),
      payment_intent: intent({ status: "succeeded", amount_capturable: 0, metadata: metadata({ onzio_capture_mode: "automatic" }) }),
    }));
  });

  it("confirms without capturing", async () => {
    const result = await handleSignupCheckoutCompleted(input(checkoutEvent()));
    expect(result.body).toEqual({ received: true, outcome: "applied", action: "confirmed" });
    expect(store.recordAuthorized).not.toHaveBeenCalled();
    expect(stripe.paymentIntents.capture).not.toHaveBeenCalled();
    expect(store.confirmCaptured).toHaveBeenCalledWith({
      clubId: CLUB, paymentIntentId: "pi_1", checkoutSessionId: "cs_1", eventId: "evt_checkout_session_completed",
    });
  });

  it("refunds a duplicate payment with a per-attempt idempotency key", async () => {
    store.confirmCaptured.mockResolvedValue({ action: "refund_duplicate", attempt_id: ATTEMPT, payment_id: PAYMENT });

    const result = await handleSignupCheckoutCompleted(input(checkoutEvent()));
    expect(result.body).toMatchObject({ outcome: "applied", action: "refunded" });
    expect(stripe.refunds.create).toHaveBeenCalledWith(
      { payment_intent: "pi_1" },
      { stripeAccount: ACCOUNT, idempotencyKey: `signup-auto-refund:${CLUB}:${ATTEMPT}` },
    );
    expect(store.releaseAttempt).not.toHaveBeenCalled();
  });

  it.each(["FORM_FULL", "SIGNUP_CANCELLED"])("refunds a released payment (%s) and closes the attempt", async (reason) => {
    store.confirmCaptured.mockResolvedValue({ action: "refund_released", reason, attempt_id: ATTEMPT, payment_id: PAYMENT });

    const result = await handleSignupCheckoutCompleted(input(checkoutEvent()));
    expect(result.body).toMatchObject({ outcome: "applied", action: "refunded" });
    expect(stripe.refunds.create).toHaveBeenCalledTimes(1);
    expect(store.releaseAttempt).toHaveBeenCalledWith(expect.objectContaining({ outcome: "cancelled", paymentIntentId: "pi_1" }));
  });

  it("treats an already refunded charge as refunded", async () => {
    store.confirmCaptured.mockResolvedValue({ action: "refund_duplicate", attempt_id: ATTEMPT, payment_id: PAYMENT });
    stripe.refunds.create.mockRejectedValue(stripeError("charge_already_refunded"));
    const result = await handleSignupCheckoutCompleted(input(checkoutEvent()));
    expect(result.body).toMatchObject({ outcome: "applied", action: "refunded" });
  });

  it("answers 500 when the automatic refund fails, so it is retried", async () => {
    store.confirmCaptured.mockResolvedValue({ action: "refund_duplicate", attempt_id: ATTEMPT, payment_id: PAYMENT });
    stripe.refunds.create.mockRejectedValue(stripeError(undefined, "StripeAPIError"));
    const result = await handleSignupCheckoutCompleted(input(checkoutEvent()));
    expect(result.status).toBe(500);
    expect(store.finishProviderEvent).not.toHaveBeenCalled();
  });

  it("ignores a completed session whose intent is still processing", async () => {
    stripe.checkout.sessions.retrieve.mockResolvedValue(session({ payment_intent: intent({ status: "processing" }) }));
    store.findAttemptByCheckout.mockResolvedValue({ id: ATTEMPT, provider_checkout_id: "cs_1" });
    const result = await handleSignupCheckoutCompleted(input(checkoutEvent()));
    expect(result.body).toMatchObject({ outcome: "applied", action: "none" });
    expect(store.confirmCaptured).not.toHaveBeenCalled();
  });
});

describe("canonical contract checks", () => {
  it.each([
    ["club", { metadata: metadata({ onzio_club_id: OTHER_CLUB }) }, "SIGNUP_CLUB_MISMATCH"],
    ["environment", { metadata: metadata({ onzio_ledger_environment: "production" }) }, "SIGNUP_ENVIRONMENT_MISMATCH"],
    ["flow", { metadata: { ...metadata(), onzio_flow: "registration" } }, "SIGNUP_FLOW_MISMATCH"],
    ["amount", { amount_total: AMOUNT + 1 }, "SIGNUP_AMOUNT_MISMATCH"],
    ["currency", { currency: "cad" }, "SIGNUP_CURRENCY_MISMATCH"],
    ["signup", { client_reference_id: "66666666-6666-4666-8666-666666666666" }, "SIGNUP_PAYMENT_MISMATCH"],
    ["mode", { mode: "subscription" }, "SIGNUP_CHECKOUT_MODE_MISMATCH"],
    ["intent", { payment_intent: "pi_unexpanded" }, "PAYMENT_INTENT_REQUIRED"],
    ["intent club", { payment_intent: intent({ metadata: metadata({ onzio_club_id: OTHER_CLUB }) }) }, "SIGNUP_CLUB_MISMATCH"],
    ["intent amount", { payment_intent: intent({ amount: AMOUNT - 1 }) }, "SIGNUP_AMOUNT_MISMATCH"],
    ["capturable amount", { payment_intent: intent({ amount_capturable: AMOUNT - 1 }) }, "SIGNUP_CAPTURABLE_AMOUNT_MISMATCH"],
  ])("rejects a %s mismatch with 200 and a durable rejection", async (_label, overrides, code) => {
    stripe.checkout.sessions.retrieve.mockResolvedValue(session(overrides));

    const result = await handleSignupCheckoutCompleted(input(checkoutEvent()));
    expect(result).toEqual({ status: 200, body: { received: true, rejected: code } });
    expect(store.finishProviderEvent).toHaveBeenCalledWith("evt_checkout_session_completed", "rejected", code);
    expect(store.recordAuthorized).not.toHaveBeenCalled();
    expect(store.confirmCaptured).not.toHaveBeenCalled();
  });

  it("rejects a session whose payment row is missing", async () => {
    store.findPayment.mockResolvedValue(null);
    const result = await handleSignupCheckoutCompleted(input(checkoutEvent()));
    expect(result.body).toEqual({ received: true, rejected: "SIGNUP_PAYMENT_NOT_FOUND" });
  });

  it("ignores a session that is not complete", async () => {
    stripe.checkout.sessions.retrieve.mockResolvedValue(session({ status: "open" }));
    const result = await handleSignupCheckoutCompleted(input(checkoutEvent()));
    expect(result.body).toEqual({ received: true, outcome: "ignored", code: "CHECKOUT_SESSION_NOT_COMPLETE" });
    expect(store.finishProviderEvent).toHaveBeenCalledWith(expect.any(String), "ignored", "CHECKOUT_SESSION_NOT_COMPLETE");
  });
});

describe("orphan checkout (no recorded attempt)", () => {
  it("retries while the attempt may still be committing", async () => {
    store.recordAuthorized.mockRejectedValue(new SignupPaymentRpcError("ATTEMPT_NOT_FOUND", "P0002"));
    const result = await handleSignupCheckoutCompleted(input(checkoutEvent()));
    expect(result.status).toBe(500);
    expect(stripe.paymentIntents.cancel).not.toHaveBeenCalled();
  });

  it("voids an old orphan authorization and rejects the event", async () => {
    store.recordAuthorized.mockRejectedValue(new SignupPaymentRpcError("ATTEMPT_NOT_FOUND", "P0002"));
    const result = await handleSignupCheckoutCompleted(input(checkoutEvent({ created: NOW_S - 3600 })));
    expect(result.body).toEqual({ received: true, rejected: "ATTEMPT_NOT_FOUND" });
    expect(stripe.paymentIntents.cancel).toHaveBeenCalledWith(
      "pi_1", { cancellation_reason: "abandoned" }, expect.objectContaining({ stripeAccount: ACCOUNT }),
    );
  });

  it("refunds an old orphan automatic payment and rejects the event", async () => {
    stripe.checkout.sessions.retrieve.mockResolvedValue(session({ payment_status: "paid", payment_intent: intent({ status: "succeeded" }) }));
    store.confirmCaptured.mockRejectedValue(new SignupPaymentRpcError("ATTEMPT_NOT_FOUND", "P0002"));
    const result = await handleSignupCheckoutCompleted(input(checkoutEvent({ created: NOW_S - 3600 })));
    expect(result.body).toEqual({ received: true, rejected: "ATTEMPT_NOT_FOUND" });
    expect(stripe.refunds.create).toHaveBeenCalledWith({ payment_intent: "pi_1" }, expect.objectContaining({ stripeAccount: ACCOUNT }));
  });

  describe("delayed payment still processing", () => {
    const processing = () =>
      session({ payment_status: "unpaid", payment_intent: intent({ status: "processing", amount_capturable: 0 }) });

    beforeEach(() => {
      stripe.checkout.sessions.retrieve.mockResolvedValue(processing());
    });

    it("retries (500, not applied) inside the grace window when no attempt is recorded", async () => {
      const result = await handleSignupCheckoutCompleted(input(checkoutEvent()));
      expect(result.status).toBe(500);
      expect(store.findAttemptByCheckout).toHaveBeenCalledWith(CLUB, "cs_1");
      expect(store.finishProviderEvent).not.toHaveBeenCalled();
      expect(stripe.refunds.create).not.toHaveBeenCalled();
    });

    it("finishes without a refund past grace, then refunds on payment_intent.succeeded", async () => {
      const result = await handleSignupCheckoutCompleted(input(checkoutEvent({ created: NOW_S - 3600 })));
      expect(result.body).toEqual({ received: true, outcome: "ignored", code: "ORPHAN_CHECKOUT_UNSETTLED" });
      expect(store.finishProviderEvent).not.toHaveBeenCalledWith(expect.anything(), "applied", expect.anything());
      expect(stripe.refunds.create).not.toHaveBeenCalled();

      stripe.paymentIntents.retrieve.mockResolvedValue(intent({ status: "succeeded", amount_capturable: 0 }));
      stripe.checkout.sessions.retrieve.mockResolvedValue(session({ created: NOW_S - 3600 }));
      store.confirmCaptured.mockRejectedValue(new SignupPaymentRpcError("ATTEMPT_NOT_FOUND", "P0002"));
      await handleSignupPaymentIntentSucceeded(input(succeededEvent()));
      expect(stripe.refunds.create).toHaveBeenCalledTimes(1);
      expect(stripe.refunds.create).toHaveBeenCalledWith(
        { payment_intent: "pi_1" },
        expect.objectContaining({ stripeAccount: ACCOUNT, idempotencyKey: `signup-auto-refund:${CLUB}:cs_1` }),
      );
    });

    it("stays applied, without a refund, when an attempt is recorded", async () => {
      store.findAttemptByCheckout.mockResolvedValue({ id: ATTEMPT, provider_checkout_id: "cs_1" });
      const result = await handleSignupCheckoutCompleted(input(checkoutEvent({ created: NOW_S - 3600 })));
      expect(result.body).toEqual({ received: true, outcome: "applied", action: "none" });
      expect(stripe.refunds.create).not.toHaveBeenCalled();
    });
  });

  it("retries payment_intent.succeeded for an orphan session still inside grace", async () => {
    stripe.paymentIntents.retrieve.mockResolvedValue(intent({ status: "succeeded", amount_capturable: 0 }));
    stripe.checkout.sessions.retrieve.mockResolvedValue(session({ created: NOW_S - 5 * 60 }));
    store.confirmCaptured.mockRejectedValue(new SignupPaymentRpcError("ATTEMPT_NOT_FOUND", "P0002"));
    const result = await handleSignupPaymentIntentSucceeded(input(succeededEvent()));
    expect(result.status).toBe(500);
    expect(stripe.refunds.create).not.toHaveBeenCalled();
    expect(store.finishProviderEvent).not.toHaveBeenCalled();
  });
});

describe("payment_intent.succeeded", () => {
  beforeEach(() => {
    stripe.paymentIntents.retrieve.mockResolvedValue(intent({ status: "succeeded", amount_capturable: 0 }));
  });

  it("confirms by the intent's recorded attempt", async () => {
    store.findAttemptByIntent.mockResolvedValue({ id: ATTEMPT, provider_checkout_id: "cs_recorded" });

    const result = await handleSignupPaymentIntentSucceeded(input(succeededEvent()));
    expect(result.body).toEqual({ received: true, outcome: "applied", action: "confirmed" });
    expect(stripe.paymentIntents.retrieve).toHaveBeenCalledWith("pi_1", { expand: ["latest_charge"] }, { stripeAccount: ACCOUNT });
    expect(stripe.checkout.sessions.list).not.toHaveBeenCalled();
    expect(store.confirmCaptured).toHaveBeenCalledWith({
      clubId: CLUB, paymentIntentId: "pi_1", checkoutSessionId: "cs_recorded", eventId: "evt_payment_intent_succeeded",
    });
  });

  it("resolves the checkout session when it arrives before checkout.session.completed", async () => {
    const result = await handleSignupPaymentIntentSucceeded(input(succeededEvent()));
    expect(result.status).toBe(200);
    expect(stripe.checkout.sessions.list).toHaveBeenCalledWith({ payment_intent: "pi_1", limit: 1 }, { stripeAccount: ACCOUNT });
    expect(store.confirmCaptured).toHaveBeenCalledWith(expect.objectContaining({ checkoutSessionId: "cs_1" }));
  });

  it("ignores intents that are not sign-ups' without writing the inbox", async () => {
    stripe.paymentIntents.retrieve.mockResolvedValue(intent({ status: "succeeded", metadata: { registration_id: "r" } }));
    const result = await handleSignupPaymentIntentSucceeded(input(succeededEvent()));
    expect(result).toEqual({ status: 200, body: { received: true, ignored: true } });
    expect(store.recordProviderEvent).not.toHaveBeenCalled();
  });

  it("refunds a duplicate payment", async () => {
    store.confirmCaptured.mockResolvedValue({ action: "refund_duplicate", attempt_id: ATTEMPT, payment_id: PAYMENT });
    const result = await handleSignupPaymentIntentSucceeded(input(succeededEvent()));
    expect(result.body).toMatchObject({ action: "refunded" });
    expect(stripe.refunds.create).toHaveBeenCalledWith(
      { payment_intent: "pi_1" }, expect.objectContaining({ idempotencyKey: `signup-auto-refund:${CLUB}:${ATTEMPT}` }),
    );
  });

  it("ignores an intent with no attempt", async () => {
    stripe.checkout.sessions.list.mockResolvedValue({ data: [] });
    store.confirmCaptured.mockRejectedValue(new SignupPaymentRpcError("ATTEMPT_NOT_FOUND", "P0002"));
    const result = await handleSignupPaymentIntentSucceeded(input(succeededEvent()));
    expect(result.body).toEqual({ received: true, outcome: "ignored", code: "ATTEMPT_NOT_FOUND" });
    expect(store.confirmCaptured).toHaveBeenCalledWith(expect.objectContaining({ checkoutSessionId: null }));
  });

  it("ignores an event whose canonical intent no longer succeeded", async () => {
    stripe.paymentIntents.retrieve.mockResolvedValue(intent({ status: "requires_capture" }));
    const result = await handleSignupPaymentIntentSucceeded(input(succeededEvent()));
    expect(result.body).toEqual({ received: true, outcome: "ignored", code: "PAYMENT_INTENT_STATUS_CHANGED" });
    expect(store.confirmCaptured).not.toHaveBeenCalled();
  });

  it("rejects an intent from another club", async () => {
    stripe.paymentIntents.retrieve.mockResolvedValue(intent({ status: "succeeded", metadata: metadata({ onzio_club_id: OTHER_CLUB }) }));
    const result = await handleSignupPaymentIntentSucceeded(input(succeededEvent()));
    expect(result.body).toEqual({ received: true, rejected: "SIGNUP_CLUB_MISMATCH" });
  });
});

describe("payment_intent.canceled", () => {
  it.each([
    ["automatic", "expired"],
    ["abandoned", "cancelled"],
    ["requested_by_customer", "cancelled"],
  ])("releases a %s cancellation as %s", async (reason, outcome) => {
    stripe.paymentIntents.retrieve.mockResolvedValue(intent({ status: "canceled", cancellation_reason: reason }));
    store.releaseAttempt.mockResolvedValue({ action: "released", attempt_id: ATTEMPT, outcome });

    const result = await handleSignupPaymentIntentCanceled(input(canceledEvent()));
    expect(result.body).toEqual({ received: true, outcome: "applied", action: outcome });
    expect(stripe.paymentIntents.retrieve).toHaveBeenCalledWith("pi_1", {}, { stripeAccount: ACCOUNT });
    expect(store.releaseAttempt).toHaveBeenCalledWith({
      clubId: CLUB,
      outcome,
      checkoutSessionId: "cs_1",
      paymentIntentId: "pi_1",
      eventId: "evt_payment_intent_canceled",
      reason,
    });
  });

  it("is a no-op for an attempt that is already settled (our own void)", async () => {
    stripe.paymentIntents.retrieve.mockResolvedValue(intent({ status: "canceled", cancellation_reason: "abandoned" }));
    store.releaseAttempt.mockResolvedValue({ action: "none", attempt_id: ATTEMPT, outcome: "cancelled" });
    const result = await handleSignupPaymentIntentCanceled(input(canceledEvent()));
    expect(result.body).toMatchObject({ outcome: "applied", action: "none" });
  });

  it("ignores a canceled intent with no attempt", async () => {
    stripe.paymentIntents.retrieve.mockResolvedValue(intent({ status: "canceled" }));
    store.releaseAttempt.mockRejectedValue(new SignupPaymentRpcError("ATTEMPT_NOT_FOUND", "P0002"));
    const result = await handleSignupPaymentIntentCanceled(input(canceledEvent()));
    expect(result.body).toEqual({ received: true, outcome: "ignored", code: "ATTEMPT_NOT_FOUND" });
  });
});

describe("charge.refunded", () => {
  function charge(overrides: Record<string, unknown> = {}) {
    return {
      id: "ch_1",
      currency: "usd",
      amount_refunded: 4_000,
      metadata: {},
      payment_intent: intent({ status: "succeeded" }),
      ...overrides,
    } as never;
  }
  const refundEvent = () => event("charge.refunded", { id: "ch_1" });

  it("applies the cumulative refund without releasing the spot", async () => {
    const result = await handleSignupChargeRefunded({ ...input(refundEvent()), charge: charge() });
    expect(result.body).toEqual({ received: true, outcome: "applied" });
    expect(store.applyRefund).toHaveBeenCalledWith({
      clubId: CLUB, paymentIntentId: "pi_1", amountRefundedCents: 4_000, eventId: "evt_charge_refunded",
    });
    expect(store.finishProviderEvent).toHaveBeenCalledWith("evt_charge_refunded", "applied", undefined);
  });

  it("reports an already applied refund", async () => {
    store.applyRefund.mockResolvedValue({ payment_id: PAYMENT, status: "refunded", amount_refunded_cents: 4_000, already_applied: true });
    const result = await handleSignupChargeRefunded({ ...input(refundEvent()), charge: charge() });
    expect(result.body).toEqual({ received: true, outcome: "applied", code: "ALREADY_APPLIED" });
  });

  it.each(["PAYMENT_NOT_FOUND", "PAYMENT_NOT_PAID"])("ignores our own refund of an unpaid intent (%s)", async (code) => {
    store.applyRefund.mockRejectedValue(new SignupPaymentRpcError(code, "P0002"));
    const result = await handleSignupChargeRefunded({ ...input(refundEvent()), charge: charge() });
    expect(result.body).toEqual({ received: true, outcome: "ignored", code });
  });

  it.each([
    ["currency", { currency: "eur" }, "SIGNUP_CURRENCY_MISMATCH"],
    ["amount", { amount_refunded: 0 }, "SIGNUP_REFUND_AMOUNT_INVALID"],
    ["club", { payment_intent: intent({ metadata: metadata({ onzio_club_id: OTHER_CLUB }) }) }, "SIGNUP_CLUB_MISMATCH"],
    ["environment", { metadata: metadata({ onzio_ledger_environment: "production" }) }, "SIGNUP_ENVIRONMENT_MISMATCH"],
    ["intent", { payment_intent: null }, "PAYMENT_INTENT_REQUIRED"],
  ])("rejects a %s mismatch", async (_label, overrides, code) => {
    const result = await handleSignupChargeRefunded({ ...input(refundEvent()), charge: charge(overrides) });
    expect(result.body).toEqual({ received: true, rejected: code });
    expect(store.applyRefund).not.toHaveBeenCalled();
  });

  it("rejects a refund larger than the payment", async () => {
    store.applyRefund.mockRejectedValue(new SignupPaymentRpcError("INVALID_REFUND_AMOUNT", "22023"));
    const result = await handleSignupChargeRefunded({ ...input(refundEvent()), charge: charge() });
    expect(result.body).toEqual({ received: true, rejected: "INVALID_REFUND_AMOUNT" });
  });

  it("classifies sign-ups refunds by metadata, then by a recorded payment", async () => {
    const s = store as unknown as SignupPaymentStore;
    expect(await isSignupRefundCharge(charge({ metadata: metadata() }), CLUB, { store: s })).toBe(true);
    expect(await isSignupRefundCharge(charge(), CLUB, { store: s })).toBe(true);
    const plain = charge({ payment_intent: "pi_plain" });
    expect(await isSignupRefundCharge(plain, CLUB, { store: s })).toBe(false);
    expect(store.findPaymentByProviderId).toHaveBeenCalledWith(CLUB, "pi_plain");
    store.findPaymentByProviderId.mockResolvedValue({ id: PAYMENT });
    expect(await isSignupRefundCharge(plain, CLUB, { store: s })).toBe(true);
    store.findPaymentByProviderId.mockClear();
    const isRegistrationPayment = vi.fn().mockResolvedValue(true);
    expect(await isSignupRefundCharge(plain, CLUB, { store: s, isRegistrationPayment })).toBe(false);
    expect(store.findPaymentByProviderId).not.toHaveBeenCalled();
    expect(await isSignupRefundCharge(charge({ payment_intent: null }), CLUB, { store: s })).toBe(false);
  });
});

describe("routing predicate", () => {
  it("routes payment_intent events and flagged checkout sessions to sign-ups", () => {
    const flagged = { type: "checkout.session.completed", data: { object: { metadata: metadata() } } };
    const legacy = { type: "checkout.session.completed", data: { object: { metadata: { registration_id: "r" } } } };
    expect(isSignupConnectEvent(flagged as never)).toBe(true);
    expect(isSignupConnectEvent(legacy as never)).toBe(false);
    expect(isSignupConnectEvent({ type: "payment_intent.succeeded", data: { object: {} } } as never)).toBe(true);
    expect(isSignupConnectEvent({ type: "payment_intent.canceled", data: { object: {} } } as never)).toBe(true);
    expect(isSignupConnectEvent({ type: "charge.refunded", data: { object: { metadata: metadata() } } } as never)).toBe(false);
    expect(isSignupConnectEvent({ type: "account.updated", data: { object: {} } } as never)).toBe(false);
  });
});

describe("logging", () => {
  it("logs ids and codes only, never the participant's email", async () => {
    store.confirmCaptured.mockResolvedValue({ action: "refund_duplicate", attempt_id: ATTEMPT, payment_id: PAYMENT });
    await handleSignupCheckoutCompleted(input(checkoutEvent()));
    stripe.checkout.sessions.retrieve.mockRejectedValue(stripeError(undefined, "StripeConnectionError"));
    await handleSignupCheckoutCompleted(input(checkoutEvent()));

    expect(logs.length).toBeGreaterThan(0);
    for (const line of logs) {
      expect(line).not.toContain(CONTACT_EMAIL);
      expect(line).not.toContain("stripe said no");
      expect(line).not.toMatch(/sk_(test|live)_|whsec_/);
      expect(() => JSON.parse(line)).not.toThrow();
    }
  });
});

describe("createSignupPaymentStore", () => {
  describe("the club's public pages, which say when a form is full", () => {
    const authorized = { clubId: CLUB, checkoutSessionId: "cs_1", paymentIntentId: "pi_1", captureBefore: null, eventId: null };
    const captured = { clubId: CLUB, checkoutSessionId: "cs_1", paymentIntentId: "pi_1", eventId: null };
    const released = { clubId: CLUB, outcome: "cancelled", checkoutSessionId: "cs_1", paymentIntentId: null, eventId: null, reason: "x" } as const;

    beforeEach(() => { revalidateClub.mockReset(); });

    it.each([
      ["a hold", { action: "capture_intent", already_applied: false }, (store: SignupPaymentStore) => store.recordAuthorized(authorized)],
      ["a captured payment", { action: "confirmed", already_applied: false }, (store: SignupPaymentStore) => store.confirmCaptured(captured)],
      ["a released hold", { action: "released" }, (store: SignupPaymentStore) => store.releaseAttempt(released)],
    ])("are refreshed after %s", async (_name, data, act) => {
      await act(createSignupPaymentStore(fakeClient(data).client));
      expect(revalidateClub.mock.calls).toEqual([[CLUB]]);
    });

    it.each([
      ["a repeated hold", { action: "capture_intent", already_applied: true }, (store: SignupPaymentStore) => store.recordAuthorized(authorized)],
      ["a repeated capture", { action: "confirmed", already_applied: true }, (store: SignupPaymentStore) => store.confirmCaptured(captured)],
      ["a release that changed nothing", { action: "none" }, (store: SignupPaymentStore) => store.releaseAttempt(released)],
    ])("are left alone after %s", async (_name, data, act) => {
      await act(createSignupPaymentStore(fakeClient(data).client));
      expect(revalidateClub).not.toHaveBeenCalled();
    });

    it("never fail a payment that is already recorded", async () => {
      revalidateClub.mockImplementation(() => { throw new Error("no cache here"); });
      const data = { action: "confirmed", already_applied: false };
      await expect(createSignupPaymentStore(fakeClient(data).client).confirmCaptured(captured)).resolves.toEqual(data);
    });
  });

  function fakeClient(data: unknown = {}) {
    const rpc = vi.fn().mockResolvedValue({ data, error: null });
    const client = { schema: vi.fn(() => ({ rpc, from: vi.fn() })) } as unknown as SignupPaymentsClient;
    return { client, rpc };
  }

  it("maps every call to its M1b RPC, leaving absent optional arguments to the SQL default", async () => {
    const { client, rpc } = fakeClient({ action: "capture_intent", attempt_id: ATTEMPT });
    const paymentStore = createSignupPaymentStore(client);

    await paymentStore.recordAuthorized({ clubId: CLUB, checkoutSessionId: "cs_1", paymentIntentId: "pi_1", captureBefore: null, eventId: null });
    expect(rpc).toHaveBeenLastCalledWith("record_payment_attempt_authorized", {
      p_club_id: CLUB, p_provider: "stripe", p_provider_checkout_id: "cs_1", p_provider_payment_intent_id: "pi_1", p_capture_before: null,
    });

    await paymentStore.releaseAttempt({ clubId: CLUB, outcome: "expired", checkoutSessionId: "cs_1", paymentIntentId: null, eventId: null, reason: "checkout_session_expired" });
    expect(rpc).toHaveBeenLastCalledWith("release_payment_attempt", {
      p_club_id: CLUB, p_provider: "stripe", p_outcome: "expired", p_provider_checkout_id: "cs_1", p_reason: "checkout_session_expired",
    });

    await paymentStore.applyRefund({ clubId: CLUB, paymentIntentId: "pi_1", amountRefundedCents: 4_000, eventId: "evt_1" });
    expect(rpc).toHaveBeenLastCalledWith("apply_provider_refund_event", {
      p_club_id: CLUB, p_provider: "stripe", p_provider_payment_id: "pi_1", p_amount_refunded_cents: 4_000, p_provider_event_id: "evt_1", p_release_spot: false,
    });

    await paymentStore.createAttempt({
      clubId: CLUB, signupId: SIGNUP, environment: "test", checkoutSessionId: "cs_1", captureMode: "manual", expiresAt: "2026-12-20T12:31:00.000Z", methodId: null,
    });
    expect(rpc).toHaveBeenLastCalledWith("create_payment_attempt", {
      p_club_id: CLUB, p_signup_id: SIGNUP, p_provider: "stripe", p_environment: "test", p_provider_checkout_id: "cs_1",
      p_capture_mode: "manual", p_expires_at: "2026-12-20T12:31:00.000Z",
    });

    await paymentStore.markCapturing(CLUB, ATTEMPT);
    expect(rpc).toHaveBeenLastCalledWith("mark_payment_attempt_capturing", { p_club_id: CLUB, p_attempt_id: ATTEMPT });

    await paymentStore.confirmCaptured({ clubId: CLUB, paymentIntentId: "pi_1", checkoutSessionId: "cs_1", eventId: "evt_1" });
    expect(rpc).toHaveBeenLastCalledWith("confirm_payment_attempt_captured", {
      p_club_id: CLUB, p_provider: "stripe", p_provider_payment_intent_id: "pi_1", p_provider_checkout_id: "cs_1", p_provider_event_id: "evt_1",
    });

    await paymentStore.finishProviderEvent("evt_1", "rejected", "SIGNUP_CLUB_MISMATCH");
    expect(rpc).toHaveBeenLastCalledWith("finish_payment_provider_event", {
      p_provider: "stripe", p_event_id: "evt_1", p_outcome: "rejected", p_rejection_code: "SIGNUP_CLUB_MISMATCH",
    });
  });

  it("reads the inbox claim and surfaces the RPC's contract code", async () => {
    const { client, rpc } = fakeClient({ already_received: true, outcome: "received" });
    const paymentStore = createSignupPaymentStore(client);
    await expect(paymentStore.recordProviderEvent({
      eventId: "evt_1", clubId: CLUB, environment: "test", eventType: "charge.refunded", occurredAt: "2026-12-20T12:00:00.000Z", payloadDigest: "d",
    })).resolves.toEqual({ alreadyReceived: true, outcome: "received" });

    rpc.mockResolvedValue({ data: null, error: { code: "23505", message: "PAYLOAD_DIGEST_MISMATCH" } });
    await expect(paymentStore.markCapturing(CLUB, ATTEMPT)).rejects.toMatchObject({ code: "PAYLOAD_DIGEST_MISMATCH", sqlstate: "23505" });

    rpc.mockResolvedValue({ data: null, error: { code: "08006", message: "connection to server lost: host db.internal" } });
    await expect(paymentStore.markCapturing(CLUB, ATTEMPT)).rejects.toMatchObject({ code: "DATABASE_OPERATION_FAILED" });
  });
});
