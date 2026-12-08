import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { assertSafeTestEnvironment } from "../helpers/environment";
import { localPostgresConfig } from "../helpers/local-postgres";

// run_billing_lifecycle on the G1.5 decider (20261203150000, design
// plans/grace-by-clock-2026-12-03.md sections 7 and 10 step 7): the stored
// public_access is a cache of the decider and converges every run, whatever
// p_suspension_enabled says (that parameter is ignored); unresolved clubs are
// converged AND reported overdue every run; 'not_converged' is reported when a
// write does not take effect; one audit row per run. Every test runs in a
// transaction that is rolled back. The shared local database may hold other
// clubs, so assertions are on this test's own clubs, never on totals.

type PublicAccess = "preview" | "live" | "grace" | "suspended";
type Lifecycle = "onboarding" | "active";
type Overdue = { club_id: string; reason: string };
type RunResult = {
  warnings: number;
  suspensions: number;
  reopened: number;
  divergences: number;
  eligible: number;
  overdue: Overdue[];
};
type RunPayload = {
  eligible: number;
  suspended: number;
  converged: number;
  reopened: number;
  unresolved: number;
  warnings: number;
  divergences: number;
  p_now: string;
  converged_club_ids: string[];
  reopened_club_ids: string[];
  overdue_club_ids: string[];
};

const DAY = 86_400_000;
const RESULT_KEYS = ["divergences", "eligible", "overdue", "reopened", "suspensions", "warnings"];
const RUN_PAYLOAD_KEYS = [
  "converged", "converged_club_ids", "divergences", "eligible", "overdue_club_ids", "p_now",
  "reopened", "reopened_club_ids", "suspended", "unresolved", "warnings",
];

let db: Client;
// The transaction's now(): every audit row in this test has created_at = this.
let startedAt: Date;

beforeEach(async () => {
  assertSafeTestEnvironment();
  db = new Client(localPostgresConfig());
  await db.connect();
  await db.query("set statement_timeout='8s'");
  await db.query("begin");
  startedAt = (await db.query("select now() as t")).rows[0].t as Date;
});

afterEach(async () => {
  if (db) {
    await db.query("rollback");
    await db.end();
  }
});

async function asOwner() {
  await db.query("reset role");
}
async function asService() {
  await db.query("reset role");
  await db.query("select set_config('request.jwt.claims',$1,true)", [JSON.stringify({ role: "service_role" })]);
  await db.query("set local role service_role");
}

// A customer club with the given lifecycle, cache and subscription facts,
// written directly as the table owner (no Stripe projection).
async function customerClub(input: {
  access: PublicAccess;
  status: string;
  paidThrough: Date | null;
  graceEndsAt: Date | null;
  lifecycle?: Lifecycle;
}) {
  await asOwner();
  const id = randomUUID();
  await db.query(
    `insert into onzio.clubs (id, slug, name, lifecycle, public_access, tier, kind, stripe_price_id)
     values ($1, $2, 'Lifecycle Convergence Club', $3, $4, 'starter', 'customer', 'price_contract_customer')`,
    [id, `converge-${id.slice(0, 8)}`, input.lifecycle ?? "active", input.access],
  );
  await db.query(
    `insert into onzio.club_subscriptions (club_id, status, price_id, paid_through, grace_ends_at)
     values ($1, $2, 'price_contract_customer', $3, $4)`,
    [id, input.status, input.paidThrough, input.graceEndsAt],
  );
  return id;
}

// A lapsed club whose grace ended a day before pNow: the decider closes it by the clock.
function pastGraceClub(pNow: Date) {
  return customerClub({
    access: "grace", status: "canceled",
    paidThrough: new Date(pNow.getTime() - 30 * DAY), graceEndsAt: new Date(pNow.getTime() - DAY),
  });
}

// p_suspension_enabled is ignored by the SQL; tests pass both values to prove it.
async function run(pNow: Date, suspensionEnabled: boolean): Promise<RunResult> {
  await asService();
  const result = await db.query("select onzio.run_billing_lifecycle($1, $2, false) as data", [pNow, suspensionEnabled]);
  await asOwner();
  return result.rows[0].data as RunResult;
}

