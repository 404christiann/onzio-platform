import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  verifyWebhookEvent: vi.fn(),
  getStripeClient: vi.fn(),
  accountRetrieve: vi.fn(),
  eventExists: vi.fn(),
  getConnect: vi.fn(),
  applyConnect: vi.fn(),
  recordRejection: vi.fn(),
  mapStatus: vi.fn(),
  config: {
    environment: "staging" as "staging" | "production",
    ledgerEnvironment: "test" as "test" | "production",
    webhookSecret: "whsec_connect_test",
  },
}));

vi.mock("@/lib/stripe-config", () => ({
  getStripeRegistrationRuntimeConfig: () => mocks.config,
}));
vi.mock("@/lib/stripe-client", () => ({
  getStripeClient: mocks.getStripeClient,
}));
vi.mock("@/lib/stripe-event-routing", () => ({
  verifyWebhookEvent: mocks.verifyWebhookEvent,
}));
vi.mock("@/lib/stripe-connect", () => ({
  mapConnectAccountStatus: mocks.mapStatus,
}));
vi.mock("@/lib/stripe-connect-accounts", () => ({
  stripeEventExists: mocks.eventExists,
  getClubConnectRecordByAccount: mocks.getConnect,
  applyConnectAccountEvent: mocks.applyConnect,
  recordStripeEventRejection: mocks.recordRejection,
}));

import { POST } from "@/app/api/stripe/connect-webhook/route";

const clubId = "11111111-1111-4111-8111-111111111111";
const accountId = "acct_1ConnectTest";

function event(type: string, object: Record<string, unknown> = {}) {
  return {
    id: `evt_${type.replaceAll(".", "_")}`,
    type,
    account: accountId,
    created: 1_800_000_000,
    livemode: false,
    data: { object },
  };
}

function request() {
  return new Request("https://alpha.example/api/stripe/connect-webhook", {
    method: "POST",
    headers: { "stripe-signature": "test-signature" },
    body: "{\"test\":true}",
  });
}

function prepare(eventValue = event("account.updated", { id: accountId })) {
  mocks.verifyWebhookEvent.mockReturnValue(eventValue);
  mocks.getStripeClient.mockReturnValue({
    accounts: { retrieve: mocks.accountRetrieve },
  });
  mocks.eventExists.mockResolvedValue(false);
  mocks.getConnect.mockResolvedValue({
    club_id: clubId,
    stripe_account_id: accountId,
    environment: "test",
  });
  mocks.accountRetrieve.mockResolvedValue({
    id: accountId,
    type: "standard",
    metadata: { onzio_club_id: clubId, onzio_deploy_environment: "staging" },
  });
  mocks.applyConnect.mockResolvedValue({ action: "updated" });
  mocks.recordRejection.mockResolvedValue(undefined);
  mocks.mapStatus.mockReturnValue({
    stripeAccountId: accountId,
    environment: "test",
    chargesEnabled: true,
    detailsSubmitted: true,
    payoutsEnabled: true,
  });
}

afterEach(() => {
  vi.clearAllMocks();
  mocks.config.environment = "staging";
  mocks.config.ledgerEnvironment = "test";
});

