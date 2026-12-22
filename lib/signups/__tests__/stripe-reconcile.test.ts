import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import type {
  AttemptRecord,
  SignupPaymentStore,
  SignupStripeClient,
} from "@/lib/signups/stripe-payment-service";
import {
  isReconcileEligible,
  RECONCILE_BATCH_LIMIT,
  reconcileSignupPaymentAttempts,
} from "@/lib/signups/stripe-reconcile";

const CLUB = "11111111-1111-4111-8111-111111111111";
const CLUB_B = "88888888-8888-4888-8888-888888888888";
const PAYMENT = "33333333-3333-4333-8333-333333333333";
const ACCOUNT = "acct_1SignupTest";
const NOW_MS = Date.UTC(2026, 11, 20, 12, 0, 0);
const MINUTE = 60_000;
const iso = (offset: number) => new Date(NOW_MS + offset).toISOString();
const AMOUNT = 12_500;

function attempt(overrides: Partial<AttemptRecord> = {}): AttemptRecord {
  return {
    id: "44444444-4444-4444-8444-444444444444",
    club_id: CLUB,
    payment_id: PAYMENT,
    environment: "test",
    provider_checkout_id: "cs_1",
    provider_payment_intent_id: null,
    capture_mode: "manual",
    outcome: "open",
    expires_at: iso(-1 * MINUTE),
    capture_before: null,
    created_at: iso(-40 * MINUTE),
    ...overrides,
  };
}

function metadata(overrides: Record<string, string> = {}) {
  return {
    onzio_flow: "signup_v2",
    onzio_club_id: CLUB,
    onzio_payment_id: PAYMENT,
    onzio_ledger_environment: "test",
    ...overrides,
  };
}

function intent(overrides: Record<string, unknown> = {}) {
  return {
    id: "pi_1",
    status: "requires_capture",
    amount: AMOUNT,
    amount_capturable: AMOUNT,
    currency: "usd",
    cancellation_reason: null,
    metadata: metadata(),
    latest_charge: { id: "ch_1", payment_method_details: { card: { capture_before: NOW_MS / 1000 + 5 * 24 * 3600 } } },
    ...overrides,
  };
}

function session(overrides: Record<string, unknown> = {}) {
  return {
    id: "cs_1",
    status: "complete",
    payment_status: "unpaid",
    amount_total: AMOUNT,
    metadata: metadata(),
    payment_intent: intent(),
    ...overrides,
  };
}

type FakeStore = Record<keyof SignupPaymentStore, Mock>;
let store: FakeStore;
let stripe: {
  checkout: { sessions: { create: Mock; retrieve: Mock; list: Mock; expire: Mock } };
  paymentIntents: { retrieve: Mock; capture: Mock; cancel: Mock };
  refunds: { create: Mock };
  charges: { retrieve: Mock };
};
let logs: string[];

function run(attempts: AttemptRecord[], limit?: number) {
  store.listReconcileCandidates.mockResolvedValue(attempts);
  return reconcileSignupPaymentAttempts({
    store: store as unknown as SignupPaymentStore,
    stripe: stripe as unknown as SignupStripeClient,
    config: () => ({ ledgerEnvironment: "test" }),
    now: () => NOW_MS,
    limit,
  });
}

const empty = { scanned: 0, eligible: 0, confirmed: 0, captured: 0, cancelled: 0, expired: 0, refunded: 0, skipped: 0, failed: 0 };

