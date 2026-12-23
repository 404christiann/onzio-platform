import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Route-level contract for app/api/stripe/connect-webhook: sign-ups v2 events reach the sign-ups
// handlers (and never the legacy stripe_events ledger), while registration checkout, refund and
// account events keep their exact legacy path.

const mocks = vi.hoisted(() => ({
  verifyWebhookEvent: vi.fn(),
  getStripeClient: vi.fn(),
  sessionRetrieve: vi.fn(),
  chargeRetrieve: vi.fn(),
  accountRetrieve: vi.fn(),
  eventExists: vi.fn(),
  getConnect: vi.fn(),
  getRegistration: vi.fn(),
  applyCheckout: vi.fn(),
  applyRefund: vi.fn(),
  applyConnect: vi.fn(),
  recordRejection: vi.fn(),
  sendNotifications: vi.fn(),
  recordNotificationFailure: vi.fn(),
  mapStatus: vi.fn(),
  signupCheckout: vi.fn(),
  signupSucceeded: vi.fn(),
  signupCanceled: vi.fn(),
  signupRefund: vi.fn(),
  createServiceRoleClient: vi.fn(),
  signupPaymentLookup: vi.fn(),
  config: {
    environment: "staging" as "staging" | "production",
    ledgerEnvironment: "test" as "test" | "production",
    webhookSecret: "whsec_connect_test",
  },
}));

vi.mock("@/lib/stripe-config", () => ({ getStripeRegistrationRuntimeConfig: () => mocks.config }));
vi.mock("@/lib/stripe-client", () => ({ getStripeClient: mocks.getStripeClient }));
vi.mock("@/lib/stripe-event-routing", () => ({ verifyWebhookEvent: mocks.verifyWebhookEvent }));
vi.mock("@/lib/stripe-connect", () => ({ mapConnectAccountStatus: mocks.mapStatus }));
vi.mock("@/lib/supabase-service-role", () => ({ createServiceRoleClient: mocks.createServiceRoleClient }));
vi.mock("@/lib/stripe-connect-accounts", () => ({
  stripeEventExists: mocks.eventExists,
  getClubConnectRecordByAccount: mocks.getConnect,
  applyConnectAccountEvent: mocks.applyConnect,
  recordStripeEventRejection: mocks.recordRejection,
}));
vi.mock("@/lib/registration-service", () => ({
  getRegistrationPaymentProjection: mocks.getRegistration,
  applyRegistrationCheckoutEvent: mocks.applyCheckout,
  applyRegistrationRefundEvent: mocks.applyRefund,
}));
vi.mock("@/lib/email/send-registration-notifications", () => ({
  sendRegistrationNotifications: mocks.sendNotifications,
  recordRegistrationNotificationFailure: mocks.recordNotificationFailure,
}));
// The real routing predicates and refund classifier; only the transition handlers are stubbed.
vi.mock("@/lib/signups/stripe-payment-service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/signups/stripe-payment-service")>()),
  handleSignupCheckoutCompleted: mocks.signupCheckout,
  handleSignupPaymentIntentSucceeded: mocks.signupSucceeded,
  handleSignupPaymentIntentCanceled: mocks.signupCanceled,
  handleSignupChargeRefunded: mocks.signupRefund,
}));

import { POST } from "@/app/api/stripe/connect-webhook/route";

const clubId = "11111111-1111-4111-8111-111111111111";
const formId = "22222222-2222-4222-8222-222222222222";
const registrationId = "33333333-3333-4333-8333-333333333333";
const accountId = "acct_1ConnectTest";
const signupMetadata = {
  onzio_flow: "signup_v2",
  onzio_club_id: clubId,
  onzio_ledger_environment: "test",
};

function event(type: string, object: Record<string, unknown> = {}, overrides: Record<string, unknown> = {}) {
  return {
    id: `evt_${type.replaceAll(".", "_")}`,
    type,
    account: accountId,
    created: 1_800_000_000,
    livemode: false,
    pending_webhooks: 1,
    data: { object },
    ...overrides,
  };
}