describe("Stripe Connect webhook: signature, mode and account.updated", () => {
  it("rejects an invalid signature before reading Stripe or the ledger", async () => {
    mocks.verifyWebhookEvent.mockImplementation(() => { throw new Error("bad signature"); });

    const response = await POST(request());

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "INVALID_SIGNATURE" });
    expect(mocks.verifyWebhookEvent).toHaveBeenCalledWith({
      payload: '{"test":true}',
      signature: "test-signature",
      secret: "whsec_connect_test",
    });
    expect(mocks.getStripeClient).not.toHaveBeenCalled();
    expect(mocks.eventExists).not.toHaveBeenCalled();
    expect(mocks.accountRetrieve).not.toHaveBeenCalled();
  });

  it("rejects a live event in staging before connected-account access", async () => {
    prepare({ ...event("checkout.session.completed"), livemode: true });

    const response = await POST(request());

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "STRIPE_EVENT_MODE_MISMATCH" });
    expect(mocks.eventExists).not.toHaveBeenCalled();
    expect(mocks.getConnect).not.toHaveBeenCalled();
  });

  it("rejects a test-mode event in production before connected-account access", async () => {
    mocks.config.environment = "production";
    mocks.config.ledgerEnvironment = "production";
    prepare(event("checkout.session.completed"));

    const response = await POST(request());

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "STRIPE_EVENT_MODE_MISMATCH" });
    expect(mocks.eventExists).not.toHaveBeenCalled();
    expect(mocks.getConnect).not.toHaveBeenCalled();
  });

  it("applies a live-mode account.updated event in production", async () => {
    mocks.config.environment = "production";
    mocks.config.ledgerEnvironment = "production";
    const webhookEvent = {
      ...event("account.updated", { id: accountId }),
      livemode: true,
    };
    prepare(webhookEvent);
    mocks.getConnect.mockResolvedValue({
      club_id: clubId,
      stripe_account_id: accountId,
      environment: "production",
    });
    mocks.accountRetrieve.mockResolvedValue({
      id: accountId,
      type: "standard",
      metadata: { onzio_club_id: clubId, onzio_deploy_environment: "production" },
    });
    mocks.mapStatus.mockReturnValue({
      stripeAccountId: accountId,
      environment: "production",
      chargesEnabled: true,
      detailsSubmitted: true,
      payoutsEnabled: true,
    });

    const response = await POST(request());

    expect(response.status).toBe(200);
    expect(mocks.accountRetrieve).toHaveBeenCalledWith(accountId);
    expect(mocks.applyConnect).toHaveBeenCalledWith(expect.objectContaining({
      eventId: webhookEvent.id,
      clubId,
      stripeAccountId: accountId,
      chargesEnabled: true,
      detailsSubmitted: true,
      payoutsEnabled: true,
    }));
  });

  it("accepts duplicate events without reapplying", async () => {
    prepare();
    mocks.eventExists.mockResolvedValue(true);

    const response = await POST(request());

    expect(await response.json()).toEqual({ received: true, rejected: "DUPLICATE_EVENT" });
    expect(mocks.accountRetrieve).not.toHaveBeenCalled();
    expect(mocks.applyConnect).not.toHaveBeenCalled();
  });

  it("returns 5xx when the pre-projection event-ledger read is unavailable", async () => {
    prepare();
    mocks.eventExists.mockRejectedValueOnce(new Error("database unavailable"));

    const response = await POST(request());

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "CONNECT_EVENT_PROCESSING_FAILED" });
    expect(mocks.getConnect).not.toHaveBeenCalled();
    expect(mocks.recordRejection).not.toHaveBeenCalled();
  });

  it("returns 5xx when the connected-account lookup is unavailable", async () => {
    prepare();
    mocks.getConnect.mockRejectedValueOnce(new Error("database unavailable"));

    const response = await POST(request());

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "CONNECT_EVENT_PROCESSING_FAILED" });
    expect(mocks.accountRetrieve).not.toHaveBeenCalled();
    expect(mocks.recordRejection).not.toHaveBeenCalled();
  });

  it("projects canonical account status for the connected account", async () => {
    const webhookEvent = event("account.updated", { id: accountId });
    prepare(webhookEvent);
    mocks.accountRetrieve.mockResolvedValue({
      id: accountId,
      type: "standard",
      metadata: { onzio_club_id: clubId, onzio_deploy_environment: "staging" },
    });

    const response = await POST(request());

    expect(mocks.accountRetrieve).toHaveBeenCalledWith(accountId);
    expect(mocks.applyConnect).toHaveBeenCalledWith(expect.objectContaining({
      eventId: webhookEvent.id,
      clubId,
      stripeAccountId: accountId,
      chargesEnabled: true,
      detailsSubmitted: true,
      payoutsEnabled: true,
    }));
    expect(response.status).toBe(200);
  });

  it("durably rejects an account whose metadata names another club", async () => {
    const webhookEvent = event("account.updated", { id: accountId });
    prepare(webhookEvent);
    mocks.accountRetrieve.mockResolvedValue({
      id: accountId,
      type: "standard",
      metadata: {
        onzio_club_id: "99999999-9999-4999-8999-999999999999",
        onzio_deploy_environment: "staging",
      },
    });

    const response = await POST(request());

    expect(await response.json()).toEqual({
      received: true,
      rejected: "CONNECT_ACCOUNT_MISMATCH",
    });
    expect(mocks.applyConnect).not.toHaveBeenCalled();
    expect(mocks.recordRejection).toHaveBeenCalledWith(expect.objectContaining({
      eventId: webhookEvent.id,
      eventType: "account.updated",
      clubId,
      rejectionCode: "CONNECT_ACCOUNT_MISMATCH",
      payloadDigest: expect.stringMatching(/^[0-9a-f]{64}$/),
    }));
  });

  it("returns 5xx when the rejection cannot be recorded", async () => {
    prepare();
    mocks.accountRetrieve.mockResolvedValue({ id: accountId, metadata: {} });
    mocks.recordRejection.mockRejectedValueOnce(new Error("database unavailable"));

    const response = await POST(request());

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "CONNECT_REJECTION_LEDGER_FAILED" });
  });

  it("returns 5xx without recording a business rejection when the projection RPC fails", async () => {
    prepare();
    mocks.applyConnect.mockRejectedValueOnce(new Error("database unavailable"));

    const response = await POST(request());

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "CONNECT_EVENT_PROCESSING_FAILED" });
    expect(mocks.recordRejection).not.toHaveBeenCalled();
  });
});
