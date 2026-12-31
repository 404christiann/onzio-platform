import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CLUB_IDS } from "../fixtures/entities";
import { expectPostgrestError } from "../helpers/database-security";
import { createFreshLocalClient } from "../helpers/mfa";
import { createLocalClients, requirePlannedDatabase, type LocalClients } from "../helpers/supabase";

// Who can read and write a club's Stripe account record, and how account.updated events land on it when
// Stripe delivers one twice at once. The event function's other rules are in
// signups-programs-tryouts-link.test.ts.

let clients: LocalClients;
const cleanups: Array<() => Promise<void>> = [];

/** Replaces the club's record with a fresh one, and puts back whatever was there afterwards. */
async function connectAccount(clubId: string, environment: "test" | "production" = "test"): Promise<string> {
  const table = () => clients.service.from("club_stripe_connect");
  const existing = await table().select("*").eq("club_id", clubId).maybeSingle();
  expect(existing.error?.message).toBeUndefined();
  cleanups.push(async () => {
    expect((await table().delete().eq("club_id", clubId)).error?.message).toBeUndefined();
    if (existing.data) expect((await table().insert(existing.data)).error?.message).toBeUndefined();
  });
  const accountId = `acct_${randomUUID().replaceAll("-", "")}`;
  const insert = await table().upsert({
    club_id: clubId,
    stripe_account_id: accountId,
    environment,
    charges_enabled: true,
    details_submitted: true,
    payouts_enabled: true,
  });
  expect(insert.error?.message).toBeUndefined();
  return accountId;
}

async function alphaMember(role: "owner" | "admin") {
  const email = `connect-${role}-${randomUUID()}@local.test`;
  const created = await clients.service.auth.admin.createUser({ email, password: "local-contract-only", email_confirm: true });
  expect(created.error?.message).toBeUndefined();
  const userId = created.data.user!.id;
  cleanups.push(async () => {
    await clients.service.from("club_members").delete().eq("user_id", userId);
    await clients.service.auth.admin.deleteUser(userId);
  });
  const membership = await clients.service
    .from("club_members")
    .insert({ user_id: userId, club_id: CLUB_IDS.alpha, role, status: "active" });
  expect(membership.error?.message).toBeUndefined();
  const session = await createFreshLocalClient({ email, userId });
  cleanups.push(session.cleanup);
  return session.client;
}

function accountUpdated(accountId: string, environment: "test" | "production" = "test") {
  return {
    p_event_id: `evt_${randomUUID().replaceAll("-", "")}`,
    p_event_type: "account.updated",
    p_stripe_created_at: new Date().toISOString(),
    p_environment: environment,
    p_club_id: CLUB_IDS.alpha,
    p_stripe_account_id: accountId,
    p_charges_enabled: false,
    p_details_submitted: true,
    p_payouts_enabled: false,
    p_payload_digest: "d".repeat(64),
  };
}

async function alphaFlags() {
  const { data, error } = await clients.service
    .from("club_stripe_connect")
    .select("charges_enabled,details_submitted,payouts_enabled")
    .eq("club_id", CLUB_IDS.alpha)
    .single();
  expect(error?.message).toBeUndefined();
  return data;
}

beforeEach(async () => {
  clients = createLocalClients();
  await requirePlannedDatabase(clients.service);
});

afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
});

describe("club_stripe_connect access", () => {
  it("is hidden from visitors, who cannot write it either", async () => {
    await connectAccount(CLUB_IDS.alpha);
    const read = await clients.anon.from("club_stripe_connect").select("club_id");
    expectPostgrestError(read.error, "42501", "anonymous Connect read");
    const write = await clients.anon.from("club_stripe_connect").insert({
      club_id: CLUB_IDS.bravo,
      stripe_account_id: "acct_forged",
      environment: "test",
    });
    expectPostgrestError(write.error, "42501", "anonymous Connect write");
  });

  it.each(["owner", "admin"] as const)("shows a club %s only their own club's record, read-only", async (role) => {
    await connectAccount(CLUB_IDS.alpha);
    await connectAccount(CLUB_IDS.bravo);
    const member = await alphaMember(role);

    const rows = await member
      .from("club_stripe_connect")
      .select("club_id")
      .in("club_id", [CLUB_IDS.alpha, CLUB_IDS.bravo]);
    expect(rows.error?.message).toBeUndefined();
    expect(rows.data).toEqual([{ club_id: CLUB_IDS.alpha }]);

    const write = await member
      .from("club_stripe_connect")
      .update({ stripe_account_id: "acct_forged" })
      .eq("club_id", CLUB_IDS.alpha);
    expectPostgrestError(write.error, "42501", `${role} Connect write`);
  });
});

describe("apply_connect_account_event deliveries", () => {
  it("applies one of two simultaneous deliveries of the same event", async () => {
    const event = accountUpdated(await connectAccount(CLUB_IDS.alpha));
    const results = await Promise.all([
      clients.service.rpc("apply_connect_account_event", event),
      clients.service.rpc("apply_connect_account_event", event),
    ]);
    expect(results.map((result) => result.data?.action).sort()).toEqual(["applied", "rejected"]);
    expect(results.map((result) => result.data?.code)).toContain("DUPLICATE_EVENT");
    expect(await alphaFlags()).toEqual({ charges_enabled: false, details_submitted: true, payouts_enabled: false });
  });

  it("applies a production event to a production account", async () => {
    const event = accountUpdated(await connectAccount(CLUB_IDS.alpha, "production"), "production");
    const result = await clients.service.rpc("apply_connect_account_event", event);
    expect(result.error?.message).toBeUndefined();
    expect(result.data).toMatchObject({ action: "applied", clubId: CLUB_IDS.alpha });
    expect(await alphaFlags()).toMatchObject({ charges_enabled: false });
  });
});