function request() {
  return new Request("https://alpha.example/api/stripe/connect-webhook", {
    method: "POST",
    headers: { "stripe-signature": "test-signature" },
    body: "{\"test\":true}",
  });
}

function signupResult(body: Record<string, unknown> = { received: true, outcome: "applied" }, status = 200) {
  return { status, body };
}

/** A query builder that resolves to one signup_payments lookup result. */
function serviceRoleClient() {
  const query: Record<string, unknown> = {};
  for (const method of ["select", "eq", "in", "or", "order", "limit"]) query[method] = () => query;
  query.maybeSingle = () => mocks.signupPaymentLookup();
  return { schema: () => ({ from: () => query, rpc: vi.fn() }) };
}

function prepare(eventValue: ReturnType<typeof event>) {
  mocks.verifyWebhookEvent.mockReturnValue(eventValue);
  mocks.getStripeClient.mockReturnValue({
    checkout: { sessions: { retrieve: mocks.sessionRetrieve } },
    charges: { retrieve: mocks.chargeRetrieve },
    accounts: { retrieve: mocks.accountRetrieve },
  });
  mocks.eventExists.mockResolvedValue(false);
  mocks.getConnect.mockResolvedValue({ club_id: clubId, stripe_account_id: accountId, environment: "test" });
  mocks.getRegistration.mockResolvedValue(null);
  mocks.createServiceRoleClient.mockImplementation(serviceRoleClient);
  mocks.signupPaymentLookup.mockResolvedValue({ data: null, error: null });
  for (const handler of [mocks.signupCheckout, mocks.signupSucceeded, mocks.signupCanceled, mocks.signupRefund]) {
    handler.mockResolvedValue(signupResult());
  }
  mocks.applyCheckout.mockResolvedValue({ action: "applied" });
  mocks.applyRefund.mockResolvedValue({ action: "refunded" });
  mocks.applyConnect.mockResolvedValue({ action: "updated" });
  mocks.recordRejection.mockResolvedValue(undefined);
  mocks.sendNotifications.mockResolvedValue(undefined);
}

function expectNoLegacyLedger() {
  expect(mocks.eventExists).not.toHaveBeenCalled();
  expect(mocks.applyCheckout).not.toHaveBeenCalled();
  expect(mocks.applyRefund).not.toHaveBeenCalled();
  expect(mocks.recordRejection).not.toHaveBeenCalled();
}

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  mocks.config.environment = "staging";
  mocks.config.ledgerEnvironment = "test";
});