// The one audited way to extend grace (service_role only).
async function extend(id: string, until: Date) {
  await asService();
  await db.query("select onzio_private.extend_club_grace($1, $2::timestamptz, $3, $4)", [
    id, until, "Owner confirmed payment by phone", "ops@onzio.test",
  ]);
  await asOwner();
}

// The only writer of an operator hold (service_role only); null clears it.
async function setHold(id: string, hold: "operator_suspend" | null) {
  await asService();
  const result = await db.query(
    "select onzio_private.set_club_operator_hold($1::uuid, $2::text, $3::text, $4::text) as data",
    [id, hold, "Owner asked us to take the site down", "ops@onzio.test"],
  );
  await asOwner();
  return result.rows[0].data as { action: string };
}

async function holdRows(id: string) {
  await asOwner();
  return (await db.query(
    "select kind, reason, held_at, held_by from onzio_private.club_operator_holds where club_id = $1",
    [id],
  )).rows;
}

// Stands in for a webhook or person writing the cache to 'suspended'.
async function setStored(id: string, access: PublicAccess) {
  await asOwner();
  await db.query("update onzio.clubs set public_access = $2 where id = $1", [id, access]);
}

async function accessAt(id: string, at: Date) {
  await asService();
  const rows = (await db.query(
    "select public_site, basis from onzio_private.club_access_at($1, $2::timestamptz)",
    [id, at],
  )).rows;
  await asOwner();
  return rows as Array<{ public_site: string; basis: string }>;
}

async function stored(id: string): Promise<string> {
  await asOwner();
  return (await db.query("select public_access from onzio.clubs where id = $1", [id])).rows[0].public_access;
}

async function auditRows(clubId: string, operation: string) {
  await asOwner();
  return (await db.query(
    "select actor_type, resource_type, resource_id, payload from onzio.audit_events where club_id = $1 and operation = $2 order by id",
    [clubId, operation],
  )).rows as Array<{ actor_type: string; resource_type: string; resource_id: string; payload: Record<string, unknown> }>;
}

// Every per-club row a run can write about a club's cache.
async function convergenceRows(clubId: string) {
  return [
    ...(await auditRows(clubId, "billing_suspended")),
    ...(await auditRows(clubId, "billing_access_cache_reopened")),
  ];
}

// Run rows for one p_now, oldest first. Matched as a timestamp, not a formatted string.
async function runRows(pNow: Date) {
  await asOwner();
  const rows = (await db.query(
    `select club_id, actor_type, resource_type, payload from onzio.audit_events
     where operation = 'billing_lifecycle_run' and created_at >= $1 order by id`,
    [startedAt],
  )).rows as Array<{ club_id: string | null; actor_type: string; resource_type: string; payload: RunPayload }>;
  return rows.filter((row) => Date.parse(String(row.payload.p_now)) === pNow.getTime());
}

function entriesFor(result: RunResult, clubId: string): Overdue[] {
  return result.overdue.filter((entry) => entry.club_id === clubId);
}

// A distinctive p_now (odd milliseconds) so this test's run rows are its own.
function distinctNow(offsetMs: number): Date {
  return new Date(startedAt.getTime() + offsetMs);
}

