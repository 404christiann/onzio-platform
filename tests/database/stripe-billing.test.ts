import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { expectPostgrestError } from "../helpers/database-security";
import {
  createLocalClients,
  requirePlannedDatabase,
  type LocalClients,
} from "../helpers/supabase";

let clients: LocalClients;
const clubIds: string[] = [];

beforeEach(async () => {
  clients = createLocalClients();
  await requirePlannedDatabase(clients.service);
});

afterEach(async () => {
  for (const clubId of clubIds.splice(0)) {
    await clients.service.from("club_subscriptions").delete().eq("club_id", clubId);
    await clients.service.from("clubs").delete().eq("id", clubId);
  }
});

async function createClub(input: {
  lifecycle?: "onboarding" | "active";
  kind?: "customer" | "demo" | "test";
  priceId?: string | null;
} = {}) {
  const id = randomUUID();
  clubIds.push(id);
  const lifecycle = input.lifecycle ?? "onboarding";
  const { error } = await clients.service.from("clubs").insert({
    id,
    slug: `stripe-${id.slice(0, 8)}`,
    name: "Stripe Contract Club",
    lifecycle,
    public_access: "preview",
    tier: "starter",
    kind: input.kind ?? "customer",
    stripe_price_id:
      input.priceId === undefined ? "price_contract_customer" : input.priceId,
  });
  expect(error?.message).toBeUndefined();
  return id;
}

function projectionArgs(
  clubId: string,
  overrides: Record<string, unknown> = {},
) {
  return {
    p_event_id: `evt_${randomUUID()}`,
    p_event_type: "customer.subscription.updated",
    p_stripe_created_at: new Date().toISOString(),
    p_environment: "test",
    p_club_id: clubId,
    p_customer_id: `cus_${randomUUID()}`,
    p_subscription_id: `sub_${randomUUID()}`,
    p_price_id: "price_contract_customer",
    p_status: "active",
    p_cancel_at_period_end: false,
    p_paid_through: new Date(Date.now() + 30 * 86_400_000).toISOString(),
    p_grace_ends_at: null,
    p_public_access: "live",
    p_payload_digest: "b".repeat(64),
    ...overrides,
  };
}