describe("sign-ups v2 checkout sessions", () => {
  it("routes a flagged checkout.session.completed to the sign-ups handler, skipping the legacy ledger", async () => {
    const webhookEvent = event("checkout.session.completed", { id: "cs_event", metadata: signupMetadata });
    prepare(webhookEvent);
    mocks.signupCheckout.mockResolvedValue(signupResult({ received: true, outcome: "applied", action: "captured" }));

    const response = await POST(request());

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ received: true, outcome: "applied", action: "captured" });
    expect(mocks.signupCheckout).toHaveBeenCalledWith(expect.objectContaining({
      event: webhookEvent,
      stripeAccountId: accountId,
      clubId,
      ledgerEnvironment: "test",
      payloadDigest: expect.stringMatching(/^[0-9a-f]{64}$/),
    }));
    expect(mocks.getConnect).toHaveBeenCalledWith(accountId);
    // The handler, not the legacy branch, reads the canonical session (with the intent expanded).
    expect(mocks.sessionRetrieve).not.toHaveBeenCalled();
    expectNoLegacyLedger();
  });

  it("keeps the sign-ups handler's 500 so Stripe redelivers", async () => {
    prepare(event("checkout.session.completed", { id: "cs_event", metadata: signupMetadata }));
    mocks.signupCheckout.mockResolvedValue(signupResult({ error: "SIGNUP_EVENT_PROCESSING_FAILED" }, 500));

    const response = await POST(request());
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "SIGNUP_EVENT_PROCESSING_FAILED" });
  });

  it("digests the stable event, so a redelivery with new pending_webhooks matches", async () => {
    const first = event("checkout.session.completed", { id: "cs_event", metadata: signupMetadata });
    prepare(first);
    await POST(request());
    prepare({ ...first, pending_webhooks: 4 });
    await POST(request());

    const [a, b] = mocks.signupCheckout.mock.calls.map((call) => (call[0] as { payloadDigest: string }).payloadDigest);
    expect(a).toBe(b);
  });

  it("runs an unflagged checkout through the untouched registration path", async () => {
    prepare(event("checkout.session.completed", { id: "cs_event" }));
    mocks.getRegistration.mockResolvedValue({
      id: registrationId, club_id: clubId, form_id: formId, status: "pending", amount_cents: 17_500,
      stripe_checkout_session_id: "cs_canonical", stripe_payment_intent_id: "pi_canonical",
    });
    mocks.sessionRetrieve.mockResolvedValue({
      id: "cs_canonical",
      metadata: { registration_id: registrationId, onzio_club_id: clubId, registration_form_id: formId, onzio_ledger_environment: "test" },
      client_reference_id: registrationId,
      mode: "payment",
      status: "complete",
      payment_status: "paid",
      currency: "usd",
      amount_total: 17_500,
      payment_intent: "pi_canonical",
    });

    const response = await POST(request());

    expect(response.status).toBe(200);
    expect(mocks.eventExists).toHaveBeenCalledWith("evt_checkout_session_completed");
    expect(mocks.sessionRetrieve).toHaveBeenCalledWith("cs_event", {}, { stripeAccount: accountId });
    expect(mocks.applyCheckout).toHaveBeenCalledWith(expect.objectContaining({ registrationId, paymentIntentId: "pi_canonical" }));
    expect(mocks.signupCheckout).not.toHaveBeenCalled();
  });

  it("still rejects an unpaid registration session exactly as before", async () => {
    prepare(event("checkout.session.completed", { id: "cs_event" }));
    mocks.sessionRetrieve.mockResolvedValue({
      id: "cs_canonical",
      metadata: { registration_id: registrationId, onzio_club_id: clubId, registration_form_id: formId, onzio_ledger_environment: "test" },
      payment_status: "unpaid",
    });

    expect(await (await POST(request())).json()).toEqual({ received: true, rejected: "REGISTRATION_CHECKOUT_MISMATCH" });
    expect(mocks.recordRejection).toHaveBeenCalled();
    expect(mocks.signupCheckout).not.toHaveBeenCalled();
  });
});

