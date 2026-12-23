import { randomUUID } from "node:crypto";
import Stripe from "stripe";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CLUB_IDS } from "../fixtures/entities";
import { assertSafeTestEnvironment } from "../helpers/environment";
import { createLocalClients, requirePlannedDatabase, type LocalClients } from "../helpers/supabase";

// SIGNUPS P10-1: account.updated from the real webhook route to onzio.club_stripe_connect, through a
// signed payload, lib/stripe-connect-accounts.ts and onzio.apply_connect_account_event. Only Stripe's
// own API is stubbed.

const mocks = vi.hoisted(() => ({ retrieve: vi.fn() }));
vi.mock("@/lib/stripe-client", () => ({ getStripeClient: () => ({ accounts: { retrieve: mocks.retrieve } }) }));

import { POST } from "@/app/api/stripe/connect-webhook/route";

const CLUB = CLUB_IDS.alpha;
const SECRET = "whsec_p10_connect_webhook_test";
const signer = new Stripe("sk_test_contract_only");

let clients: LocalClients;
let accountId: string;
let previous: Record<string, unknown> | null;
let eventIds: string[];

function stripeAccount(overrides: Record<string, unknown> = {}) {
  return {
    id: accountId,
    object: "account",
    type: "standard",
    livemode: false,
    charges_enabled: true,
    details_submitted: true,
    payouts_enabled: false,
    metadata: { onzio_club_id: CLUB, onzio_deploy_environment: "staging" },
    ...overrides,
  };
}

async function deliver(input: { eventId?: string; account?: string } = {}) {
  const eventId = input.eventId ?? `evt_${randomUUID().replaceAll("-", "")}`;
  eventIds.push(eventId);
  const payload = JSON.stringify({
    id: eventId,
    object: "event",
    type: "account.updated",
    account: input.account ?? accountId,
    created: Math.floor(Date.now() / 1000),
    livemode: false,
    data: { object: { id: accountId, object: "account" } },
  });
  const response = await POST(new Request("https://alpha.example/api/stripe/connect-webhook", {
    method: "POST",
    headers: { "stripe-signature": signer.webhooks.generateTestHeaderString({ payload, secret: SECRET }) },
    body: payload,
  }));
  return { eventId, status: response.status, body: await response.json() };
}

async function storedAccount() {
  const { data, error } = await clients.service
    .from("club_stripe_connect")
    .select("stripe_account_id,charges_enabled,details_submitted,payouts_enabled")
    .eq("club_id", CLUB)
    .single();
  expect(error).toBeNull();
  return data;
}

async function ledger(eventId: string) {
  const { data } = await clients.service
    .from("stripe_events")
    .select("club_id,event_type,outcome,rejection_code")
    .eq("id", eventId);
  return data;
}

beforeEach(async () => {
  assertSafeTestEnvironment();
  vi.stubEnv("ONZIO_ENVIRONMENT", "staging");
  vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_contract_only");
  vi.stubEnv("STRIPE_CONNECT_WEBHOOK_SECRET", SECRET);
  clients = createLocalClients();
  await requirePlannedDatabase(clients.service);
  eventIds = [];
  accountId = `acct_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
  previous = (await clients.service.from("club_stripe_connect").select("*").eq("club_id", CLUB).maybeSingle()).data;
  const saved = await clients.service.from("club_stripe_connect").upsert({
    club_id: CLUB,
    stripe_account_id: accountId,
    environment: "test",
    charges_enabled: false,
    details_submitted: false,
    payouts_enabled: false,
  }, { onConflict: "club_id" });
  expect(saved.error?.message).toBeUndefined();
  mocks.retrieve.mockReset().mockImplementation(async () => stripeAccount());
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await clients.service.from("stripe_events").delete().in("id", eventIds);
  await clients.service.from("club_stripe_connect").delete().eq("club_id", CLUB);
  if (previous) await clients.service.from("club_stripe_connect").insert(previous as never);
});

describe("account.updated, from the webhook to the database", () => {
  it("stores the account's current status and records the event", async () => {
    const delivery = await deliver();

    expect(delivery).toMatchObject({ status: 200, body: { received: true, result: { action: "applied", clubId: CLUB } } });
    expect(await storedAccount()).toEqual({
      stripe_account_id: accountId, charges_enabled: true, details_submitted: true, payouts_enabled: false,
    });
    expect(await ledger(delivery.eventId)).toEqual([
      { club_id: CLUB, event_type: "account.updated", outcome: "applied", rejection_code: null },
    ]);
  });

  it("does not apply the same event twice", async () => {
    const first = await deliver();
    mocks.retrieve.mockImplementation(async () => stripeAccount({ charges_enabled: false }));
    const second = await deliver({ eventId: first.eventId });

    expect(second).toMatchObject({ status: 200, body: { received: true, rejected: "DUPLICATE_EVENT" } });
    expect(await storedAccount()).toMatchObject({ charges_enabled: true });
    expect(await ledger(first.eventId)).toHaveLength(1);
  });

  it("rejects and records an account that says it belongs to another club", async () => {
    mocks.retrieve.mockImplementation(async () => stripeAccount({
      metadata: { onzio_club_id: CLUB_IDS.bravo, onzio_deploy_environment: "staging" },
    }));
    const delivery = await deliver();

    expect(delivery).toMatchObject({ status: 200, body: { received: true, rejected: "CONNECT_ACCOUNT_MISMATCH" } });
    expect(await storedAccount()).toMatchObject({ charges_enabled: false, details_submitted: false });
    expect(await ledger(delivery.eventId)).toEqual([
      { club_id: CLUB, event_type: "account.updated", outcome: "rejected", rejection_code: "CONNECT_ACCOUNT_MISMATCH" },
    ]);
  });

  it("refuses an account no club has connected, without recording it", async () => {
    const delivery = await deliver({ account: "acct_nobodyshere" });

    expect(delivery).toMatchObject({ status: 400, body: { error: "UNKNOWN_CONNECTED_ACCOUNT" } });
    expect(await ledger(delivery.eventId)).toEqual([]);
  });
});