describe("PLAT-102 Stripe billing database contract", () => {
  it("repairs an inflated grace deadline from canonical paid invoices without extending it on retries", async () => {
    const clubId = await createClub({ lifecycle: "active" });
    const initial = projectionArgs(clubId, {
      p_status: "past_due", p_stripe_created_at: "2026-10-12T00:18:38.000Z",
      p_paid_through: "2026-11-11T23:16:28.000Z", p_grace_ends_at: "2026-12-01T23:16:28.000Z",
    });
    expect((await clients.service.rpc("apply_stripe_projection", initial)).error).toBeNull();
    const correction = {
      ...initial, p_event_id: `evt_${randomUUID()}`, p_stripe_created_at: "2026-10-12T00:20:00.000Z",
      p_paid_through: "2026-10-11T23:16:28.000Z", p_grace_ends_at: "2026-10-31T23:16:28.000Z",
      p_public_access: "grace",
    };
    expect((await clients.service.rpc("apply_stripe_projection", correction)).error).toBeNull();
    expect((await clients.service.rpc("apply_stripe_projection", {
      ...correction, p_event_id: `evt_${randomUUID()}`, p_stripe_created_at: "2026-10-13T00:20:00.000Z",
    })).error).toBeNull();
    expect((await clients.service.from("club_subscriptions")
      .select("status,paid_through,grace_ends_at").eq("club_id", clubId).single()).data).toEqual({
      status: "past_due", paid_through: "2026-10-11T23:16:28+00:00", grace_ends_at: "2026-10-31T23:16:28+00:00",
    });
    expect((await clients.service.from("clubs").select("public_access").eq("id", clubId).single()).data)
      .toEqual({ public_access: "grace" });
  });

  it("atomically applies arbitrary Stripe facts without changing dormant tier metadata", async () => {
    const clubId = await createClub();
    const args = projectionArgs(clubId, {
      p_price_id: "price_negotiated_reported_by_stripe",
    });
    const { data, error } = await clients.service.rpc("apply_stripe_projection", args);
    expect(error?.message).toBeUndefined();
    expect(data).toMatchObject({ action: "applied", eventId: args.p_event_id });

    const { data: club } = await clients.service
      .from("clubs")
      .select("lifecycle,public_access,tier,stripe_price_id,kind")
      .eq("id", clubId)
      .single();
    const { data: subscription } = await clients.service
      .from("club_subscriptions")
      .select("price_id,tier,status,last_applied_stripe_event_id")
      .eq("club_id", clubId)
      .single();

    expect(club).toEqual({
      lifecycle: "active",
      public_access: "live",
      tier: "starter",
      stripe_price_id: "price_contract_customer",
      kind: "customer",
    });
    expect(subscription).toEqual({
      price_id: "price_negotiated_reported_by_stripe",
      tier: null,
      status: "active",
      last_applied_stripe_event_id: args.p_event_id,
    });
  });

  it("rejects billing projection for demo and test clubs", async () => {
    for (const kind of ["demo", "test"] as const) {
      const clubId = await createClub({ kind, priceId: null });
      const args = projectionArgs(clubId);
      const result = await clients.service.rpc("apply_stripe_projection", args);
      expect(result.error?.message).toBeUndefined();
      expect(result.data).toEqual({ action: "rejected", code: "BILLING_NOT_REQUIRED" });
    }
  });

  it("rejects duplicate and stale events without changing the projection", async () => {
    const clubId = await createClub();
    const initial = projectionArgs(clubId, {
      p_stripe_created_at: "2026-07-26T12:00:00.000Z",
    });
    expect((await clients.service.rpc("apply_stripe_projection", initial)).error).toBeNull();

    const duplicate = await clients.service.rpc("apply_stripe_projection", initial);
    expect(duplicate.data).toEqual({ action: "rejected", code: "DUPLICATE_EVENT" });

    const stale = projectionArgs(clubId, {
      p_stripe_created_at: "2026-07-26T11:59:59.000Z",
      p_customer_id: initial.p_customer_id,
      p_subscription_id: initial.p_subscription_id,
      p_price_id: "price_later_contract",
    });
    const staleResult = await clients.service.rpc("apply_stripe_projection", stale);
    expect(staleResult.data).toEqual({ action: "rejected", code: "STALE_EVENT" });
    const { data: subscription } = await clients.service
      .from("club_subscriptions")
      .select("price_id,last_applied_stripe_event_id")
      .eq("club_id", clubId)
      .single();
    expect(subscription).toEqual({
      price_id: "price_contract_customer",
      last_applied_stripe_event_id: initial.p_event_id,
    });
  });

  it("emits idempotent day-7/day-17 warnings and converges the cache past grace whatever p_suspension_enabled says", async () => {
    // The decider closes the club past grace (basis 'clock'); the cron mirrors
    // that into the stored public_access every run. The cache follows the
    // decider at the database's real now(), never p_now (p_now only drives the
    // day-7/day-17 warnings), so the deadlines are relative to the real clock.
    // p_suspension_enabled is ignored by the SQL, so false here still converges.
    const clubId = await createClub({ lifecycle: "active" });
    const paidThroughMs = Date.now() - 18 * 86_400_000;
    const args = projectionArgs(clubId, {
      p_status: "past_due",
      p_paid_through: new Date(paidThroughMs).toISOString(),
      // Still in grace at the real now(): the decider keeps the club open.
      p_grace_ends_at: new Date(Date.now() + 2 * 86_400_000).toISOString(),
      p_public_access: "grace",
    });
    expect((await clients.service.rpc("apply_stripe_projection", args)).error).toBeNull();

    // paid_through + 18 days: past both the day-7 and the day-17 thresholds.
    const warningNow = new Date(paidThroughMs + 18 * 86_400_000).toISOString();
    const first = await clients.service.rpc("run_billing_lifecycle", {
      p_now: warningNow,
      p_suspension_enabled: false,
      p_reconciliation_enabled: true,
    });
    expect(first.data).toMatchObject({ warnings: 2, suspensions: 0, divergences: 0 });
    const repeat = await clients.service.rpc("run_billing_lifecycle", {
      p_now: warningNow,
      p_suspension_enabled: false,
      p_reconciliation_enabled: true,
    });
    expect(repeat.data).toMatchObject({ warnings: 0, suspensions: 0, divergences: 0 });
    expect(
      (await clients.service.from("clubs").select("public_access").eq("id", clubId).single()).data,
    ).toEqual({ public_access: "grace" });

    // Grace runs out: move this club's deadline before the real now() (the run
    // cannot be handed a future clock, since p_now no longer drives the cache).
    const graceEndsAt = new Date(Date.now() - 86_400_000).toISOString();
    expect((await clients.service.from("club_subscriptions")
      .update({ grace_ends_at: graceEndsAt }).eq("club_id", clubId)).error).toBeNull();

    // Other past-grace clubs in the shared local database may converge in the
    // same run, so assert on this club rather than on exact totals.
    const pastGrace = await clients.service.rpc("run_billing_lifecycle", {
      p_now: new Date().toISOString(),
      p_suspension_enabled: false,
      p_reconciliation_enabled: true,
    });
    expect(pastGrace.data).toMatchObject({ warnings: 0, divergences: 0 });
    expect(pastGrace.data).not.toHaveProperty("skipped_kill_switch");
    expect((pastGrace.data as { suspensions: number }).suspensions).toBeGreaterThanOrEqual(1);
    const pastGraceOverdue = (pastGrace.data as { overdue: Array<{ club_id: string }> }).overdue;
    expect(pastGraceOverdue.filter((entry) => entry.club_id === clubId)).toEqual([]);
    expect(
      (await clients.service.from("clubs").select("public_access").eq("id", clubId).single()).data,
    ).toEqual({ public_access: "suspended" });

    const repeatPastGrace = await clients.service.rpc("run_billing_lifecycle", {
      p_now: new Date().toISOString(),
      p_suspension_enabled: true,
      p_reconciliation_enabled: true,
    });
    expect(repeatPastGrace.data).toMatchObject({ warnings: 0, divergences: 0 });
    const repeatOverdue = (repeatPastGrace.data as { overdue: Array<{ club_id: string }> }).overdue;
    expect(repeatOverdue.filter((entry) => entry.club_id === clubId)).toEqual([]);
    const { data: suspended } = await clients.service
      .from("audit_events")
      .select("payload")
      .eq("club_id", clubId)
      .eq("operation", "billing_suspended");
    expect(suspended).toHaveLength(1);
    expect(suspended?.[0]?.payload).toMatchObject({
      basis: "clock", old_public_access: "grace", new_public_access: "suspended",
    });
  });

  it("converges and audits a past-grace club with p_suspension_enabled false, and records the run", async () => {
    // Other clubs in the shared local database may also be past grace, so assert on this club's
    // entry rather than on exact totals.
    const clubId = await createClub({ lifecycle: "active" });
    expect((await clients.service.rpc("apply_stripe_projection", projectionArgs(clubId, {
      p_status: "canceled",
      p_paid_through: "2026-08-01T00:00:00.000Z",
      p_grace_ends_at: "2026-08-21T00:00:00.000Z",
      p_public_access: "grace",
    }))).error).toBeNull();
    // A distinctive p_now identifies this test's run audit row. Compare it as a
    // timestamp, not a formatted string, so a non-UTC session still matches.
    const pNow = "2026-08-22T00:00:07.321Z";
    const pNowMs = Date.parse(pNow);
    const startedAt = new Date(Date.now() - 5_000).toISOString();
    const runAudit = async () => {
      const { data, error } = await clients.service
        .from("audit_events")
        .select("club_id,actor_type,resource_type,payload")
        .eq("operation", "billing_lifecycle_run")
        .gte("created_at", startedAt)
        .order("id", { ascending: false });
      expect(error?.message).toBeUndefined();
      const match = (data ?? []).find((row) => {
        const payload = row.payload as { p_now?: unknown } | null;
        return Date.parse(String(payload?.p_now)) === pNowMs;
      });
      expect(match).toBeDefined();
      return match;
    };

    type RunPayload = {
      p_now?: unknown;
      converged_club_ids?: unknown;
      reopened_club_ids?: unknown;
      overdue_club_ids?: unknown;
    };

    const first = await clients.service.rpc("run_billing_lifecycle", {
      p_now: pNow,
      p_suspension_enabled: false,
      p_reconciliation_enabled: false,
    });
    expect(first.error?.message).toBeUndefined();
    const firstResult = first.data as {
      eligible: number; suspensions: number; reopened: number;
      overdue: Array<{ club_id: string; reason: string }>;
    };
    expect(firstResult).not.toHaveProperty("skipped_kill_switch");
    expect(firstResult.suspensions).toBeGreaterThanOrEqual(1);
    expect(firstResult.eligible).toBeGreaterThanOrEqual(1);
    // Unresolved clubs elsewhere in the shared database may be listed; this one is not.
    expect(firstResult.overdue.filter((entry) => entry.club_id === clubId)).toEqual([]);
    expect(
      (await clients.service.from("clubs").select("public_access").eq("id", clubId).single()).data,
    ).toEqual({ public_access: "suspended" });
    const runRow = await runAudit();
    expect(runRow).toMatchObject({
      club_id: null,
      actor_type: "system",
      resource_type: "billing_lifecycle",
      payload: expect.objectContaining({
        eligible: firstResult.eligible,
        suspended: firstResult.suspensions,
        converged: firstResult.suspensions,
        reopened: firstResult.reopened,
        unresolved: expect.any(Number),
        warnings: expect.any(Number),
        divergences: expect.any(Number),
      }),
    });
    const runPayload = runRow?.payload as RunPayload;
    expect(runPayload).not.toHaveProperty("suspension_enabled");
    expect(runPayload).not.toHaveProperty("skipped_kill_switch");
    expect(Date.parse(String(runPayload.p_now))).toBe(pNowMs);
    expect(runPayload.converged_club_ids).toContain(clubId);
    expect(runPayload.reopened_club_ids).toEqual(expect.any(Array));
    expect(runPayload.overdue_club_ids).not.toContain(clubId);
    const { data: suspended } = await clients.service
      .from("audit_events")
      .select("actor_type,resource_type,resource_id,payload")
      .eq("club_id", clubId)
      .eq("operation", "billing_suspended");
    expect(suspended).toHaveLength(1);
    expect(suspended?.[0]).toMatchObject({
      actor_type: "system",
      resource_type: "club",
      resource_id: clubId,
      payload: { old_public_access: "grace", new_public_access: "suspended", basis: "clock" },
    });
    const suspendedPayload = suspended?.[0]?.payload as { grace_ends_at: string } | undefined;
    expect(Date.parse(String(suspendedPayload?.grace_ends_at))).toBe(Date.parse("2026-08-21T00:00:00.000Z"));
    const { data: skipped } = await clients.service
      .from("audit_events")
      .select("id")
      .eq("club_id", clubId)
      .eq("operation", "billing_lifecycle_skipped_kill_switch");
    expect(skipped).toEqual([]);

    const second = await clients.service.rpc("run_billing_lifecycle", {
      p_now: pNow,
      p_suspension_enabled: true,
      p_reconciliation_enabled: false,
    });
    expect(second.error?.message).toBeUndefined();
    expect(
      (second.data as { overdue: Array<{ club_id: string }> }).overdue.filter((entry) => entry.club_id === clubId),
    ).toEqual([]);
    expect(
      (await clients.service.from("clubs").select("public_access").eq("id", clubId).single()).data,
    ).toEqual({ public_access: "suspended" });
    // The newest run row for this p_now: this club converged nothing the second time.
    expect(((await runAudit())?.payload as RunPayload).converged_club_ids).not.toContain(clubId);
  });

  it("reports Price drift on every run but appends only one audit per observed pair", async () => {
    const clubId = await createClub({ lifecycle: "active" });
    const args = projectionArgs(clubId, { p_price_id: "price_drifted" });
    expect((await clients.service.rpc("apply_stripe_projection", args)).error).toBeNull();
    for (let index = 0; index < 2; index += 1) {
      const result = await clients.service.rpc("run_billing_lifecycle", {
        p_now: "2026-08-03T00:00:00.000Z",
        p_suspension_enabled: false,
        p_reconciliation_enabled: true,
      });
      expect(result.data).toMatchObject({ divergences: 1 });
    }
    const { data: audits } = await clients.service
      .from("audit_events")
      .select("operation,payload")
      .eq("club_id", clubId)
      .eq("operation", "billing_reconciliation_divergence");
    expect(audits).toHaveLength(1);
    expect(audits?.[0]).toMatchObject({
      operation: "billing_reconciliation_divergence",
      payload: { reason: "PRICE_MISMATCH" },
    });
  });

  it("lets only the service role invoke billing lifecycle RPCs", async () => {
    const projection = await clients.anon.rpc(
      "apply_stripe_projection",
      projectionArgs(await createClub()),
    );
    expectPostgrestError(projection.error, "42501", "anonymous Stripe projection RPC");
    const lifecycle = await clients.anon.rpc("run_billing_lifecycle", {
      p_now: new Date().toISOString(),
      p_suspension_enabled: true,
      p_reconciliation_enabled: true,
    });
    expectPostgrestError(lifecycle.error, "42501", "anonymous lifecycle RPC");
  });

  it("keeps sanitized delivery outcomes append-only and unavailable to clients", async () => {
    const id = `msg_${randomUUID()}`;
    expect(
      (
        await clients.service.from("email_delivery_events").insert({
          id,
          event_type: "email.bounced",
          provider_email_id: `email_${randomUUID()}`,
          occurred_at: new Date().toISOString(),
          payload_digest: "a".repeat(64),
        })
      ).error,
    ).toBeNull();
    const anonymous = await clients.anon.from("email_delivery_events").select("id");
    expectPostgrestError(anonymous.error, "42501", "anonymous delivery ledger read");
    const mutation = await clients.service
      .from("email_delivery_events")
      .update({ event_type: "email.failed" })
      .eq("id", id);
    expectPostgrestError(mutation.error, "42501", "delivery ledger update");
  });
});