describe("payment_intent events", () => {
  it.each([
    ["payment_intent.succeeded", () => mocks.signupSucceeded, () => mocks.signupCanceled],
    ["payment_intent.canceled", () => mocks.signupCanceled, () => mocks.signupSucceeded],
  ])("routes %s to its sign-ups handler", async (type, handler, other) => {
    prepare(event(type, { id: "pi_event" }));

    const response = await POST(request());
    expect(response.status).toBe(200);
    expect(handler()).toHaveBeenCalledWith(expect.objectContaining({ clubId, stripeAccountId: accountId, ledgerEnvironment: "test" }));
    expect(other()).not.toHaveBeenCalled();
    expect(mocks.signupCheckout).not.toHaveBeenCalled();
    expectNoLegacyLedger();
  });

  it("passes through the handler's ignore for a non-sign-ups intent", async () => {
    prepare(event("payment_intent.succeeded", { id: "pi_registration" }));
    mocks.signupSucceeded.mockResolvedValue(signupResult({ received: true, ignored: true }));
    expect(await (await POST(request())).json()).toEqual({ received: true, ignored: true });
    expect(mocks.recordRejection).not.toHaveBeenCalled();
  });

  it("rejects a sign-ups event without a connected account", async () => {
    prepare(event("payment_intent.succeeded", { id: "pi_event" }, { account: undefined }));
    const response = await POST(request());
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "CONNECTED_ACCOUNT_REQUIRED" });
    expect(mocks.signupSucceeded).not.toHaveBeenCalled();
  });

  it("rejects a sign-ups event from an unknown or other-environment account", async () => {
    prepare(event("payment_intent.canceled", { id: "pi_event" }));
    mocks.getConnect.mockResolvedValue({ club_id: clubId, stripe_account_id: accountId, environment: "production" });
    const response = await POST(request());
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "UNKNOWN_CONNECTED_ACCOUNT" });

    mocks.getConnect.mockResolvedValue(null);
    expect((await POST(request())).status).toBe(400);
    expect(mocks.signupCanceled).not.toHaveBeenCalled();
  });

  it("answers 500 when the connected-account lookup fails", async () => {
    prepare(event("payment_intent.succeeded", { id: "pi_event" }));
    mocks.getConnect.mockRejectedValue(new Error("database unavailable"));
    const response = await POST(request());
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "CONNECT_EVENT_PROCESSING_FAILED" });
  });

  it("rejects a live sign-ups event in staging before any lookup", async () => {
    prepare(event("payment_intent.succeeded", { id: "pi_event" }, { livemode: true }));
    const response = await POST(request());
    expect(response.status).toBe(400);
    expect(mocks.getConnect).not.toHaveBeenCalled();
    expect(mocks.signupSucceeded).not.toHaveBeenCalled();
  });

  it("still ignores events outside the required set", async () => {
    prepare(event("payment_intent.created", { id: "pi_event" }));
    expect(await (await POST(request())).json()).toEqual({ received: true, ignored: true });
    expect(mocks.getStripeClient).not.toHaveBeenCalled();
  });
});