describe("run_billing_lifecycle convergence on the decider", () => {
  it("converges a past-grace club's cache from grace to suspended once, with a run row every time", async () => {
    const pNow = distinctNow(8_437);
    const graceEndsAt = new Date(pNow.getTime() - DAY);
    const id = await customerClub({
      access: "grace", status: "canceled",
      paidThrough: new Date(pNow.getTime() - 30 * DAY), graceEndsAt,
    });
    // The decider already closes it; the cron is not the gate.
    expect(await accessAt(id, pNow)).toEqual([{ public_site: "closed", basis: "clock" }]);

    const first = await run(pNow, true);
    expect(Object.keys(first).sort()).toEqual(RESULT_KEYS);
    expect(entriesFor(first, id)).toEqual([]);
    expect(first.suspensions).toBeGreaterThanOrEqual(1);
    expect(first.eligible).toBeGreaterThanOrEqual(1);
    expect(await stored(id)).toBe("suspended");
    // Still closed by the clock: the stored 'suspended' is only a cache.
    expect(await accessAt(id, pNow)).toEqual([{ public_site: "closed", basis: "clock" }]);

    const suspended = await auditRows(id, "billing_suspended");
    expect(suspended).toHaveLength(1);
    expect(suspended[0]).toMatchObject({
      actor_type: "system", resource_type: "club", resource_id: id,
      payload: { old_public_access: "grace", new_public_access: "suspended", basis: "clock" },
    });
    expect(Date.parse(String(suspended[0].payload.grace_ends_at))).toBe(graceEndsAt.getTime());
    expect(Date.parse(String(suspended[0].payload.p_now))).toBe(pNow.getTime());
    expect(await auditRows(id, "billing_lifecycle_skipped_kill_switch")).toEqual([]);

    const firstRuns = await runRows(pNow);
    expect(firstRuns).toHaveLength(1);
    expect(firstRuns[0]).toMatchObject({ club_id: null, actor_type: "system", resource_type: "billing_lifecycle" });
    expect(Object.keys(firstRuns[0].payload).sort()).toEqual(RUN_PAYLOAD_KEYS);
    expect(firstRuns[0].payload).toMatchObject({
      eligible: first.eligible,
      suspended: first.suspensions,
      converged: first.suspensions,
      reopened: first.reopened,
      warnings: first.warnings,
      divergences: first.divergences,
    });
    expect(firstRuns[0].payload.converged_club_ids).toContain(id);
    expect(firstRuns[0].payload.converged_club_ids).toHaveLength(first.suspensions);
    expect(firstRuns[0].payload.reopened_club_ids).not.toContain(id);
    expect(firstRuns[0].payload.overdue_club_ids).not.toContain(id);
    expect(firstRuns[0].payload.overdue_club_ids).toHaveLength(first.overdue.length);

    const second = await run(pNow, true);
    expect(entriesFor(second, id)).toEqual([]);
    expect(await stored(id)).toBe("suspended");
    expect(await auditRows(id, "billing_suspended")).toHaveLength(1);
    // The run row is written on every run, even when this club converged nothing.
    const secondRuns = await runRows(pNow);
    expect(secondRuns).toHaveLength(2);
    expect(secondRuns[1].payload.converged_club_ids).not.toContain(id);
    expect(secondRuns[1].payload.overdue_club_ids).not.toContain(id);
  });

  it("ignores p_suspension_enabled: a run with it false converges the same way", async () => {
    const pNow = distinctNow(7_321);
    const graceEndsAt = new Date(pNow.getTime() - DAY);
    const id = await customerClub({
      access: "live", status: "past_due",
      paidThrough: new Date(pNow.getTime() - 30 * DAY), graceEndsAt,
    });
    expect(await accessAt(id, pNow)).toEqual([{ public_site: "closed", basis: "clock" }]);

    const result = await run(pNow, false);
    expect(Object.keys(result).sort()).toEqual(RESULT_KEYS);
    expect(result).not.toHaveProperty("skipped_kill_switch");
    expect(entriesFor(result, id)).toEqual([]);
    expect(result.suspensions).toBeGreaterThanOrEqual(1);
    expect(await stored(id)).toBe("suspended");

    const suspended = await auditRows(id, "billing_suspended");
    expect(suspended).toHaveLength(1);
    expect(suspended[0].payload).toMatchObject({
      old_public_access: "live", new_public_access: "suspended", basis: "clock",
    });
    expect(await auditRows(id, "billing_lifecycle_skipped_kill_switch")).toEqual([]);

    const runs = await runRows(pNow);
    expect(runs).toHaveLength(1);
    expect(runs[0].payload).not.toHaveProperty("suspension_enabled");
    expect(runs[0].payload).not.toHaveProperty("skipped_kill_switch");
    expect(runs[0].payload.converged_club_ids).toContain(id);

    // Flipping the flag back on finds nothing left to do for this club.
    const again = await run(pNow, true);
    expect(entriesFor(again, id)).toEqual([]);
    expect(await auditRows(id, "billing_suspended")).toHaveLength(1);
  });

  it.each(["past_due", "canceled"])(
    "converges a %s club with no deadline to suspended, counts it as unresolved and reports it overdue every run",
    async (status) => {
      const pNow = distinctNow(9_551);
      const id = await customerClub({ access: "grace", status, paidThrough: null, graceEndsAt: null });
      expect(await accessAt(id, pNow)).toEqual([{ public_site: "closed", basis: "unresolved" }]);

      const result = await run(pNow, false);
      expect(entriesFor(result, id)).toEqual([{ club_id: id, reason: "unresolved" }]);
      expect(result.eligible).toBeGreaterThanOrEqual(1);
      expect(await stored(id)).toBe("suspended");

      const suspended = await auditRows(id, "billing_suspended");
      expect(suspended).toHaveLength(1);
      expect(suspended[0].payload).toMatchObject({
        old_public_access: "grace", new_public_access: "suspended", basis: "unresolved", grace_ends_at: null,
      });

      const runs = await runRows(pNow);
      expect(runs).toHaveLength(1);
      expect(runs[0].payload.unresolved).toBeGreaterThanOrEqual(1);
      expect(runs[0].payload.overdue_club_ids).toContain(id);
      expect(runs[0].payload.converged_club_ids).toContain(id);

      // The decider ignores the stored 'suspended', so the club is still
      // unresolved and a second run reports it again without writing anything.
      expect(await accessAt(id, pNow)).toEqual([{ public_site: "closed", basis: "unresolved" }]);
      const second = await run(pNow, true);
      expect(entriesFor(second, id)).toEqual([{ club_id: id, reason: "unresolved" }]);
      expect(await stored(id)).toBe("suspended");
      expect(await auditRows(id, "billing_suspended")).toHaveLength(1);
      expect(await auditRows(id, "billing_access_cache_reopened")).toEqual([]);
      const secondRuns = await runRows(pNow);
      expect(secondRuns).toHaveLength(2);
      expect(secondRuns[1].payload.unresolved).toBeGreaterThanOrEqual(1);
      expect(secondRuns[1].payload.overdue_club_ids).toContain(id);
      expect(secondRuns[1].payload.converged_club_ids).not.toContain(id);
      expect(secondRuns[1].payload.reopened_club_ids).not.toContain(id);
    },
  );

  // A BEFORE UPDATE trigger that silently skips every update of one club's row.
  async function skipUpdatesOf(clubId: string) {
    await asOwner();
    await db.query(
      `create function public.skip_club_update_for_test() returns trigger
       language plpgsql as $$ begin return null; end $$`,
    );
    await db.query(
      `create trigger skip_club_update_for_test before update on onzio.clubs
       for each row when (old.id = '${clubId}'::uuid)
       execute function public.skip_club_update_for_test()`,
    );
  }

  it("reports an unresolved club on two consecutive runs, then not once it has an operator hold", async () => {
    const pNow = distinctNow(14_113);
    const id = await customerClub({ access: "grace", status: "past_due", paidThrough: null, graceEndsAt: null });

    for (const suspensionEnabled of [true, false]) {
      const result = await run(pNow, suspensionEnabled);
      expect(entriesFor(result, id)).toEqual([{ club_id: id, reason: "unresolved" }]);
      expect(await stored(id)).toBe("suspended");
    }
    const runs = await runRows(pNow);
    expect(runs).toHaveLength(2);
    for (const row of runs) expect(row.payload.overdue_club_ids).toContain(id);

    await setHold(id, "operator_suspend");
    expect(await accessAt(id, pNow)).toEqual([{ public_site: "closed", basis: "hold" }]);
    const afterHold = await run(pNow, true);
    expect(entriesFor(afterHold, id)).toEqual([]);
    expect((await runRows(pNow))[2].payload.overdue_club_ids).not.toContain(id);
  });

  it("stops reporting an unresolved club once extend_club_grace gives it a deadline", async () => {
    const pNow = distinctNow(14_227);
    const id = await customerClub({ access: "grace", status: "canceled", paidThrough: null, graceEndsAt: null });

    const before = await run(pNow, true);
    expect(entriesFor(before, id)).toEqual([{ club_id: id, reason: "unresolved" }]);

    await extend(id, new Date(startedAt.getTime() + 3 * DAY));
    expect((await accessAt(id, startedAt))[0].basis).not.toBe("unresolved");
    const after = await run(pNow, true);
    expect(entriesFor(after, id)).toEqual([]);
    expect((await runRows(pNow))[1].payload.overdue_club_ids).not.toContain(id);
  });

  it("never reports a converged closed club, whether closed by the clock or by an operator hold", async () => {
    const pNow = distinctNow(14_339);
    const byClock = await pastGraceClub(pNow);
    const byHold = await pastGraceClub(pNow);
    await setHold(byHold, "operator_suspend");

    for (const suspensionEnabled of [true, false]) {
      const result = await run(pNow, suspensionEnabled);
      expect(entriesFor(result, byClock)).toEqual([]);
      expect(entriesFor(result, byHold)).toEqual([]);
    }
    expect(await stored(byClock)).toBe("suspended");
    for (const row of await runRows(pNow)) {
      expect(row.payload.overdue_club_ids).not.toContain(byClock);
      expect(row.payload.overdue_club_ids).not.toContain(byHold);
    }
  });

  it("reports 'not_converged' when a close write does not take effect", async () => {
    const pNow = distinctNow(15_227);
    const id = await pastGraceClub(pNow);
    await skipUpdatesOf(id);

    const result = await run(pNow, true);
    expect(entriesFor(result, id)).toEqual([{ club_id: id, reason: "not_converged" }]);
    expect(await stored(id)).toBe("grace");
    expect(await auditRows(id, "billing_suspended")).toEqual([]);
  });

  it("reports 'not_converged', not 'unresolved', for an unresolved club whose close write does not take effect", async () => {
    const pNow = distinctNow(15_331);
    const id = await customerClub({ access: "grace", status: "canceled", paidThrough: null, graceEndsAt: null });
    expect(await accessAt(id, pNow)).toEqual([{ public_site: "closed", basis: "unresolved" }]);
    await skipUpdatesOf(id);

    const result = await run(pNow, true);
    expect(entriesFor(result, id)).toEqual([{ club_id: id, reason: "not_converged" }]);
    expect(await stored(id)).toBe("grace");
    expect(await auditRows(id, "billing_suspended")).toEqual([]);
  });

  it("reports 'not_converged' when a reopen write does not take effect", async () => {
    const pNow = distinctNow(16_339);
    const id = await customerClub({
      access: "suspended", status: "canceled",
      paidThrough: new Date(pNow.getTime() - 5 * DAY), graceEndsAt: new Date(pNow.getTime() + 10 * DAY),
    });
    await skipUpdatesOf(id);

    const result = await run(pNow, true);
    expect(entriesFor(result, id)).toEqual([{ club_id: id, reason: "not_converged" }]);
    expect(await stored(id)).toBe("suspended");
    expect(await auditRows(id, "billing_access_cache_reopened")).toEqual([]);
  });

  it("leaves in-grace, paid, preview and onboarding clubs untouched and not eligible", async () => {
    const pNow = distinctNow(10_663);
    const inGrace = await customerClub({
      access: "grace", status: "past_due",
      paidThrough: new Date(pNow.getTime() - 5 * DAY), graceEndsAt: new Date(pNow.getTime() + DAY),
    });
    const paid = await customerClub({
      access: "live", status: "active",
      paidThrough: new Date(pNow.getTime() + 30 * DAY), graceEndsAt: null,
    });
    // Lapsed and past grace, but a 'preview' cache: never written by the run.
    const preview = await customerClub({
      access: "preview", status: "canceled",
      paidThrough: new Date(pNow.getTime() - 30 * DAY), graceEndsAt: new Date(pNow.getTime() - DAY),
    });
    // Lapsed and past grace while onboarding: the clock never applies.
    const onboarding = await customerClub({
      lifecycle: "onboarding", access: "grace", status: "canceled",
      paidThrough: new Date(pNow.getTime() - 30 * DAY), graceEndsAt: new Date(pNow.getTime() - DAY),
    });
    const untouched = { [inGrace]: "grace", [paid]: "live", [preview]: "preview", [onboarding]: "grace" };

    for (const suspensionEnabled of [false, true]) {
      const result = await run(pNow, suspensionEnabled);
      for (const clubId of Object.keys(untouched)) expect(entriesFor(result, clubId)).toEqual([]);
    }
    const runs = await runRows(pNow);
    expect(runs).toHaveLength(2);
    for (const [clubId, access] of Object.entries(untouched)) {
      expect(await stored(clubId)).toBe(access);
      expect(await convergenceRows(clubId)).toEqual([]);
      for (const row of runs) {
        expect(row.payload.converged_club_ids).not.toContain(clubId);
        expect(row.payload.reopened_club_ids).not.toContain(clubId);
        expect(row.payload.overdue_club_ids).not.toContain(clubId);
      }
    }
    expect(await accessAt(inGrace, pNow)).toEqual([{ public_site: "open", basis: "stored" }]);
    expect(await accessAt(paid, pNow)).toEqual([{ public_site: "open", basis: "stored" }]);
    expect(await accessAt(preview, pNow)).toEqual([{ public_site: "prelaunch", basis: "stored" }]);
    expect(await accessAt(onboarding, pNow)).toEqual([{ public_site: "prelaunch", basis: "stored" }]);
  });

  it("keeps a past-grace club open and unconverged while an operator extension is valid", async () => {
    const pNow = distinctNow(11_777);
    const id = await pastGraceClub(pNow);
    expect(await accessAt(id, pNow)).toEqual([{ public_site: "closed", basis: "clock" }]);

    await extend(id, new Date(pNow.getTime() + 3 * DAY));
    expect(await accessAt(id, pNow)).toEqual([{ public_site: "open", basis: "stored" }]);

    const result = await run(pNow, true);
    expect(entriesFor(result, id)).toEqual([]);
    expect(await stored(id)).toBe("grace");
    expect(await convergenceRows(id)).toEqual([]);
    const runs = await runRows(pNow);
    expect(runs).toHaveLength(1);
    expect(runs[0].payload.converged_club_ids).not.toContain(id);
  });

  // Reverse repair: a stored 'suspended' the decider overrides (basis
  // 'clock_open') goes back to the decider's live/grace, once, audited.
  it("reopens a lapsed in-grace club's suspended cache to grace once, with one reopened row", async () => {
    const pNow = distinctNow(12_889);
    const id = await customerClub({
      access: "suspended", status: "canceled",
      paidThrough: new Date(pNow.getTime() - 5 * DAY), graceEndsAt: new Date(pNow.getTime() + 10 * DAY),
    });
    expect(await accessAt(id, pNow)).toEqual([{ public_site: "open", basis: "clock_open" }]);

    const first = await run(pNow, false);
    expect(entriesFor(first, id)).toEqual([]);
    expect(first.reopened).toBeGreaterThanOrEqual(1);
    expect(first.eligible).toBeGreaterThanOrEqual(1);
    expect(await stored(id)).toBe("grace");
    expect(await accessAt(id, pNow)).toEqual([{ public_site: "open", basis: "stored" }]);
    expect(await auditRows(id, "billing_suspended")).toEqual([]);

    const reopened = await auditRows(id, "billing_access_cache_reopened");
    expect(reopened).toHaveLength(1);
    expect(reopened[0]).toMatchObject({
      actor_type: "system", resource_type: "club", resource_id: id,
      payload: { old_public_access: "suspended", new_public_access: "grace", basis: "clock_open" },
    });
    expect(Date.parse(String(reopened[0].payload.p_now))).toBe(pNow.getTime());

    const firstRuns = await runRows(pNow);
    expect(firstRuns).toHaveLength(1);
    expect(firstRuns[0].payload.reopened).toBe(first.reopened);
    expect(firstRuns[0].payload.reopened_club_ids).toContain(id);
    expect(firstRuns[0].payload.reopened_club_ids).toHaveLength(first.reopened);
    expect(firstRuns[0].payload.converged_club_ids).not.toContain(id);
    expect(firstRuns[0].payload.overdue_club_ids).not.toContain(id);

    const second = await run(pNow, true);
    expect(entriesFor(second, id)).toEqual([]);
    expect(await stored(id)).toBe("grace");
    expect(await auditRows(id, "billing_access_cache_reopened")).toHaveLength(1);
    const secondRuns = await runRows(pNow);
    expect(secondRuns).toHaveLength(2);
    expect(secondRuns[1].payload.reopened_club_ids).not.toContain(id);
  });

  it("reopens a non-lapsed (active) club's suspended cache to live", async () => {
    const pNow = distinctNow(13_997);
    const id = await customerClub({
      access: "suspended", status: "active",
      paidThrough: new Date(pNow.getTime() + 30 * DAY), graceEndsAt: null,
    });
    expect(await accessAt(id, pNow)).toEqual([{ public_site: "open", basis: "clock_open" }]);

    const result = await run(pNow, true);
    expect(entriesFor(result, id)).toEqual([]);
    expect(await stored(id)).toBe("live");
    const reopened = await auditRows(id, "billing_access_cache_reopened");
    expect(reopened).toHaveLength(1);
    expect(reopened[0].payload).toMatchObject({
      old_public_access: "suspended", new_public_access: "live", basis: "clock_open",
    });
    expect((await runRows(pNow))[0].payload.reopened_club_ids).toContain(id);
  });

  it("reopens a past-grace club under a valid extension to grace when its cache is suspended", async () => {
    const pNow = distinctNow(14_113);
    const id = await pastGraceClub(pNow);
    await extend(id, new Date(pNow.getTime() + 3 * DAY));
    // extend_club_grace resets the cache to 'grace'; a later webhook writes 'suspended' again.
    await setStored(id, "suspended");
    expect(await accessAt(id, pNow)).toEqual([{ public_site: "open", basis: "clock_open" }]);

    const result = await run(pNow, false);
    expect(entriesFor(result, id)).toEqual([]);
    expect(await stored(id)).toBe("grace");
    const reopened = await auditRows(id, "billing_access_cache_reopened");
    expect(reopened).toHaveLength(1);
    expect(reopened[0].payload).toMatchObject({
      old_public_access: "suspended", new_public_access: "grace", basis: "clock_open",
    });
    expect(await auditRows(id, "billing_suspended")).toEqual([]);
    expect((await runRows(pNow))[0].payload.reopened_club_ids).toContain(id);
  });

  it("never reopens an operator-hold club's suspended cache, and never writes or clears its hold", async () => {
    const pNow = distinctNow(15_229);
    // Paying, with a suspended cache: would be clock_open without the hold.
    const paying = await customerClub({
      access: "suspended", status: "active",
      paidThrough: new Date(pNow.getTime() + 30 * DAY), graceEndsAt: null,
    });
    // Past grace under a valid extension, with a suspended cache: also clock_open without the hold.
    // The extension comes first because extend_club_grace refuses a held club.
    const extended = await pastGraceClub(pNow);
    await extend(extended, new Date(pNow.getTime() + 3 * DAY));
    await setStored(extended, "suspended");

    const held = [paying, extended];
    const holdsBefore: Record<string, unknown[]> = {};
    for (const id of held) {
      expect(await accessAt(id, pNow)).toEqual([{ public_site: "open", basis: "clock_open" }]);
      expect(await setHold(id, "operator_suspend")).toMatchObject({ action: "set" });
      expect(await accessAt(id, pNow)).toEqual([{ public_site: "closed", basis: "hold" }]);
      holdsBefore[id] = await holdRows(id);
      expect(holdsBefore[id]).toHaveLength(1);
    }

    for (const suspensionEnabled of [false, true]) {
      const result = await run(pNow, suspensionEnabled);
      for (const id of held) expect(entriesFor(result, id)).toEqual([]);
    }
    const runs = await runRows(pNow);
    expect(runs).toHaveLength(2);
    for (const id of held) {
      expect(await stored(id)).toBe("suspended");
      expect(await convergenceRows(id)).toEqual([]);
      for (const row of runs) {
        expect(row.payload.converged_club_ids).not.toContain(id);
        expect(row.payload.reopened_club_ids).not.toContain(id);
        expect(row.payload.overdue_club_ids).not.toContain(id);
      }
      expect(await holdRows(id)).toEqual(holdsBefore[id]);
      expect(await auditRows(id, "club_operator_hold_set")).toHaveLength(1);
      expect(await auditRows(id, "club_operator_hold_cleared")).toEqual([]);
      expect(await accessAt(id, pNow)).toEqual([{ public_site: "closed", basis: "hold" }]);
    }
  });

  it("never closes an operator-hold club's grace cache past grace, and leaves its hold alone", async () => {
    const pNow = distinctNow(16_331);
    const id = await pastGraceClub(pNow);
    await setHold(id, "operator_suspend");
    expect(await accessAt(id, pNow)).toEqual([{ public_site: "closed", basis: "hold" }]);
    const holdBefore = await holdRows(id);
    expect(holdBefore).toHaveLength(1);

    const result = await run(pNow, true);
    expect(entriesFor(result, id)).toEqual([]);
    expect(await stored(id)).toBe("grace");
    expect(await convergenceRows(id)).toEqual([]);
    const runs = await runRows(pNow);
    expect(runs).toHaveLength(1);
    expect(runs[0].payload.converged_club_ids).not.toContain(id);
    expect(runs[0].payload.reopened_club_ids).not.toContain(id);
    expect(runs[0].payload.overdue_club_ids).not.toContain(id);
    expect(await holdRows(id)).toEqual(holdBefore);
    expect(await auditRows(id, "club_operator_hold_set")).toHaveLength(1);
    expect(await auditRows(id, "club_operator_hold_cleared")).toEqual([]);
  });

  it("leaves the cache equal to the decider at now() for every non-hold non-preview club, whatever p_now says", async () => {
    // A p_now 30 days ahead of the real now(): it may only drive warnings.
    const pNow = distinctNow(30 * DAY + 17_443);
    const now = startedAt;
    // (a) Lapsed, still in grace at now(), cache 'suspended': clock_open, reason grace.
    const clockOpen = await customerClub({
      access: "suspended", status: "canceled",
      paidThrough: new Date(now.getTime() - 5 * DAY), graceEndsAt: new Date(now.getTime() + 10 * DAY),
    });
    // (b) Paid into the future, cache 'live'.
    const paid = await customerClub({
      access: "live", status: "active",
      paidThrough: new Date(now.getTime() + 20 * DAY), graceEndsAt: null,
    });
    // (c) Lapsed and past its deadline at now(), cache still public.
    const pastCanceled = await customerClub({
      access: "live", status: "canceled",
      paidThrough: new Date(now.getTime() - 30 * DAY), graceEndsAt: new Date(now.getTime() - DAY),
    });
    const pastDue = await customerClub({
      access: "grace", status: "past_due",
      paidThrough: new Date(now.getTime() - 30 * DAY), graceEndsAt: new Date(now.getTime() - DAY),
    });
    // At the future p_now the decider would close (a) by the clock; the run must not follow it.
    expect(await accessAt(clockOpen, pNow)).toEqual([{ public_site: "closed", basis: "clock" }]);

    const cacheFromDecider = async (id: string) => {
      await asService();
      const rows = (await db.query(
        "select public_site, reason from onzio_private.club_access_at($1, now())",
        [id],
      )).rows as Array<{ public_site: string; reason: string }>;
      await asOwner();
      expect(rows).toHaveLength(1);
      const [{ public_site, reason }] = rows;
      if (public_site === "closed") return "suspended";
      expect(["live", "grace"]).toContain(reason);
      return reason;
    };
    const want = { [clockOpen]: "grace", [paid]: "live", [pastCanceled]: "suspended", [pastDue]: "suspended" };

    for (const suspensionEnabled of [false, true]) {
      const result = await run(pNow, suspensionEnabled);
      for (const [id, access] of Object.entries(want)) {
        expect(entriesFor(result, id)).toEqual([]);
        expect(await stored(id)).toBe(access);
        expect(await stored(id)).toBe(await cacheFromDecider(id));
      }
    }
    // Each club converged at most once, toward the decider at now().
    expect(await auditRows(clockOpen, "billing_access_cache_reopened")).toHaveLength(1);
    expect(await auditRows(clockOpen, "billing_suspended")).toEqual([]);
    expect(await convergenceRows(paid)).toEqual([]);
    for (const id of [pastCanceled, pastDue]) {
      expect(await auditRows(id, "billing_suspended")).toHaveLength(1);
      expect(await auditRows(id, "billing_access_cache_reopened")).toEqual([]);
    }
  });
});