beforeEach(() => {
  store = {
    recordProviderEvent: vi.fn(),
    finishProviderEvent: vi.fn(),
    createAttempt: vi.fn(),
    recordAuthorized: vi.fn().mockResolvedValue({
      action: "capture_intent", attempt_id: attempt().id, payment_id: PAYMENT, signup_id: "s", already_applied: false,
    }),
    markCapturing: vi.fn().mockResolvedValue(undefined),
    confirmCaptured: vi.fn().mockResolvedValue({
      action: "confirmed", attempt_id: attempt().id, payment_id: PAYMENT, signup_id: "s", already_applied: false,
    }),
    releaseAttempt: vi.fn().mockResolvedValue({ action: "released", attempt_id: attempt().id, outcome: "expired" }),
    applyRefund: vi.fn(),
    findConnectByClub: vi.fn().mockImplementation(async (clubId: string) => ({
      club_id: clubId, stripe_account_id: clubId === CLUB ? ACCOUNT : "acct_1B", environment: "test", charges_enabled: true,
    })),
    findAttemptByIntent: vi.fn().mockResolvedValue(null),
    findAttemptByCheckout: vi.fn().mockResolvedValue(null),
    findLatestAttempt: vi.fn(),
    findPaymentForSignup: vi.fn(),
    findPayment: vi.fn(),
    findPaymentByProviderId: vi.fn(),
    listReconcileCandidates: vi.fn().mockResolvedValue([]),
  };
  stripe = {
    checkout: {
      sessions: {
        create: vi.fn(),
        retrieve: vi.fn().mockResolvedValue(session()),
        list: vi.fn(),
        expire: vi.fn().mockResolvedValue({ id: "cs_1", status: "expired" }),
      },
    },
    paymentIntents: {
      retrieve: vi.fn().mockResolvedValue(intent()),
      capture: vi.fn().mockResolvedValue(intent({ status: "succeeded" })),
      cancel: vi.fn().mockResolvedValue(intent({ status: "canceled" })),
    },
    refunds: { create: vi.fn().mockResolvedValue({ id: "re_1" }) },
    charges: { retrieve: vi.fn() },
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

describe("reconcile query", () => {
  it("asks for bounded stuck stripe attempts in this environment, oldest first", async () => {
    expect(await run([])).toEqual(empty);
    expect(store.listReconcileCandidates).toHaveBeenCalledWith({
      environment: "test",
      limit: RECONCILE_BATCH_LIMIT,
      now: iso(0),
      openBefore: iso(-15 * MINUTE),
      authorizedBefore: iso(-5 * MINUTE),
      captureBeforeBy: iso(24 * 60 * MINUTE),
      capturingBefore: iso(-2 * MINUTE),
    });
    expect(RECONCILE_BATCH_LIMIT).toBe(100);
    expect(stripe.checkout.sessions.retrieve).not.toHaveBeenCalled();
  });

  it("honours a configured batch limit", async () => {
    await run([], 5);
    expect(store.listReconcileCandidates).toHaveBeenCalledWith(expect.objectContaining({ limit: 5 }));
  });

  it("builds a PostgREST filter that matches each outcome's threshold", async () => {
    const chain: Record<string, Mock> = {};
    const query = new Proxy(chain, {
      get(target, key: string) {
        if (key === "then") return (resolve: (value: unknown) => void) => resolve({ data: [], error: null });
        target[key] ??= vi.fn(() => query);
        return target[key];
      },
    });
    const client = { schema: () => ({ rpc: vi.fn(), from: vi.fn(() => query) }) };
    const { createSignupPaymentStore } = await import("@/lib/signups/stripe-payment-service");
    await createSignupPaymentStore(client).listReconcileCandidates({
      environment: "test", limit: 7, now: "N", openBefore: "O", authorizedBefore: "A", captureBeforeBy: "C", capturingBefore: "P",
    });
    expect(chain.eq.mock.calls).toEqual([["provider", "stripe"], ["environment", "test"]]);
    expect(chain.in).toHaveBeenCalledWith("outcome", ["open", "authorized", "capturing"]);
    expect(chain.or).toHaveBeenCalledWith(
      "and(outcome.eq.open,or(expires_at.lte.N,created_at.lte.O))," +
        "and(outcome.eq.authorized,or(created_at.lte.A,capture_before.lte.C))," +
        "and(outcome.eq.capturing,created_at.lte.P)",
    );
    expect(chain.order).toHaveBeenCalledWith("created_at", { ascending: true });
    expect(chain.limit).toHaveBeenCalledWith(7);
  });
});

describe("eligibility thresholds", () => {
  it.each([
    ["open past expiry", attempt({ expires_at: iso(-1), created_at: iso(-1 * MINUTE) }), true],
    ["open older than 15 minutes", attempt({ expires_at: iso(15 * MINUTE), created_at: iso(-16 * MINUTE) }), true],
    ["fresh open", attempt({ expires_at: iso(25 * MINUTE), created_at: iso(-5 * MINUTE) }), false],
    ["authorized older than 5 minutes", attempt({ outcome: "authorized", created_at: iso(-6 * MINUTE) }), true],
    ["authorized near its capture deadline", attempt({ outcome: "authorized", created_at: iso(-1 * MINUTE), capture_before: iso(23 * 60 * MINUTE) }), true],
    ["fresh authorized", attempt({ outcome: "authorized", created_at: iso(-1 * MINUTE), capture_before: iso(6 * 24 * 60 * MINUTE) }), false],
    ["capturing older than 2 minutes", attempt({ outcome: "capturing", created_at: iso(-3 * MINUTE) }), true],
    ["fresh capturing", attempt({ outcome: "capturing", created_at: iso(-1 * MINUTE) }), false],
    ["captured", attempt({ outcome: "captured" }), false],
  ])("%s", (_label, value, expected) => {
    expect(isReconcileEligible(value, NOW_MS)).toBe(expected);
  });

  it("scans but skips rows the query returned that are not yet eligible", async () => {
    const summary = await run([attempt({ expires_at: iso(25 * MINUTE), created_at: iso(-5 * MINUTE) })]);
    expect(summary).toEqual({ ...empty, scanned: 1 });
    expect(stripe.checkout.sessions.retrieve).not.toHaveBeenCalled();
  });
});

describe("stuck open attempts (no intent recorded)", () => {
  it("holds and captures a manual checkout whose completion webhook was missed", async () => {
    const summary = await run([attempt()]);

    expect(summary).toEqual({ ...empty, scanned: 1, eligible: 1, captured: 1 });
    expect(stripe.checkout.sessions.retrieve).toHaveBeenCalledWith(
      "cs_1", { expand: ["payment_intent", "payment_intent.latest_charge"] }, { stripeAccount: ACCOUNT },
    );
    expect(store.recordAuthorized).toHaveBeenCalledWith(expect.objectContaining({
      clubId: CLUB, checkoutSessionId: "cs_1", paymentIntentId: "pi_1", eventId: null,
    }));
    expect(stripe.paymentIntents.capture).toHaveBeenCalledWith(
      "pi_1", {}, { stripeAccount: ACCOUNT, idempotencyKey: `signup-capture:${CLUB}:${attempt().id}` },
    );
    expect(store.confirmCaptured).toHaveBeenCalledWith({ clubId: CLUB, paymentIntentId: "pi_1", checkoutSessionId: "cs_1", eventId: null });
  });

  it("voids a missed manual checkout when the spot is gone", async () => {
    store.recordAuthorized.mockResolvedValue({ action: "cancel_intent", reason: "FORM_FULL", attempt_id: attempt().id });
    expect(await run([attempt()])).toMatchObject({ cancelled: 1, failed: 0 });
    expect(stripe.paymentIntents.cancel).toHaveBeenCalledWith(
      "pi_1", { cancellation_reason: "abandoned" }, expect.objectContaining({ idempotencyKey: `signup-cancel:${CLUB}:${attempt().id}` }),
    );
  });

  it("confirms a paid automatic checkout", async () => {
    stripe.checkout.sessions.retrieve.mockResolvedValue(session({ payment_status: "paid", payment_intent: intent({ status: "succeeded" }) }));
    expect(await run([attempt({ capture_mode: "automatic" })])).toMatchObject({ confirmed: 1 });
    expect(store.recordAuthorized).not.toHaveBeenCalled();
  });

  it("refunds a paid checkout the ledger calls a duplicate", async () => {
    stripe.checkout.sessions.retrieve.mockResolvedValue(session({ payment_status: "paid", payment_intent: intent({ status: "succeeded" }) }));
    store.confirmCaptured.mockResolvedValue({ action: "refund_duplicate", attempt_id: attempt().id, payment_id: PAYMENT });
    expect(await run([attempt()])).toMatchObject({ refunded: 1 });
    expect(stripe.refunds.create).toHaveBeenCalledWith(
      { payment_intent: "pi_1" }, expect.objectContaining({ idempotencyKey: `signup-auto-refund:${CLUB}:${attempt().id}` }),
    );
  });

  it("releases an expired session", async () => {
    stripe.checkout.sessions.retrieve.mockResolvedValue(session({ status: "expired", payment_intent: null }));
    expect(await run([attempt()])).toMatchObject({ expired: 1 });
    expect(store.releaseAttempt).toHaveBeenCalledWith({
      clubId: CLUB, outcome: "expired", checkoutSessionId: "cs_1", paymentIntentId: null, eventId: null, reason: "checkout_session_expired",
    });
  });

  it("expires an open session past its recorded expiry, then releases it", async () => {
    stripe.checkout.sessions.retrieve.mockResolvedValue(session({ status: "open", payment_intent: null }));
    expect(await run([attempt({ expires_at: iso(-1 * MINUTE) })])).toMatchObject({ expired: 1 });
    expect(stripe.checkout.sessions.expire).toHaveBeenCalledWith("cs_1", {}, { stripeAccount: ACCOUNT });
  });

  it("leaves a stale but unexpired open session for Stripe", async () => {
    stripe.checkout.sessions.retrieve.mockResolvedValue(session({ status: "open", payment_intent: null }));
    expect(await run([attempt({ expires_at: iso(10 * MINUTE), created_at: iso(-20 * MINUTE) })])).toMatchObject({ skipped: 1 });
    expect(stripe.checkout.sessions.expire).not.toHaveBeenCalled();
    expect(store.releaseAttempt).not.toHaveBeenCalled();
  });

  it("leaves a completed session whose payment is still processing", async () => {
    stripe.checkout.sessions.retrieve.mockResolvedValue(session({ payment_intent: intent({ status: "processing" }) }));
    expect(await run([attempt()])).toMatchObject({ skipped: 1, failed: 0 });
    expect(store.releaseAttempt).not.toHaveBeenCalled();
  });

  it("releases a completed session whose intent was canceled", async () => {
    stripe.checkout.sessions.retrieve.mockResolvedValue(session({ payment_intent: intent({ status: "canceled", cancellation_reason: "abandoned" }) }));
    store.releaseAttempt.mockResolvedValue({ action: "released", attempt_id: attempt().id, outcome: "cancelled" });
    expect(await run([attempt()])).toMatchObject({ cancelled: 1 });
  });
});

describe("stuck authorized and capturing attempts", () => {
  const authorized = () => attempt({ outcome: "authorized", provider_payment_intent_id: "pi_1", created_at: iso(-10 * MINUTE) });

  it("captures an authorization that holds the spot", async () => {
    store.recordAuthorized.mockResolvedValue({
      action: "capture_intent", attempt_id: attempt().id, payment_id: PAYMENT, signup_id: "s", already_applied: true,
    });
    expect(await run([authorized()])).toMatchObject({ captured: 1 });
    expect(stripe.paymentIntents.retrieve).toHaveBeenCalledWith("pi_1", { expand: ["latest_charge"] }, { stripeAccount: ACCOUNT });
    expect(store.markCapturing).toHaveBeenCalledWith(CLUB, attempt().id);
    expect(stripe.checkout.sessions.retrieve).not.toHaveBeenCalled();
  });

  it("confirms a capture that succeeded before a crash", async () => {
    stripe.paymentIntents.retrieve.mockResolvedValue(intent({ status: "succeeded" }));
    expect(await run([attempt({ outcome: "capturing", provider_payment_intent_id: "pi_1", created_at: iso(-5 * MINUTE) })]))
      .toMatchObject({ confirmed: 1 });
    expect(stripe.paymentIntents.capture).not.toHaveBeenCalled();
    expect(store.confirmCaptured).toHaveBeenCalledWith(expect.objectContaining({ paymentIntentId: "pi_1", checkoutSessionId: "cs_1" }));
  });

  it("voids and expires an authorization past its capture deadline", async () => {
    stripe.paymentIntents.retrieve.mockResolvedValue(intent({
      latest_charge: { id: "ch_1", payment_method_details: { card: { capture_before: NOW_MS / 1000 - 60 } } },
    }));
    expect(await run([authorized()])).toMatchObject({ expired: 1 });
    expect(stripe.paymentIntents.cancel).toHaveBeenCalled();
    expect(stripe.paymentIntents.capture).not.toHaveBeenCalled();
    expect(store.releaseAttempt).toHaveBeenCalledWith(expect.objectContaining({ outcome: "expired", reason: "capture_window_passed" }));
  });

  it.each([
    ["automatic", "expired"],
    ["abandoned", "cancelled"],
  ])("releases a %s cancellation as %s", async (reason, outcome) => {
    stripe.paymentIntents.retrieve.mockResolvedValue(intent({ status: "canceled", cancellation_reason: reason }));
    store.releaseAttempt.mockResolvedValue({ action: "released", attempt_id: attempt().id, outcome });
    expect(await run([authorized()])).toMatchObject({ [outcome]: 1 });
    expect(store.releaseAttempt).toHaveBeenCalledWith(expect.objectContaining({ outcome, paymentIntentId: "pi_1" }));
  });
});

describe("error isolation", () => {
  it("counts a failing attempt and carries on with the batch", async () => {
    stripe.checkout.sessions.retrieve
      .mockRejectedValueOnce(Object.assign(new Error("private detail"), { type: "StripeConnectionError" }))
      .mockResolvedValue(session({ payment_status: "paid", payment_intent: intent({ status: "succeeded" }) }));
    const first = attempt({ id: "a1111111-1111-4111-8111-111111111111" });
    const second = attempt({ id: "a2222222-2222-4222-8222-222222222222", provider_checkout_id: "cs_2" });

    expect(await run([first, second])).toMatchObject({ scanned: 2, eligible: 2, confirmed: 1, failed: 1 });
    const failure = logs.map((line) => JSON.parse(line)).find((line) => line.event === "signup_payment_reconcile.attempt_failed");
    expect(failure).toEqual({
      event: "signup_payment_reconcile.attempt_failed", clubId: CLUB, attemptId: first.id, code: "StripeConnectionError",
    });
    expect(logs.join("\n")).not.toContain("private detail");
  });

  it("fails an attempt whose club has no connected account in this environment", async () => {
    store.findConnectByClub.mockImplementation(async (clubId: string) =>
      clubId === CLUB_B ? null : { club_id: clubId, stripe_account_id: ACCOUNT, environment: "test", charges_enabled: true });
    stripe.checkout.sessions.retrieve.mockResolvedValue(session({ payment_status: "paid", payment_intent: intent({ status: "succeeded" }) }));

    const summary = await run([attempt({ club_id: CLUB_B }), attempt()]);
    expect(summary).toMatchObject({ failed: 1, confirmed: 1 });
    expect(logs.join("\n")).toContain("CONNECT_ACCOUNT_MISSING");
  });

  it("fails an attempt whose Stripe object belongs to someone else", async () => {
    stripe.checkout.sessions.retrieve.mockResolvedValue(session({ metadata: metadata({ onzio_payment_id: "other" }) }));
    expect(await run([attempt()])).toMatchObject({ failed: 1 });
    expect(store.recordAuthorized).not.toHaveBeenCalled();
    expect(logs.join("\n")).toContain("STRIPE_OBJECT_MISMATCH");
  });

  it("reads each club's connected account once per run", async () => {
    stripe.checkout.sessions.retrieve.mockResolvedValue(session({ payment_status: "paid", payment_intent: intent({ status: "succeeded" }) }));
    await run([attempt(), attempt({ id: "a3333333-3333-4333-8333-333333333333" })]);
    expect(store.findConnectByClub).toHaveBeenCalledTimes(1);
  });

  it("lets a failed candidate query fail the whole run", async () => {
    store.listReconcileCandidates.mockRejectedValue(new Error("db down"));
    await expect(reconcileSignupPaymentAttempts({
      store: store as unknown as SignupPaymentStore,
      stripe: stripe as unknown as SignupStripeClient,
      config: () => ({ ledgerEnvironment: "test" }),
      now: () => NOW_MS,
    })).rejects.toThrow("db down");
  });
});