describe("charge.refunded", () => {
  const legacyRegistration = {
    id: registrationId, club_id: clubId, form_id: formId, status: "paid", amount_cents: 17_500,
    stripe_checkout_session_id: "cs_canonical", stripe_payment_intent_id: "pi_canonical",
  };

  it("routes a refund whose intent carries the sign-ups flag to the sign-ups handler", async () => {
    prepare(event("charge.refunded", { id: "ch_event" }));
    const charge = {
      id: "ch_canonical", currency: "usd", amount_refunded: 4_000, metadata: {},
      payment_intent: { id: "pi_signup", metadata: signupMetadata },
    };
    mocks.chargeRetrieve.mockResolvedValue(charge);

    const response = await POST(request());

    expect(response.status).toBe(200);
    expect(mocks.chargeRetrieve).toHaveBeenCalledWith("ch_event", { expand: ["payment_intent"] }, { stripeAccount: accountId });
    expect(mocks.signupRefund).toHaveBeenCalledWith(expect.objectContaining({ charge, clubId, stripeAccountId: accountId }));
    expect(mocks.getRegistration).not.toHaveBeenCalled();
    expect(mocks.applyRefund).not.toHaveBeenCalled();
    expect(mocks.recordRejection).not.toHaveBeenCalled();
  });

  it("routes a refund by a recorded sign-ups payment when metadata is absent", async () => {
    prepare(event("charge.refunded", { id: "ch_event" }));
    mocks.chargeRetrieve.mockResolvedValue({ id: "ch_canonical", currency: "usd", amount_refunded: 4_000, metadata: {}, payment_intent: "pi_signup" });
    mocks.signupPaymentLookup.mockResolvedValue({ data: { id: "payment" }, error: null });

    await POST(request());
    expect(mocks.getRegistration).toHaveBeenCalledWith({ clubId, paymentIntentId: "pi_signup" });
    expect(mocks.signupRefund).toHaveBeenCalled();
    expect(mocks.applyRefund).not.toHaveBeenCalled();
  });

  it("keeps a registration refund on the legacy path without a sign-ups lookup", async () => {
    prepare(event("charge.refunded", { id: "ch_event" }));
    mocks.getRegistration.mockResolvedValue(legacyRegistration);
    mocks.chargeRetrieve.mockResolvedValue({ id: "ch_canonical", payment_intent: "pi_canonical", currency: "usd", amount_refunded: 4_000 });

    const response = await POST(request());

    expect(response.status).toBe(200);
    expect(mocks.eventExists).toHaveBeenCalled();
    expect(mocks.chargeRetrieve).toHaveBeenCalledWith("ch_event", {}, { stripeAccount: accountId });
    expect(mocks.applyRefund).toHaveBeenCalledWith(expect.objectContaining({ registrationId, paymentIntentId: "pi_canonical", amountRefunded: 4_000 }));
    expect(mocks.createServiceRoleClient).not.toHaveBeenCalled();
    expect(mocks.signupRefund).not.toHaveBeenCalled();
  });

  it("leaves an unknown refund to the legacy rejection, as before", async () => {
    prepare(event("charge.refunded", { id: "ch_event" }));
    mocks.chargeRetrieve.mockResolvedValue({ id: "ch_canonical", payment_intent: "pi_unknown", currency: "usd", amount_refunded: 4_000, metadata: {} });

    expect(await (await POST(request())).json()).toEqual({ received: true, rejected: "REGISTRATION_REFUND_MISMATCH" });
    expect(mocks.signupRefund).not.toHaveBeenCalled();
  });

  it("answers 500 when the refund cannot be classified", async () => {
    prepare(event("charge.refunded", { id: "ch_event" }));
    mocks.chargeRetrieve.mockRejectedValue(new Error("stripe unavailable"));
    const response = await POST(request());
    expect(response.status).toBe(500);
    expect(mocks.applyRefund).not.toHaveBeenCalled();
    expect(mocks.recordRejection).not.toHaveBeenCalled();
  });

  it("returns the legacy duplicate before classifying a refund already in stripe_events", async () => {
    prepare(event("charge.refunded", { id: "ch_event" }));
    mocks.eventExists.mockResolvedValue(true);
    expect(await (await POST(request())).json()).toEqual({ received: true, rejected: "DUPLICATE_EVENT" });
    expect(mocks.chargeRetrieve).not.toHaveBeenCalled();
  });
});

describe("account.updated", () => {
  it("keeps the legacy Connect account projection", async () => {
    prepare(event("account.updated", { id: accountId }));
    mocks.accountRetrieve.mockResolvedValue({ id: accountId, metadata: { onzio_club_id: clubId, onzio_deploy_environment: "staging" } });
    mocks.mapStatus.mockReturnValue({ stripeAccountId: accountId, chargesEnabled: true, detailsSubmitted: true, payoutsEnabled: true });

    const response = await POST(request());
    expect(response.status).toBe(200);
    expect(mocks.applyConnect).toHaveBeenCalledWith(expect.objectContaining({ clubId, stripeAccountId: accountId }));
    expect(mocks.signupCheckout).not.toHaveBeenCalled();
    expect(mocks.signupRefund).not.toHaveBeenCalled();
  });
});

describe("required events", () => {
  it("subscribes the route to the sign-ups payment_intent events alongside the legacy three", async () => {
    const { readFileSync } = await import("node:fs");
    const source = readFileSync("app/api/stripe/connect-webhook/route.ts", "utf8");
    const start = source.indexOf("const REQUIRED_EVENTS");
    const events = source.slice(start, source.indexOf("]);", start));
    for (const name of ["checkout.session.completed", "charge.refunded", "account.updated", "payment_intent.succeeded", "payment_intent.canceled"]) {
      expect(events).toContain(`"${name}"`);
    }
  });
});
