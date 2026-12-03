import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { Client } from "pg";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resolveSubscriptionAccess, STRIPE_GRACE_PERIOD_MS } from "../../lib/subscription-state";
import { signPayload } from "../../lib/telemetry/ingest";
import { USER_IDS } from "../fixtures/entities";
import { assertSafeTestEnvironment } from "../helpers/environment";
import { localPostgresConfig } from "../helpers/local-postgres";

// G1.5 (plans/grace-by-clock-2026-12-03.md): onzio_private.club_access_at, the
// clock-aware club_access_decision, subscription_public_access, record_page_event,
// extend_club_grace, the extension table, the subscription audit trigger, and
// (round 1) the operator hold: onzio_private.club_operator_holds,
// set_club_operator_hold and the Diverse City backfill.
// Every test runs in a transaction that is rolled back. Inside it now() is the
// transaction start, so boundary checks use club_access_at with an explicit p_at.

type Lifecycle = "onboarding" | "active" | "archived";
type Kind = "customer" | "demo" | "test";
type PublicAccess = "preview" | "live" | "grace" | "suspended";
type Decision = { public_site: string; admin: string; reason: string };
type At = Decision & { basis: string };
// "null" is a subscription row whose status is null; "none" is no row at all.
type Status =
  | "active" | "trialing" | "past_due" | "unpaid" | "canceled"
  | "incomplete" | "incomplete_expired" | "paused" | "null" | "none";
type Timing = "past" | "within" | "unresolved" | "paid_through_only";

const LIFECYCLES: Lifecycle[] = ["onboarding", "active", "archived"];
const KINDS: Kind[] = ["customer", "demo", "test"];
const ACCESSES: PublicAccess[] = ["preview", "live", "grace", "suspended"];
const STATUSES: Status[] = [
  "active", "trialing", "past_due", "unpaid", "canceled",
  "incomplete", "incomplete_expired", "paused", "null", "none",
];
const LAPSED = new Set<Status>(["past_due", "canceled", "unpaid", "incomplete_expired"]);
const TIMINGS: Timing[] = ["past", "within", "unresolved", "paid_through_only"];
const CELLS = STATUSES.flatMap(status => TIMINGS.map(timing => [status, timing] as const));
const DAY = 86_400_000;
// The reference instant for every explicit p_at in the matrix.
const P = Date.parse("2026-12-03T12:00:00.000Z");
const iso = (ms: number) => new Date(ms).toISOString();

const CLOSED_BY_BILLING: Decision = { public_site: "closed", admin: "billing_only", reason: "suspended" };

// #283's decision (tests/database/club-access.test.ts), unchanged.
function expected283(lifecycle: Lifecycle, kind: Kind, access: PublicAccess): Decision {
  if (lifecycle === "archived") return { public_site: "closed", admin: "none", reason: "archived" };
  if (lifecycle === "onboarding") return { public_site: "prelaunch", admin: "edit", reason: "onboarding" };
  const demo = kind !== "customer";
  switch (access) {
    case "live": return { public_site: "open", admin: "edit", reason: "live" };
    case "grace": return { public_site: "open", admin: "edit", reason: "grace" };
    case "preview":
      return demo
        ? { public_site: "prelaunch", admin: "edit", reason: "demo_or_test" }
        : { public_site: "prelaunch", admin: "view", reason: "preview" };
    case "suspended":
      return demo
        ? { public_site: "closed", admin: "edit", reason: "demo_or_test" }
        : { public_site: "closed", admin: "billing_only", reason: "suspended" };
  }
}

// Subscription facts per timing, relative to P.
function facts(timing: Timing): { paidThrough: string | null; graceEndsAt: string | null } {
  switch (timing) {
    case "past": return { paidThrough: iso(P - 30 * DAY), graceEndsAt: iso(P - DAY) };
    case "within": return { paidThrough: iso(P - 30 * DAY), graceEndsAt: iso(P + DAY) };
    case "unresolved": return { paidThrough: null, graceEndsAt: null };
    case "paid_through_only": return { paidThrough: iso(P + DAY), graceEndsAt: null };
  }
}

const CLOSED_BY_HOLD: Decision = { public_site: "closed", admin: "billing_only", reason: "operator_hold" };
const OPEN_OVER_LATCH: At = { public_site: "open", admin: "edit", reason: "grace", basis: "clock_open" };
const OPEN_OVER_LATCH_LIVE: At = { public_site: "open", admin: "edit", reason: "live", basis: "clock_open" };

// Truth table at p_at = P, without an operator hold. A stored 'suspended' never
// closes a club on its own: a lapsed club follows the clock, a non-lapsed
// customer club stays open (reason live).
function expectedAt(lifecycle: Lifecycle, kind: Kind, access: PublicAccess, status: Status, timing: Timing): At {
  const base = expected283(lifecycle, kind, access);
  const billable = lifecycle === "active" && kind === "customer" && access !== "preview";
  const lapsed = LAPSED.has(status);
  if (billable && access === "suspended" && !lapsed) return OPEN_OVER_LATCH_LIVE;
  if (billable && lapsed && timing === "unresolved") return { ...CLOSED_BY_BILLING, basis: "unresolved" }; // row 14
  if (billable && lapsed && timing === "past") return { ...CLOSED_BY_BILLING, basis: "clock" }; // rows 11, 13
  if (billable && lapsed && access === "suspended") return OPEN_OVER_LATCH; // still in grace or under an extension
  return { ...base, basis: "stored" }; // rows 1-6, 8-10, 12
}

// The same cell with an operator hold row. The hold only applies to an active
// customer club; it beats preview, every subscription status and the clock.
function expectedHeld(lifecycle: Lifecycle, kind: Kind, access: PublicAccess, status: Status, timing: Timing): At {
  if (lifecycle === "active" && kind === "customer") return { ...CLOSED_BY_HOLD, basis: "hold" };
  return expectedAt(lifecycle, kind, access, status, timing);
}

function legacy(decision: Decision): string {
  if (decision.public_site === "closed") return "suspended";
  if (decision.public_site === "prelaunch") return "preview";
  return decision.reason;
}

const matrix: Array<[Lifecycle, Kind, PublicAccess]> = [];
for (const lifecycle of LIFECYCLES) {
  for (const kind of KINDS) {
    for (const access of ACCESSES) {
      if (lifecycle === "archived" && access !== "suspended") continue;
      matrix.push([lifecycle, kind, access]);
    }
  }
}

let db: Client;

beforeEach(async () => {
  assertSafeTestEnvironment();
  db = new Client(localPostgresConfig());
  await db.connect();
  await db.query("set statement_timeout='8s'");
  await db.query("begin");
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
async function asAnon() {
  await db.query("reset role");
  await db.query("select set_config('request.jwt.claims',$1,true)", [JSON.stringify({ role: "anon" })]);
  await db.query("set local role anon");
}
async function asService() {
  await db.query("reset role");
  await db.query("select set_config('request.jwt.claims',$1,true)", [JSON.stringify({ role: "service_role" })]);
  await db.query("set local role service_role");
}
async function asMember(user: string, timestamp?: number) {
  await db.query("reset role");
  const second = timestamp ?? Number((await db.query("select floor(extract(epoch from now()))::bigint as second")).rows[0].second);
  await db.query("select set_config('request.jwt.claims',$1,true)", [
    JSON.stringify({ sub: user, role: "authenticated", aal: "aal1", amr: [{ method: "otp", timestamp: second }] }),
  ]);
  await db.query("set local role authenticated");
}

async function createClub(input: {
  id?: string;
  lifecycle?: Lifecycle;
  kind?: Kind;
  access?: PublicAccess;
  member?: boolean;
  domain?: boolean;
} = {}) {
  await asOwner();
  const id = input.id ?? randomUUID();
  const lifecycle = input.lifecycle ?? "onboarding";
  const kind = input.kind ?? "customer";
  await db.query(
    `insert into onzio.clubs (id, slug, name, lifecycle, public_access, tier, kind, stripe_price_id, archived_at)
     values ($1, $2, 'Grace Clock Club', $3, $4, 'starter', $5, $6, $7)`,
    [
      id,
      `grace-${id.slice(0, 8)}`,
      lifecycle,
      input.access ?? "preview",
      kind,
      kind === "customer" ? "price_contract_customer" : null,
      lifecycle === "archived" ? new Date() : null,
    ],
  );
  if (input.member) {
    await db.query("insert into onzio.club_members (club_id, user_id, role, status) values ($1, $2, 'owner', 'active')", [
      id,
      USER_IDS.ownerAal2,
    ]);
  }
  if (input.domain) {
    await db.query(
      `insert into onzio.club_domains (club_id, hostname, is_primary, verified_at, environment, active)
       values ($1, $2, false, now(), 'staging', true)`,
      [id, `grace-${id.slice(0, 8)}.example`],
    );
  }
  return id;
}

// Writes subscription facts directly (as the table owner), bypassing Stripe.
async function setSubscription(id: string, status: Status, paidThrough: string | null, graceEndsAt: string | null) {
  await asOwner();
  if (status === "none") {
    await db.query("delete from onzio.club_subscriptions where club_id = $1", [id]);
    return;
  }
  await db.query(
    `insert into onzio.club_subscriptions (club_id, status, paid_through, grace_ends_at)
     values ($1, $2, $3, $4)
     on conflict (club_id) do update
       set status = excluded.status, paid_through = excluded.paid_through, grace_ends_at = excluded.grace_ends_at`,
    [id, status === "null" ? null : status, paidThrough, graceEndsAt],
  );
}

async function accessAt(id: string, at: string): Promise<At[]> {
  await asService();
  const rows = (await db.query(
    "select public_site, admin, reason, basis from onzio_private.club_access_at($1, $2::timestamptz)",
    [id, at],
  )).rows;
  await asOwner();
  return rows;
}

async function decision(id: string): Promise<Decision[]> {
  await asService();
  const rows = (await db.query("select public_site, admin, reason from onzio.club_access($1)", [id])).rows;
  await asOwner();
  return rows;
}

async function basisNow(id: string): Promise<string> {
  await asOwner();
  return (await db.query("select basis from onzio_private.club_access_at($1, now())", [id])).rows[0].basis;
}

async function stored(id: string): Promise<string> {
  await asOwner();
  return (await db.query("select public_access from onzio.clubs where id = $1", [id])).rows[0].public_access;
}

async function subscription(id: string) {
  await asOwner();
  return (await db.query(
    "select status, paid_through, grace_ends_at, last_applied_stripe_event_id, updated_at from onzio.club_subscriptions where club_id = $1",
    [id],
  )).rows[0];
}

let eventClock = Date.parse("2026-11-01T00:00:00Z");
type Projection = {
  status: string;
  paidThrough: Date;
  graceEndsAt: Date | null;
  access: PublicAccess;
  customerId: string;
  subscriptionId: string;
  eventId?: string;
  createdAt?: Date;
};
async function projectRaw(clubId: string, args: Projection) {
  await asService();
  let createdAt = args.createdAt;
  if (!createdAt) {
    eventClock += 60_000;
    createdAt = new Date(eventClock);
  }
  const result = await db.query(
    "select onzio.apply_stripe_projection($1,$2,$3,'test',$4,$5,$6,'price_contract_customer',$7,false,$8,$9,$10,$11) as data",
    [
      args.eventId ?? `evt_${randomUUID()}`, "customer.subscription.updated", createdAt, clubId,
      args.customerId, args.subscriptionId, args.status, args.paidThrough, args.graceEndsAt, args.access, "b".repeat(64),
    ],
  );
  await asOwner();
  return result.rows[0].data as { action: string; code?: string; eventId?: string };
}
async function project(clubId: string, args: Projection) {
  const data = await projectRaw(clubId, args);
  expect(data.action).toBe("applied");
  return data;
}
async function lifecycleRun(now: Date, suspensionEnabled: boolean) {
  await asService();
  const result = await db.query("select onzio.run_billing_lifecycle($1,$2,false) as data", [now, suspensionEnabled]);
  await asOwner();
  return result.rows[0].data;
}
const stripeIds = () => ({ customerId: `cus_${randomUUID()}`, subscriptionId: `sub_${randomUUID()}` });

// A customer club past its grace, closed by the clock only: latch 'grace',
// status canceled, paid_through 30 days ago, grace ended a day ago.
async function clockClosedClub(input: { status?: string; member?: boolean; domain?: boolean } = {}) {
  const id = await createClub({ lifecycle: "active", kind: "customer", access: "live", member: input.member, domain: input.domain });
  const who = stripeIds();
  const now = Date.now();
  const paidThrough = new Date(now - 30 * DAY);
  const graceEndsAt = new Date(now - DAY);
  await project(id, { ...who, status: input.status ?? "canceled", paidThrough, graceEndsAt, access: "grace" });
  expect(await stored(id)).toBe("grace");
  expect(await decision(id)).toEqual([CLOSED_BY_BILLING]);
  return { id, who, paidThrough, graceEndsAt };
}

async function extend(clubId: string, until: Date | string | null, reason = "Owner confirmed payment by phone", grantedBy = "ops@onzio.test") {
  await asService();
  const result = await db.query("select onzio_private.extend_club_grace($1, $2::timestamptz, $3, $4) as data", [
    clubId, until, reason, grantedBy,
  ]);
  await asOwner();
  return result.rows[0].data;
}

async function expectFailure(run: () => Promise<unknown>, message: RegExp, code?: string) {
  await db.query("savepoint expected_failure");
  let caught: { message: string; code?: string } | null = null;
  try {
    await run();
  } catch (error) {
    caught = error as { message: string; code?: string };
  }
  await db.query("rollback to savepoint expected_failure");
  await asOwner();
  expect(caught, `expected a failure matching ${message}`).not.toBeNull();
  expect(caught?.message).toMatch(message);
  if (code) expect(caught?.code).toBe(code);
}

async function auditRows(clubId: string, operation: string) {
  await asOwner();
  return (await db.query(
    "select actor_type, resource_type, resource_id, payload from onzio.audit_events where club_id = $1 and operation = $2 order by id",
    [clubId, operation],
  )).rows;
}

function material(seed: string): string {
  return createHash("sha256").update(`material:${seed}`).digest("hex");
}
async function recordView(clubId: string): Promise<string> {
  await asOwner();
  await db.query("insert into onzio_private.club_addons (club_id, addon) values ($1, 'telemetry') on conflict do nothing", [clubId]);
  const key = (await db.query("select encode(key, 'hex') as hex from onzio_private.telemetry_ingest_keys where id = 1")).rows[0].hex as string;
  const text = JSON.stringify({
    type: "view",
    visitorMaterial: material("grace-visitor"),
    networkMaterial: material("grace-network"),
    path: "/schedule",
    referrerHost: "instagram.com",
    sourceType: "social",
    utmSource: null,
    utmMedium: null,
    utmCampaign: null,
    utmContent: null,
    utmTerm: null,
    device: "mobile",
    country: "US",
    city: "Portland",
    isStaff: false,
    ts: Date.now(),
  });
  await asAnon();
  const { rows } = await db.query("select onzio.record_page_event($1::uuid, $2::text, $3::text) as status", [
    clubId, text, signPayload(clubId, text, key),
  ]);
  await asOwner();
  return rows[0].status;
}

async function publishDocument(clubId: string) {
  await asOwner();
  const doc = randomUUID();
  await db.query(
    `insert into onzio.presentation_documents (id, club_id, version, schema_version, template_id, template_version, configuration, configuration_digest, created_by)
     values ($1, $2, 1, 1, 'clubhouse', 1, '{}'::jsonb, $3, $4)`,
    [doc, clubId, "d".repeat(64), USER_IDS.ownerAal2],
  );
  await db.query(
    "insert into onzio.presentation_state (club_id, draft_document_id, published_document_id, updated_by) values ($1, $2, $2, $3)",
    [clubId, doc, USER_IDS.ownerAal2],
  );
  return doc;
}

describe("club_access_at: truth table rows 1-14 for every status, with and without an operator hold", () => {
  it.each(matrix)("decides %s / %s / %s for every subscription status and deadline", async (lifecycle, kind, access) => {
    const id = await createClub({ lifecycle, kind, access });
    for (const held of [false, true]) {
      if (held) {
        // Written directly as the table owner so the cells the hold function
        // refuses (demo, test, archived) still prove the decider ignores them.
        await asOwner();
        await db.query(
          "insert into onzio_private.club_operator_holds (club_id, kind, reason, held_by) values ($1, 'operator_suspend', 'matrix', 'matrix')",
          [id],
        );
      }
      for (const [status, timing] of CELLS) {
        const { paidThrough, graceEndsAt } = facts(timing);
        await setSubscription(id, status, paidThrough, graceEndsAt);
        const label = `${held ? "held/" : ""}${lifecycle}/${kind}/${access}/${status}/${timing}`;
        const row = (await db.query(
          `select a.public_site, a.admin, a.reason, a.basis,
                  onzio_private.subscription_public_access($1, $2::timestamptz) as legacy,
                  (select row_to_json(d) from onzio_private.club_access_decision($1) d) as decision,
                  (select row_to_json(n) from (
                     select x.public_site, x.admin, x.reason from onzio_private.club_access_at($1, now()) x
                   ) n) as decided_now,
                  onzio_private.subscription_public_access($1, now()) as legacy_now,
                  onzio.get_club_runtime_access($1) as runtime
           from onzio_private.club_access_at($1, $2::timestamptz) a`,
          [id, iso(P)],
        )).rows;
        expect(row, label).toHaveLength(1);
        const want = (held ? expectedHeld : expectedAt)(lifecycle, kind, access, status, timing);
        const { legacy: legacyAtP, decision: decided, decided_now: decidedNow, legacy_now: legacyNow, runtime, ...at } = row[0];
        expect(at, label).toEqual(want);
        expect(legacyAtP, label).toBe(legacy(want));
        // club_access_decision is club_access_at(now()) without basis, and the legacy
        // runtime RPC agrees with it.
        expect(decided, label).toEqual(decidedNow);
        expect(legacyNow, label).toBe(legacy(decidedNow));
        expect(runtime, label).toBe(legacyNow);
        if (
          !held &&
          !(lifecycle === "active" && kind === "customer" && LAPSED.has(status)) &&
          !(lifecycle === "active" && kind === "customer" && access === "suspended")
        ) {
          // Not lapsed (or not a billable customer) and not held: exactly #283, whatever the clock says.
          // Except active/customer/suspended: G1.5 treats the stored suspended as a cache, so
          // decided is open/edit/live there, not #283's closed/billing_only/suspended.
          expect(decided, label).toEqual(expected283(lifecycle, kind, access));
        }
      }
    }
  }, 120_000);

  it("closes a lapsed club with no deadline at all even before any date (row 14)", async () => {
    const id = await createClub({ lifecycle: "active", kind: "customer", access: "grace" });
    for (const status of ["past_due", "canceled", "unpaid", "incomplete_expired"] as Status[]) {
      await setSubscription(id, status, null, null);
      expect(await accessAt(id, "1970-01-02T00:00:00Z"), status).toEqual([{ ...CLOSED_BY_BILLING, basis: "unresolved" }]);
      expect(await decision(id), status).toEqual([CLOSED_BY_BILLING]);
    }
  });

  it("uses paid_through alone when grace_ends_at is null (row 10, past_due before paid_through)", async () => {
    const id = await createClub({ lifecycle: "active", kind: "customer", access: "live" });
    await setSubscription(id, "past_due", iso(P), null);
    expect(await accessAt(id, iso(P))).toEqual([{ public_site: "open", admin: "edit", reason: "live", basis: "stored" }]);
    expect(await accessAt(id, iso(P + 1))).toEqual([{ ...CLOSED_BY_BILLING, basis: "clock" }]);
  });

  it("returns no row for an unknown club (row 0)", async () => {
    await asOwner();
    expect((await db.query("select * from onzio_private.club_access_at($1, now())", [randomUUID()])).rows).toEqual([]);
    expect((await db.query("select onzio_private.subscription_public_access($1, now()) as v", [randomUUID()])).rows).toEqual([{ v: null }]);
  });

  it("decides any other lifecycle as closed / none / unknown (row 15)", async () => {
    // The table check only allows onboarding, active and archived, so row 15
    // cannot be stored today. Prove that, then lift the check inside this
    // rolled-back transaction to pin the decider's else branch.
    const id = await createClub({ lifecycle: "active", kind: "customer", access: "live" });
    await setSubscription(id, "active", iso(P + DAY), null);
    await expectFailure(() => db.query("update onzio.clubs set lifecycle = 'frozen' where id = $1", [id]), /check constraint/, "23514");
    await asOwner();
    await db.query(`
      do $drop$
      declare c text;
      begin
        for c in
          select conname from pg_constraint
          where conrelid = 'onzio.clubs'::regclass and contype = 'c'
            and pg_get_constraintdef(oid) like '%lifecycle%'
            and pg_get_constraintdef(oid) like '%''onboarding''%'
            and pg_get_constraintdef(oid) like '%''archived''%'
            and pg_get_constraintdef(oid) like '%''active''%'
        loop
          execute format('alter table onzio.clubs drop constraint %I', c);
        end loop;
      end
      $drop$`);
    for (const kind of KINDS) {
      for (const access of ACCESSES) {
        await db.query("update onzio.clubs set lifecycle = 'frozen', kind = $2, public_access = $3, stripe_price_id = $4 where id = $1", [
          id, kind, access, kind === "customer" ? "price_contract_customer" : null,
        ]);
        for (const status of ["active", "canceled"] as Status[]) {
          await setSubscription(id, status, iso(P - 30 * DAY), iso(P - DAY));
          expect(await accessAt(id, iso(P)), `${kind}/${access}/${status}`).toEqual([
            { public_site: "closed", admin: "none", reason: "unknown", basis: "stored" },
          ]);
        }
      }
    }
  });
});

describe("club_access_at: the boundary second", () => {
  it("is open at closes_at and at closes_at - 1 microsecond, closed at closes_at + 1 microsecond", async () => {
    const id = await createClub({ lifecycle: "active", kind: "customer", access: "grace" });
    const deadline = "2026-12-03 07:59:59.000000+00";
    await setSubscription(id, "canceled", "2026-11-11 23:16:28+00", deadline);
    await asService();
    const { rows } = await db.query(
      `select
         (select row_to_json(a) from onzio_private.club_access_at($1, $2::timestamptz) a) as at_deadline,
         (select row_to_json(a) from onzio_private.club_access_at($1, $2::timestamptz - interval '1 microsecond') a) as before,
         (select row_to_json(a) from onzio_private.club_access_at($1, $2::timestamptz + interval '1 microsecond') a) as after`,
      [id, deadline],
    );
    await asOwner();
    const open = { public_site: "open", admin: "edit", reason: "grace", basis: "stored" };
    expect(rows[0]).toEqual({ at_deadline: open, before: open, after: { ...CLOSED_BY_BILLING, basis: "clock" } });
  });

  it("moves the boundary to the latest valid extension and ignores voided or shorter ones", async () => {
    const id = await createClub({ lifecycle: "active", kind: "customer", access: "grace" });
    const paid = "2026-11-11 23:16:28+00";
    const grace = "2026-12-01 23:16:28+00";
    const extended = "2026-12-03 07:59:59.999999+00";
    await setSubscription(id, "past_due", paid, grace);
    await asOwner();
    await db.query(
      `insert into onzio_private.club_grace_extensions (club_id, granted_until, paid_through_at_grant, reason, granted_by) values
         ($1, $2, $3, 'valid', 'ops'),
         ($1, '2026-11-20 00:00:00+00', $3, 'shorter than grace', 'ops'),
         ($1, '2027-01-01 00:00:00+00', '2026-10-11 23:16:28+00', 'granted for an older paid_through', 'ops')`,
      [id, extended, paid],
    );
    const open = { public_site: "open", admin: "edit", reason: "grace", basis: "stored" };
    expect(await accessAt(id, "2026-12-02 00:00:00+00")).toEqual([open]);
    expect(await accessAt(id, extended)).toEqual([open]);
    await asService();
    const after = (await db.query(
      "select row_to_json(a) as r from onzio_private.club_access_at($1, $2::timestamptz + interval '1 microsecond') a",
      [id, extended],
    )).rows[0].r;
    await asOwner();
    expect(after).toEqual({ ...CLOSED_BY_BILLING, basis: "clock" });
  });

  it("ignores a stored 'suspended' on a lapsed club: open through closes_at, closed 1 microsecond later", async () => {
    const id = await createClub({ lifecycle: "active", kind: "customer", access: "suspended" });
    const deadline = "2026-12-03 07:59:59.000000+00";
    await setSubscription(id, "canceled", "2026-11-11 23:16:28+00", deadline);
    await asService();
    const { rows } = await db.query(
      `select
         (select row_to_json(a) from onzio_private.club_access_at($1, $2::timestamptz) a) as at_deadline,
         (select row_to_json(a) from onzio_private.club_access_at($1, $2::timestamptz + interval '1 microsecond') a) as after`,
      [id, deadline],
    );
    await asOwner();
    expect(rows[0]).toEqual({ at_deadline: OPEN_OVER_LATCH, after: { ...CLOSED_BY_BILLING, basis: "clock" } });
    // Not lapsed: a stored 'suspended' never closes the club on its own.
    for (const status of ["active", "trialing", "incomplete", "paused", "null", "none"] as Status[]) {
      await setSubscription(id, status, "2026-11-11 23:16:28+00", deadline);
      expect(await accessAt(id, "2026-12-01 00:00:00+00"), status).toEqual([OPEN_OVER_LATCH_LIVE]);
    }
  });

  it("keeps a non-lapsed customer club with a stored suspended open, and closes the same club with a hold", async () => {
    const id = await createClub({ lifecycle: "active", kind: "customer", access: "suspended" });
    await setSubscription(id, "active", "2026-12-24 00:00:00+00", null);
    expect(await accessAt(id, "2026-12-03 00:00:00+00")).toEqual([OPEN_OVER_LATCH_LIVE]);
    expect(await decision(id)).toEqual([{ public_site: "open", admin: "edit", reason: "live" }]);
    await setHold(id, "operator_suspend");
    expect(await decision(id)).toEqual([CLOSED_BY_HOLD]);
    expect(await basisNow(id)).toBe("hold");
    await setHold(id, null, "Hold lifted");
    expect(await decision(id)).toEqual([{ public_site: "open", admin: "edit", reason: "live" }]);
  });
});

describe("today's incident end to end: canceled, latch grace, grace in the past", () => {
  it("closes the public site, RLS, telemetry and editing before the cron runs", async () => {
    const control = await createClub({ lifecycle: "active", kind: "customer", access: "live", member: true, domain: true });
    await project(control, {
      ...stripeIds(), status: "canceled", paidThrough: new Date(Date.now() - 10 * DAY), graceEndsAt: new Date(Date.now() + 10 * DAY), access: "grace",
    });
    await publishDocument(control);

    const { id } = await clockClosedClub({ member: true, domain: true });
    await publishDocument(id);

    // The cron is not the gate: with no cron run the cache is still 'grace' and
    // the decider closes the club by the clock alone. (The cron now always
    // converges the cache; p_suspension_enabled is ignored.)
    expect(await stored(id)).toBe("grace");

    expect(await decision(id)).toEqual([CLOSED_BY_BILLING]);
    expect(await basisNow(id)).toBe("clock");

    await asAnon();
    expect((await db.query("select * from onzio.club_public_access($1)", [id])).rows).toEqual([
      { public_site: "closed", indexable: false, billing_locked: true },
    ]);
    expect((await db.query("select onzio.get_club_runtime_access($1) as v", [id])).rows[0].v).toBe("suspended");
    expect((await db.query("select id from onzio.clubs where id = $1", [id])).rowCount).toBe(0);
    expect((await db.query("select club_id from onzio.club_domains where club_id = $1", [id])).rowCount).toBe(0);
    expect((await db.query("select id from onzio.presentation_documents where club_id = $1", [id])).rowCount).toBe(0);
    // The control club, in grace and before its deadline, is still public.
    expect((await db.query("select * from onzio.club_public_access($1)", [control])).rows).toEqual([
      { public_site: "open", indexable: false, billing_locked: false },
    ]);
    expect((await db.query("select onzio.get_club_runtime_access($1) as v", [control])).rows[0].v).toBe("grace");
    expect((await db.query("select id from onzio.clubs where id = $1", [control])).rowCount).toBe(1);
    expect((await db.query("select id from onzio.presentation_documents where club_id = $1", [control])).rowCount).toBe(1);

    await asOwner();
    expect((await db.query("select onzio_private.is_publicly_accessible($1) as v", [id])).rows[0].v).toBe(false);
    expect((await db.query("select onzio_private.is_publicly_accessible($1) as v", [control])).rows[0].v).toBe(true);

    expect(await recordView(id)).toBe("not_public");
    expect(await recordView(control)).toBe("recorded");

    await asMember(USER_IDS.ownerAal2);
    expect((await db.query("select onzio_private.can_mutate_content($1) as v", [id])).rows[0].v).toBe(false);
    expect((await db.query("select onzio_private.can_mutate_content($1) as v", [control])).rows[0].v).toBe(true);
    // A fresh owner still reaches the billing surface.
    expect((await db.query("select * from onzio.club_access($1)", [id])).rows).toEqual([CLOSED_BY_BILLING]);

    await asService();
    expect((await db.query("select * from onzio.club_access($1)", [id])).rows).toEqual([CLOSED_BY_BILLING]);

    await asMember(USER_IDS.unaffiliated);
    expect((await db.query("select * from onzio.club_access($1)", [id])).rows).toEqual([]);

    await asMember(USER_IDS.ownerAal2, 1);
    expect((await db.query("select * from onzio.club_access($1)", [id])).rows).toEqual([]);
    await asOwner();
  });

  it("closes every lapsed status the same way", async () => {
    for (const status of ["past_due", "canceled", "unpaid", "incomplete_expired"]) {
      const { id } = await clockClosedClub({ status });
      expect(await basisNow(id), status).toBe("clock");
    }
  });
});

describe("Stripe projection composed with the clock", () => {
  it("keeps a past-grace club closed after a late, not-stale lapsed webhook that writes grace", async () => {
    const { id, who, paidThrough } = await clockClosedClub();
    await project(id, { ...who, status: "past_due", paidThrough, graceEndsAt: new Date(Date.now() - 2 * DAY), access: "grace" });
    expect(await stored(id)).toBe("grace");
    expect(await decision(id)).toEqual([CLOSED_BY_BILLING]);
    await project(id, { ...who, status: "canceled", paidThrough, graceEndsAt: new Date(Date.now() - DAY), access: "grace" });
    expect(await decision(id)).toEqual([CLOSED_BY_BILLING]);
    expect(await basisNow(id)).toBe("clock");
  });

  it("rejects stale and duplicate events and changes nothing", async () => {
    const { id, who } = await clockClosedClub();
    const before = await subscription(id);
    const latch = await stored(id);
    const auditBefore = (await auditRows(id, "billing_subscription_fact_changed")).length;

    const stale = await projectRaw(id, {
      ...who, status: "active", paidThrough: new Date(Date.now() + 30 * DAY), graceEndsAt: null, access: "live",
      createdAt: new Date(Date.parse("2026-01-01T00:00:00Z")),
    });
    expect(stale).toMatchObject({ action: "rejected", code: "STALE_EVENT" });

    const duplicate = await projectRaw(id, {
      ...who, status: "active", paidThrough: new Date(Date.now() + 30 * DAY), graceEndsAt: null, access: "live",
      eventId: before.last_applied_stripe_event_id,
    });
    expect(duplicate).toMatchObject({ action: "rejected", code: "DUPLICATE_EVENT" });

    expect(await subscription(id)).toEqual(before);
    expect(await stored(id)).toBe(latch);
    expect((await auditRows(id, "billing_subscription_fact_changed")).length).toBe(auditBefore);
    expect(await decision(id)).toEqual([CLOSED_BY_BILLING]);
  });

  it("reopens on a real payment at the next call, with no cron (canceled reactivated on the same ids)", async () => {
    const { id, who } = await clockClosedClub();
    await project(id, { ...who, status: "active", paidThrough: new Date(Date.now() + 30 * DAY), graceEndsAt: null, access: "live" });
    expect(await decision(id)).toEqual([{ public_site: "open", admin: "edit", reason: "live" }]);
    expect(await basisNow(id)).toBe("stored");
  });

  it("reopens past_due-then-paid, including after the cron latched it suspended", async () => {
    const { id, who } = await clockClosedClub({ status: "past_due" });
    await lifecycleRun(new Date(), true);
    expect(await stored(id)).toBe("suspended");
    expect(await decision(id)).toEqual([CLOSED_BY_BILLING]);
    // Lapsed: the clock decides, the latch is only a cache.
    expect(await basisNow(id)).toBe("clock");
    await project(id, { ...who, status: "active", paidThrough: new Date(Date.now() + 30 * DAY), graceEndsAt: null, access: "live" });
    expect(await stored(id)).toBe("live");
    expect(await decision(id)).toEqual([{ public_site: "open", admin: "edit", reason: "live" }]);
  });

  it("documents today's behavior: a canceled club cannot resubscribe with a new Stripe subscription or customer", async () => {
    // Decision: operator-assisted reactivation only. A brand-new checkout's
    // projection is rejected and the club stays closed.
    const { id, who } = await clockClosedClub();
    const before = await subscription(id);
    const newSubscription = await projectRaw(id, {
      customerId: who.customerId, subscriptionId: `sub_${randomUUID()}`,
      status: "active", paidThrough: new Date(Date.now() + 30 * DAY), graceEndsAt: null, access: "live",
    });
    expect(newSubscription).toMatchObject({ action: "rejected", code: "SUBSCRIPTION_MISMATCH" });
    const newCustomer = await projectRaw(id, {
      ...stripeIds(), status: "active", paidThrough: new Date(Date.now() + 30 * DAY), graceEndsAt: null, access: "live",
    });
    expect(newCustomer).toMatchObject({ action: "rejected", code: "CUSTOMER_MISMATCH" });
    expect(await subscription(id)).toEqual(before);
    expect(await stored(id)).toBe("grace");
    expect(await decision(id)).toEqual([CLOSED_BY_BILLING]);
  });
});

describe("extend_club_grace", () => {
  it("reopens a clock-closed club latched suspended, resets the latch and audits old and new", async () => {
    const { id, paidThrough, graceEndsAt } = await clockClosedClub({ member: true });
    await asOwner();
    await db.query("update onzio.clubs set time_zone = 'America/Chicago' where id = $1", [id]);
    await lifecycleRun(new Date(), true);
    expect(await stored(id)).toBe("suspended");
    const subscriptionBefore = await subscription(id);

    const until = new Date(Date.now() + 3 * DAY);
    const result = await extend(id, until);
    expect(result).toMatchObject({
      action: "extended",
      club_id: id,
      granted_by: "ops@onzio.test",
      reason: "Owner confirmed payment by phone",
      previous_public_access: "suspended",
      latch_reset: true,
      subscription_status: "canceled",
      club_time_zone: "America/Chicago",
    });
    expect(Date.parse(result.old_effective_deadline)).toBe(graceEndsAt.getTime());
    expect(Date.parse(result.new_effective_deadline)).toBe(until.getTime());
    expect(Date.parse(result.granted_until)).toBe(until.getTime());
    expect(Date.parse(result.paid_through_at_grant)).toBe(paidThrough.getTime());
    await asOwner();
    const echo = (await db.query(
      `select to_char($1::timestamptz at time zone 'America/Chicago', 'YYYY-MM-DD"T"HH24:MI:SS.US') as chicago,
              to_char($1::timestamptz at time zone 'America/Los_Angeles', 'YYYY-MM-DD"T"HH24:MI:SS.US') as la`,
      [until],
    )).rows[0];
    expect(result.granted_until_club_time).toBe(echo.chicago);
    expect(result.granted_until_los_angeles).toBe(echo.la);

    expect(await stored(id)).toBe("grace");
    expect(await decision(id)).toEqual([{ public_site: "open", admin: "edit", reason: "grace" }]);
    expect(await basisNow(id)).toBe("stored");
    await asAnon();
    expect((await db.query("select public_site from onzio.club_public_access($1)", [id])).rows).toEqual([{ public_site: "open" }]);
    await asMember(USER_IDS.ownerAal2);
    expect((await db.query("select onzio_private.can_mutate_content($1) as v", [id])).rows[0].v).toBe(true);
    await asOwner();

    // grace_ends_at stays Stripe's number.
    expect(await subscription(id)).toEqual(subscriptionBefore);
    const audit = await auditRows(id, "billing_grace_extended");
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ actor_type: "operator", resource_type: "club_subscription", resource_id: id });
    const { action, audit_event_id: auditEventId, ...auditedFacts } = result;
    expect(action).toBe("extended");
    expect(typeof auditEventId).toBe("number");
    expect(audit[0].payload).toEqual(auditedFacts);
    const rows = (await db.query(
      "select granted_until, paid_through_at_grant, reason, granted_by from onzio_private.club_grace_extensions where club_id = $1",
      [id],
    )).rows;
    expect(rows).toEqual([{ granted_until: until, paid_through_at_grant: paidThrough, reason: "Owner confirmed payment by phone", granted_by: "ops@onzio.test" }]);
  });

  it("opens a grace-latched clock-closed club without a latch reset", async () => {
    const { id } = await clockClosedClub();
    const result = await extend(id, new Date(Date.now() + DAY));
    expect(result).toMatchObject({ previous_public_access: "grace", latch_reset: false });
    expect(await decision(id)).toEqual([{ public_site: "open", admin: "edit", reason: "grace" }]);
  });

  it("is voided by a new paid_through", async () => {
    const { id, who, paidThrough } = await clockClosedClub({ status: "past_due" });
    await extend(id, new Date(Date.now() + 5 * DAY));
    expect(await decision(id)).toEqual([{ public_site: "open", admin: "edit", reason: "grace" }]);
    // A payment moved paid_through, then the club lapsed again; the old extension no longer counts.
    await project(id, {
      ...who, status: "past_due", paidThrough: new Date(paidThrough.getTime() + DAY), graceEndsAt: new Date(Date.now() - DAY / 2), access: "grace",
    });
    expect(await decision(id)).toEqual([CLOSED_BY_BILLING]);
    expect(await basisNow(id)).toBe("clock");
    await asOwner();
    expect((await db.query("select count(*)::int as n from onzio_private.club_grace_extensions where club_id = $1", [id])).rows[0].n).toBe(1);
  });

  it("survives a later webhook that rewrites grace_ends_at shorter and latches suspended", async () => {
    const { id, who, paidThrough } = await clockClosedClub();
    await extend(id, new Date(Date.now() + 5 * DAY));
    const shorter = new Date(Date.now() - 10 * DAY);
    // Past grace the real route always sends 'suspended' (see the M1 repro below).
    await project(id, { ...who, status: "canceled", paidThrough, graceEndsAt: shorter, access: "suspended" });
    expect((await subscription(id)).grace_ends_at).toEqual(shorter);
    expect(await stored(id)).toBe("suspended");
    expect(await decision(id)).toEqual([{ public_site: "open", admin: "edit", reason: "grace" }]);
    expect(await basisNow(id)).toBe("clock_open");
  });

  it("refuses non-lapsed, missing-subscription, demo, test, onboarding, archived and unknown clubs", async () => {
    const until = new Date(Date.now() + DAY);
    const active = await createClub({ lifecycle: "active", kind: "customer", access: "live" });
    await setSubscription(active, "active", iso(Date.now() + 30 * DAY), null);
    await expectFailure(() => extend(active, until), /SUBSCRIPTION_NOT_LAPSED/, "55000");
    for (const status of ["trialing", "incomplete", "paused", "null"] as Status[]) {
      await setSubscription(active, status, iso(Date.now() - 30 * DAY), iso(Date.now() - DAY));
      await expectFailure(() => extend(active, until), /SUBSCRIPTION_NOT_LAPSED/, "55000");
    }
    const noRow = await createClub({ lifecycle: "active", kind: "customer", access: "live" });
    await expectFailure(() => extend(noRow, until), /SUBSCRIPTION_NOT_LAPSED/, "55000");

    for (const kind of ["demo", "test"] as Kind[]) {
      const id = await createClub({ lifecycle: "active", kind, access: "live" });
      await setSubscription(id, "canceled", iso(Date.now() - 30 * DAY), iso(Date.now() - DAY));
      await expectFailure(() => extend(id, until), /CLUB_NOT_BILLABLE/, "55000");
    }
    const onboarding = await createClub({ lifecycle: "onboarding", kind: "customer", access: "preview" });
    await setSubscription(onboarding, "canceled", iso(Date.now() - 30 * DAY), iso(Date.now() - DAY));
    await expectFailure(() => extend(onboarding, until), /CLUB_NOT_BILLABLE/, "55000");
    const archived = await createClub({ lifecycle: "archived", kind: "customer", access: "suspended" });
    await setSubscription(archived, "canceled", iso(Date.now() - 30 * DAY), iso(Date.now() - DAY));
    await expectFailure(() => extend(archived, until), /CLUB_NOT_BILLABLE/, "55000");
    await expectFailure(() => extend(randomUUID(), until), /CLUB_NOT_FOUND/, "P0002");

    await asOwner();
    const ids = [active, noRow, onboarding, archived];
    expect((await db.query("select count(*)::int as n from onzio_private.club_grace_extensions where club_id = any($1::uuid[])", [ids])).rows[0].n).toBe(0);
    expect((await db.query("select count(*)::int as n from onzio.audit_events where club_id = any($1::uuid[]) and operation = 'billing_grace_extended'", [ids])).rows[0].n).toBe(0);
  });

  it("refuses a past, current or null p_until and a blank reason or grantor", async () => {
    const { id } = await clockClosedClub();
    await expectFailure(() => extend(id, new Date(Date.now() - DAY)), /GRACE_UNTIL_INVALID/, "22023");
    await expectFailure(async () => {
      await asService();
      await db.query("select onzio_private.extend_club_grace($1, now(), 'r', 'g')", [id]);
    }, /GRACE_UNTIL_INVALID/, "22023");
    await expectFailure(() => extend(id, null), /GRACE_UNTIL_INVALID/, "22023");
    await expectFailure(() => extend(id, new Date(Date.now() + DAY), "   "), /GRACE_REASON_REQUIRED/, "22023");
    await expectFailure(() => extend(id, new Date(Date.now() + DAY), "reason", ""), /GRACE_GRANTED_BY_REQUIRED/, "22023");
    expect(await decision(id)).toEqual([CLOSED_BY_BILLING]);
    expect(await auditRows(id, "billing_grace_extended")).toEqual([]);
  });

  it("refuses anon and authenticated callers, and any caller whose JWT role is not service_role", async () => {
    const { id } = await clockClosedClub({ member: true });
    const until = new Date(Date.now() + DAY);
    const call = () => db.query("select onzio_private.extend_club_grace($1, $2, 'r', 'g')", [id, until]);
    await expectFailure(async () => { await asAnon(); await call(); }, /permission denied/, "42501");
    await expectFailure(async () => { await asMember(USER_IDS.ownerAal2); await call(); }, /permission denied/, "42501");
    // The table owner can execute, but the body still requires the service_role JWT role.
    await expectFailure(async () => {
      await asOwner();
      await db.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ role: "authenticated", sub: USER_IDS.ownerAal2 })]);
      await call();
    }, /service role required/, "42501");
    await expectFailure(async () => {
      await asOwner();
      await db.query("select set_config('request.jwt.claims', '', true)");
      await call();
    }, /service role required/, "42501");
    expect(await decision(id)).toEqual([CLOSED_BY_BILLING]);
  });
});

// p_public_access exactly as app/api/stripe/webhook/route.ts computes it:
// resolveSubscriptionAccess over the projection's facts at delivery time, with
// grace_ends_at = paid_through + 20 days as lib/stripe-event-routing.ts writes it.
function routeGraceEndsAt(paidThrough: Date): Date {
  return new Date(paidThrough.getTime() + STRIPE_GRACE_PERIOD_MS);
}
function routeAccess(status: string, paidThrough: Date): PublicAccess {
  return resolveSubscriptionAccess(
    { status, paidThrough: paidThrough.toISOString(), graceEndsAt: routeGraceEndsAt(paidThrough).toISOString() },
    new Date(),
  ).publicAccess as PublicAccess;
}

async function setHold(
  clubId: string,
  hold: string | null,
  reason = "Owner asked us to take the site down",
  actor = "ops@onzio.test",
) {
  await asService();
  const result = await db.query("select onzio_private.set_club_operator_hold($1::uuid, $2::text, $3::text, $4::text) as data", [
    clubId, hold, reason, actor,
  ]);
  await asOwner();
  return result.rows[0].data;
}

async function holdRows(clubId: string) {
  await asOwner();
  return (await db.query(
    "select kind, reason, held_at, held_by from onzio_private.club_operator_holds where club_id = $1",
    [clubId],
  )).rows;
}

async function accessAtPlusMicro(id: string, at: string | Date): Promise<At> {
  await asService();
  const row = (await db.query(
    "select row_to_json(a) as r from onzio_private.club_access_at($1, $2::timestamptz + interval '1 microsecond') a",
    [id, at],
  )).rows[0].r;
  await asOwner();
  return row;
}

// Canceled 30 days ago, Stripe grace (paid_through + 20 days) ended 10 days ago,
// every projection carrying the access value the real route computes; then an
// operator extension 5 days out.
async function extendedCanceledClub() {
  const id = await createClub({ lifecycle: "active", kind: "customer", access: "live", member: true, domain: true });
  const who = stripeIds();
  const paidThrough = new Date(Date.now() - 30 * DAY);
  const graceEndsAt = routeGraceEndsAt(paidThrough);
  const access = routeAccess("canceled", paidThrough);
  expect(access).toBe("suspended");
  await project(id, { ...who, status: "canceled", paidThrough, graceEndsAt, access });
  expect(await decision(id)).toEqual([CLOSED_BY_BILLING]);
  const until = new Date(Date.now() + 5 * DAY);
  await extend(id, until);
  expect(await stored(id)).toBe("grace");
  expect(await decision(id)).toEqual([{ public_site: "open", admin: "edit", reason: "grace" }]);
  return { id, who, paidThrough, graceEndsAt, until };
}

async function expectOpenOverLatch(id: string) {
  expect(await stored(id)).toBe("suspended");
  expect(await decision(id)).toEqual([{ public_site: "open", admin: "edit", reason: "grace" }]);
  expect(await basisNow(id)).toBe("clock_open");
  await asAnon();
  expect((await db.query("select * from onzio.club_public_access($1)", [id])).rows).toEqual([
    { public_site: "open", indexable: false, billing_locked: false },
  ]);
  expect((await db.query("select onzio.get_club_runtime_access($1) as v", [id])).rows[0].v).toBe("grace");
  expect((await db.query("select id from onzio.clubs where id = $1", [id])).rowCount).toBe(1);
  await asMember(USER_IDS.ownerAal2);
  expect((await db.query("select onzio_private.can_mutate_content($1) as v", [id])).rows[0].v).toBe(true);
  await asOwner();
}

describe("M1: a grace extension survives the real webhook and the cron", () => {
  it("stays open after a not-stale webhook that sends what the route computes past grace ('suspended')", async () => {
    const { id, who, paidThrough, graceEndsAt } = await extendedCanceledClub();
    // Stripe dunning keeps sending events for the same subscription after day 20.
    const access = routeAccess("canceled", paidThrough);
    expect(access).toBe("suspended");
    const applied = await projectRaw(id, { ...who, status: "canceled", paidThrough, graceEndsAt, access });
    expect(applied.action).toBe("applied");
    await expectOpenOverLatch(id);
    // And unpaid, the other dunning end state.
    await project(id, { ...who, status: "unpaid", paidThrough, graceEndsAt, access: routeAccess("unpaid", paidThrough) });
    await expectOpenOverLatch(id);
  });

  it("stays open after run_billing_lifecycle(now(), true, false), and closes 1 microsecond after granted_until", async () => {
    const { id, until } = await extendedCanceledClub();
    await asService();
    await db.query("select onzio.run_billing_lifecycle(now(), true, false)");
    await asOwner();
    // The cron converges the cache to the decider, which keeps an extended
    // club open, so it leaves the 'grace' cache alone and writes no latch.
    expect(await auditRows(id, "billing_suspended")).toEqual([]);
    expect(await stored(id)).toBe("grace");
    expect(await decision(id)).toEqual([{ public_site: "open", admin: "edit", reason: "grace" }]);
    expect(await basisNow(id)).toBe("stored");
    expect(await accessAt(id, until.toISOString())).toEqual([{ ...OPEN_OVER_LATCH, basis: "stored" }]);
    expect(await accessAtPlusMicro(id, until)).toEqual({ ...CLOSED_BY_BILLING, basis: "clock" });
  });
});

describe("operator hold", () => {
  it("closes a held club over a valid extension and makes extend_club_grace refuse", async () => {
    const { id } = await extendedCanceledClub();
    const result = await setHold(id, "operator_suspend");
    expect(result).toMatchObject({ action: "set", club_id: id, old: null, new: { kind: "operator_suspend", held_by: "ops@onzio.test" } });

    expect(await decision(id)).toEqual([CLOSED_BY_HOLD]);
    expect(await basisNow(id)).toBe("hold");
    expect(await accessAt(id, iso(Date.now() + DAY))).toEqual([{ ...CLOSED_BY_HOLD, basis: "hold" }]);
    await asAnon();
    expect((await db.query("select * from onzio.club_public_access($1)", [id])).rows).toEqual([
      { public_site: "closed", indexable: false, billing_locked: true },
    ]);
    expect((await db.query("select onzio.get_club_runtime_access($1) as v", [id])).rows[0].v).toBe("suspended");
    expect((await db.query("select id from onzio.clubs where id = $1", [id])).rowCount).toBe(0);
    await asOwner();
    expect((await db.query("select onzio_private.is_publicly_accessible($1) as v", [id])).rows[0].v).toBe(false);
    expect(await recordView(id)).toBe("not_public");
    await asMember(USER_IDS.ownerAal2);
    expect((await db.query("select onzio_private.can_mutate_content($1) as v", [id])).rows[0].v).toBe(false);
    // The owner still reaches billing.
    expect((await db.query("select * from onzio.club_access($1)", [id])).rows).toEqual([CLOSED_BY_HOLD]);
    await asOwner();

    await expectFailure(() => extend(id, new Date(Date.now() + 10 * DAY)), /CLUB_OPERATOR_HELD/, "55000");
    expect((await db.query("select count(*)::int as n from onzio_private.club_grace_extensions where club_id = $1", [id])).rows[0].n).toBe(1);
    expect(await auditRows(id, "billing_grace_extended")).toHaveLength(1);
  });

  it("hands a lapsed club back to the clock when cleared: closed past grace, open in grace", async () => {
    const { id: past } = await clockClosedClub();
    await setHold(past, "operator_suspend");
    expect(await decision(past)).toEqual([CLOSED_BY_HOLD]);
    expect(await setHold(past, null, "Hold lifted")).toMatchObject({ action: "cleared", new: null });
    expect(await holdRows(past)).toEqual([]);
    expect(await decision(past)).toEqual([CLOSED_BY_BILLING]);
    expect(await basisNow(past)).toBe("clock");

    const inGrace = await createClub({ lifecycle: "active", kind: "customer", access: "live" });
    await project(inGrace, {
      ...stripeIds(), status: "canceled", paidThrough: new Date(Date.now() - 5 * DAY), graceEndsAt: new Date(Date.now() + 15 * DAY), access: "grace",
    });
    await setHold(inGrace, "operator_suspend");
    expect(await decision(inGrace)).toEqual([CLOSED_BY_HOLD]);
    await setHold(inGrace, null, "Hold lifted");
    expect(await decision(inGrace)).toEqual([{ public_site: "open", admin: "edit", reason: "grace" }]);
    expect(await basisNow(inGrace)).toBe("stored");

    // A paying club (not lapsed) is closed by a hold too, and reopens when cleared.
    const paying = await createClub({ lifecycle: "active", kind: "customer", access: "live" });
    await project(paying, { ...stripeIds(), status: "active", paidThrough: new Date(Date.now() + 30 * DAY), graceEndsAt: null, access: "live" });
    await setHold(paying, "operator_suspend");
    expect(await decision(paying)).toEqual([CLOSED_BY_HOLD]);
    await setHold(paying, null, "Hold lifted");
    expect(await decision(paying)).toEqual([{ public_site: "open", admin: "edit", reason: "live" }]);
  });

  it("is never changed by the Stripe projection, the cron or an extension attempt", async () => {
    const { id, who, paidThrough } = await clockClosedClub();
    await setHold(id, "operator_suspend");
    const before = await holdRows(id);
    expect(before).toHaveLength(1);

    await project(id, { ...who, status: "canceled", paidThrough, graceEndsAt: routeGraceEndsAt(paidThrough), access: routeAccess("canceled", paidThrough) });
    await lifecycleRun(new Date(), true);
    expect(await stored(id)).toBe("suspended");
    await expectFailure(() => extend(id, new Date(Date.now() + DAY)), /CLUB_OPERATOR_HELD/, "55000");
    // Even a real payment: the latch goes live, the hold still closes.
    await project(id, { ...who, status: "active", paidThrough: new Date(Date.now() + 30 * DAY), graceEndsAt: null, access: "live" });
    expect(await stored(id)).toBe("live");

    expect(await holdRows(id)).toEqual(before);
    expect(await decision(id)).toEqual([CLOSED_BY_HOLD]);
    expect(await auditRows(id, "club_operator_hold_set")).toHaveLength(1);
    expect(await auditRows(id, "club_operator_hold_cleared")).toHaveLength(0);
  });
});

describe("set_club_operator_hold", () => {
  it("audits old and new on set and clear, and is a no-op when nothing changes", async () => {
    const id = await createClub({ lifecycle: "active", kind: "customer", access: "live" });
    const set = await setHold(id, "operator_suspend", "  Chargeback dispute  ", "  ops@onzio.test ");
    const rows = await holdRows(id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: "operator_suspend", reason: "Chargeback dispute", held_by: "ops@onzio.test" });
    expect(set).toMatchObject({ action: "set", old: null, new: { kind: "operator_suspend", reason: "Chargeback dispute", held_by: "ops@onzio.test" } });
    expect(Math.abs(Date.parse(set.new.held_at) - rows[0].held_at.getTime())).toBeLessThan(1);

    let audit = await auditRows(id, "club_operator_hold_set");
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ actor_type: "operator", resource_type: "club_operator_hold", resource_id: id });
    expect(audit[0].payload).toEqual({ old: null, new: set.new, reason: "Chargeback dispute", actor: "ops@onzio.test" });
    expect(typeof set.audit_event_id).toBe("number");

    // Same hold again: unchanged, no audit row, held_at kept.
    expect(await setHold(id, "operator_suspend", "again", "someone-else")).toMatchObject({ action: "unchanged", hold: { kind: "operator_suspend", reason: "Chargeback dispute" } });
    expect(await holdRows(id)).toEqual(rows);
    expect(await auditRows(id, "club_operator_hold_set")).toHaveLength(1);

    const cleared = await setHold(id, null, "Dispute won", "lead@onzio.test");
    expect(cleared).toMatchObject({ action: "cleared", old: set.new, new: null });
    expect(await holdRows(id)).toEqual([]);
    audit = await auditRows(id, "club_operator_hold_cleared");
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ actor_type: "operator", resource_type: "club_operator_hold", resource_id: id });
    expect(audit[0].payload).toEqual({ old: set.new, new: null, reason: "Dispute won", actor: "lead@onzio.test" });

    // Clearing again: unchanged, no audit row.
    expect(await setHold(id, null, "again")).toMatchObject({ action: "unchanged", hold: null });
    expect(await auditRows(id, "club_operator_hold_cleared")).toHaveLength(1);
  });

  it("rejects invalid values, unknown clubs and clubs a hold cannot apply to", async () => {
    const id = await createClub({ lifecycle: "active", kind: "customer", access: "live" });
    for (const bad of ["suspended", "", "OPERATOR_SUSPEND", "preview"]) {
      await expectFailure(() => setHold(id, bad), /OPERATOR_HOLD_INVALID/, "22023");
    }
    await expectFailure(() => setHold(id, "operator_suspend", "  "), /OPERATOR_HOLD_REASON_REQUIRED/, "22023");
    await expectFailure(() => setHold(id, null, ""), /OPERATOR_HOLD_REASON_REQUIRED/, "22023");
    await expectFailure(() => setHold(id, "operator_suspend", "reason", ""), /OPERATOR_HOLD_ACTOR_REQUIRED/, "22023");
    await expectFailure(() => setHold(randomUUID(), "operator_suspend"), /CLUB_NOT_FOUND/, "P0002");
    await expectFailure(async () => {
      await asService();
      await db.query("select onzio_private.set_club_operator_hold(null, 'operator_suspend', 'r', 'a')");
    }, /CLUB_NOT_FOUND/, "P0002");
    for (const kind of ["demo", "test"] as Kind[]) {
      const other = await createClub({ lifecycle: "active", kind, access: "live" });
      await expectFailure(() => setHold(other, "operator_suspend"), /CLUB_NOT_HOLDABLE/, "55000");
    }
    const archived = await createClub({ lifecycle: "archived", kind: "customer", access: "suspended" });
    await expectFailure(() => setHold(archived, "operator_suspend"), /CLUB_NOT_HOLDABLE/, "55000");
    expect(await holdRows(id)).toEqual([]);
    expect(await auditRows(id, "club_operator_hold_set")).toEqual([]);

    // The table itself rejects an unknown kind or a blank reason or actor.
    await expectFailure(() => db.query("insert into onzio_private.club_operator_holds (club_id, kind, reason, held_by) values ($1, 'other', 'r', 'a')", [id]), /check constraint/, "23514");
    await expectFailure(() => db.query("insert into onzio_private.club_operator_holds (club_id, kind, reason, held_by) values ($1, 'operator_suspend', ' ', 'a')", [id]), /check constraint/, "23514");
    await expectFailure(() => db.query("insert into onzio_private.club_operator_holds (club_id, kind, reason, held_by) values ($1, 'operator_suspend', 'r', '')", [id]), /check constraint/, "23514");
  });

  it("is service_role only, and its table is invisible to anon and authenticated", async () => {
    const id = await createClub({ lifecycle: "active", kind: "customer", access: "live", member: true });
    const call = () => db.query("select onzio_private.set_club_operator_hold($1, 'operator_suspend', 'r', 'g')", [id]);
    await expectFailure(async () => { await asAnon(); await call(); }, /permission denied/, "42501");
    await expectFailure(async () => { await asMember(USER_IDS.ownerAal2); await call(); }, /permission denied/, "42501");
    await expectFailure(async () => {
      await asOwner();
      await db.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ role: "authenticated", sub: USER_IDS.ownerAal2 })]);
      await call();
    }, /service role required/, "42501");
    await expectFailure(async () => {
      await asOwner();
      await db.query("select set_config('request.jwt.claims', '', true)");
      await call();
    }, /service role required/, "42501");
    expect(await holdRows(id)).toEqual([]);

    await setHold(id, "operator_suspend");
    await expectFailure(async () => { await asAnon(); await db.query("select * from onzio_private.club_operator_holds"); }, /permission denied/, "42501");
    await expectFailure(async () => { await asMember(USER_IDS.ownerAal2); await db.query("select * from onzio_private.club_operator_holds"); }, /permission denied/, "42501");
    await expectFailure(async () => { await asService(); await db.query("delete from onzio_private.club_operator_holds where club_id = $1", [id]); }, /permission denied/, "42501");
    await expectFailure(async () => { await asService(); await db.query("update onzio_private.club_operator_holds set reason = 'x' where club_id = $1", [id]); }, /permission denied/, "42501");
    await asService();
    expect((await db.query("select count(*)::int as n from onzio_private.club_operator_holds where club_id = $1", [id])).rows[0].n).toBe(1);
    await asOwner();
    expect((await db.query("select relrowsecurity from pg_class where oid = 'onzio_private.club_operator_holds'::regclass")).rows).toEqual([{ relrowsecurity: true }]);
    expect((await db.query("select count(*)::int as n from pg_policies where schemaname = 'onzio_private' and tablename = 'club_operator_holds'")).rows[0].n).toBe(0);
    for (const role of ["anon", "authenticated"]) {
      for (const privilege of ["SELECT", "INSERT", "UPDATE", "DELETE", "TRUNCATE", "REFERENCES", "TRIGGER"]) {
        expect((await db.query("select has_table_privilege($1, 'onzio_private.club_operator_holds', $2) as ok", [role, privilege])).rows[0].ok, `${role} ${privilege}`).toBe(false);
      }
    }
    for (const [privilege, ok] of [["SELECT", true], ["INSERT", false], ["UPDATE", false], ["DELETE", false], ["TRUNCATE", false]] as const) {
      expect((await db.query("select has_table_privilege('service_role', 'onzio_private.club_operator_holds', $1) as ok", [privilege])).rows[0].ok, `service_role ${privilege}`).toBe(ok);
    }
  });

  it("lets the club delete cascade the hold (the archived-club hard purge path)", async () => {
    const id = await createClub({ lifecycle: "active", kind: "customer", access: "live" });
    await setHold(id, "operator_suspend");
    await asOwner();
    await db.query("delete from onzio.clubs where id = $1", [id]);
    expect(await holdRows(id)).toEqual([]);
  });
});

describe("Diverse City backfill (migration section 8)", () => {
  const DIVERSE_CITY = "d7a41762-5158-496e-b415-c83c01ab5c70";
  const REASON = "manual takedown after extended grace (dec 2 11:59pm pt); see audit_events id 1626";
  const MIGRATION = "supabase/migrations/20261203140000_grace_by_clock_decider.sql";

  // The exact DO block the migration ran, read from the migration file.
  function backfillSql(): string {
    const text = readFileSync(MIGRATION, "utf8");
    const start = text.indexOf("-- >>> diverse-city-hold-backfill");
    const end = text.indexOf("-- <<< diverse-city-hold-backfill");
    expect(start, "backfill start marker").toBeGreaterThan(-1);
    expect(end, "backfill end marker").toBeGreaterThan(start);
    const sql = text.slice(start, end);
    expect(sql).toContain(DIVERSE_CITY);
    expect(sql).toMatch(/do \$backfill\$/);
    return sql;
  }

  it("does nothing without the club, then holds it once, audited, and is idempotent", async () => {
    const sql = backfillSql();
    await asOwner();
    expect((await db.query("select count(*)::int as n from onzio.clubs where id = $1", [DIVERSE_CITY])).rows[0].n, "the test database must not hold the production club").toBe(0);
    const auditBefore = (await db.query("select count(*)::int as n from onzio.audit_events where operation = 'club_operator_hold_set'")).rows[0].n;
    await db.query(sql);
    expect((await db.query("select count(*)::int as n from onzio_private.club_operator_holds where club_id = $1", [DIVERSE_CITY])).rows[0].n).toBe(0);
    expect((await db.query("select count(*)::int as n from onzio.audit_events where operation = 'club_operator_hold_set'")).rows[0].n).toBe(auditBefore);

    // Prod's shape on Dec 3: customer, active, latch suspended by the takedown, canceled.
    await createClub({ id: DIVERSE_CITY, lifecycle: "active", kind: "customer", access: "suspended", member: true });
    await setSubscription(DIVERSE_CITY, "canceled", "2026-11-11 23:16:28+00", "2026-12-03 07:59:59+00");
    await asOwner();
    await db.query(sql);

    const rows = await holdRows(DIVERSE_CITY);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: "operator_suspend", reason: REASON, held_by: "migration:20261203140000" });
    const audit = await auditRows(DIVERSE_CITY, "club_operator_hold_set");
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ actor_type: "migration", resource_type: "club_operator_hold", resource_id: DIVERSE_CITY });
    expect(audit[0].payload).toMatchObject({
      old: null,
      new: { kind: "operator_suspend", reason: REASON, held_by: "migration:20261203140000" },
      reason: REASON,
      actor: "migration:20261203140000",
      note: "backfill of audit_events 1626",
    });
    expect(Math.abs(Date.parse(audit[0].payload.new.held_at) - rows[0].held_at.getTime())).toBeLessThan(1);

    expect(await decision(DIVERSE_CITY)).toEqual([CLOSED_BY_HOLD]);
    expect(await basisNow(DIVERSE_CITY)).toBe("hold");
    await asAnon();
    expect((await db.query("select public_site from onzio.club_public_access($1)", [DIVERSE_CITY])).rows).toEqual([{ public_site: "closed" }]);
    await asOwner();
    await expectFailure(() => extend(DIVERSE_CITY, new Date(Date.now() + 5 * DAY)), /CLUB_OPERATOR_HELD/, "55000");

    // Re-run: nothing changes.
    await asOwner();
    await db.query(sql);
    expect(await holdRows(DIVERSE_CITY)).toEqual(rows);
    expect(await auditRows(DIVERSE_CITY, "club_operator_hold_set")).toHaveLength(1);
  });
});

describe("onzio_private.club_grace_extensions", () => {
  async function seededExtension() {
    const id = await createClub({ lifecycle: "active", kind: "customer", access: "grace" });
    await asOwner();
    await db.query(
      "insert into onzio_private.club_grace_extensions (club_id, granted_until, reason, granted_by) values ($1, now() + interval '1 day', 'r', 'g')",
      [id],
    );
    return id;
  }

  it("is append-only: update, delete and truncate raise, even for the owner", async () => {
    const id = await seededExtension();
    await expectFailure(() => db.query("update onzio_private.club_grace_extensions set granted_until = granted_until + interval '1 day' where club_id = $1", [id]), /GRACE_EXTENSIONS_APPEND_ONLY/, "55000");
    await expectFailure(() => db.query("delete from onzio_private.club_grace_extensions where club_id = $1", [id]), /GRACE_EXTENSIONS_APPEND_ONLY/, "55000");
    await expectFailure(() => db.query("truncate onzio_private.club_grace_extensions"), /GRACE_EXTENSIONS_APPEND_ONLY/, "55000");
    // service_role may only read and insert.
    await expectFailure(async () => { await asService(); await db.query("update onzio_private.club_grace_extensions set reason = 'x' where club_id = $1", [id]); }, /permission denied/, "42501");
    await expectFailure(async () => { await asService(); await db.query("delete from onzio_private.club_grace_extensions where club_id = $1", [id]); }, /permission denied/, "42501");
    await asService();
    expect((await db.query("select count(*)::int as n from onzio_private.club_grace_extensions where club_id = $1", [id])).rows[0].n).toBe(1);
    await asOwner();
  });

  it("rejects a blank reason or grantor", async () => {
    const id = await createClub({ lifecycle: "active", kind: "customer", access: "grace" });
    await expectFailure(() => db.query("insert into onzio_private.club_grace_extensions (club_id, granted_until, reason, granted_by) values ($1, now(), ' ', 'g')", [id]), /check constraint/, "23514");
    await expectFailure(() => db.query("insert into onzio_private.club_grace_extensions (club_id, granted_until, reason, granted_by) values ($1, now(), 'r', '')", [id]), /check constraint/, "23514");
  });

  it("is invisible to anon and authenticated and has RLS on with no policies", async () => {
    await seededExtension();
    await expectFailure(async () => { await asAnon(); await db.query("select * from onzio_private.club_grace_extensions"); }, /permission denied/, "42501");
    await expectFailure(async () => { await asMember(USER_IDS.ownerAal2); await db.query("select * from onzio_private.club_grace_extensions"); }, /permission denied/, "42501");
    await asOwner();
    expect((await db.query("select relrowsecurity from pg_class where oid = 'onzio_private.club_grace_extensions'::regclass")).rows).toEqual([{ relrowsecurity: true }]);
    expect((await db.query("select count(*)::int as n from pg_policies where schemaname = 'onzio_private' and tablename = 'club_grace_extensions'")).rows[0].n).toBe(0);
    for (const role of ["anon", "authenticated"]) {
      for (const privilege of ["SELECT", "INSERT", "UPDATE", "DELETE", "TRUNCATE", "REFERENCES", "TRIGGER"]) {
        expect((await db.query("select has_table_privilege($1, 'onzio_private.club_grace_extensions', $2) as ok", [role, privilege])).rows[0].ok, `${role} ${privilege}`).toBe(false);
      }
    }
    for (const [privilege, ok] of [["SELECT", true], ["INSERT", true], ["UPDATE", false], ["DELETE", false], ["TRUNCATE", false]] as const) {
      expect((await db.query("select has_table_privilege('service_role', 'onzio_private.club_grace_extensions', $1) as ok", [privilege])).rows[0].ok, `service_role ${privilege}`).toBe(ok);
    }
  });

  it("lets the club delete cascade (the archived-club hard purge path)", async () => {
    const id = await seededExtension();
    await asOwner();
    await db.query("delete from onzio.club_subscriptions where club_id = $1", [id]);
    await db.query("delete from onzio.clubs where id = $1", [id]);
    expect((await db.query("select count(*)::int as n from onzio_private.club_grace_extensions where club_id = $1", [id])).rows[0].n).toBe(0);
  });
});

describe("billing_subscription_fact_changed audit trigger", () => {
  it("records a bare UPDATE of grace_ends_at with old and new values", async () => {
    const { id, paidThrough, graceEndsAt } = await clockClosedClub();
    const before = await auditRows(id, "billing_subscription_fact_changed");
    const eventId = (await subscription(id)).last_applied_stripe_event_id;
    await asOwner();
    await db.query("update onzio.club_subscriptions set grace_ends_at = grace_ends_at + interval '7 days' where club_id = $1", [id]);
    const after = await auditRows(id, "billing_subscription_fact_changed");
    expect(after).toHaveLength(before.length + 1);
    const row = after.at(-1);
    expect(row).toMatchObject({ actor_type: "system", resource_type: "club_subscription", resource_id: id });
    expect(row.payload.old).toMatchObject({ status: "canceled" });
    expect(row.payload.new).toMatchObject({ status: "canceled" });
    expect(Date.parse(row.payload.old.grace_ends_at)).toBe(graceEndsAt.getTime());
    expect(Date.parse(row.payload.new.grace_ends_at)).toBe(graceEndsAt.getTime() + 7 * DAY);
    expect(Date.parse(row.payload.old.paid_through)).toBe(paidThrough.getTime());
    expect(Date.parse(row.payload.new.paid_through)).toBe(paidThrough.getTime());
    // Same Stripe event id before and after: this write did not come from Stripe.
    expect(row.payload.old_stripe_event_id).toBe(eventId);
    expect(row.payload.new_stripe_event_id).toBe(eventId);
    expect(row.payload).toHaveProperty("db_role");
    expect(row.payload).toHaveProperty("jwt_role");
    expect(row.payload).toHaveProperty("session_user");
  });

  it("writes nothing when none of the three facts changes", async () => {
    const { id } = await clockClosedClub();
    const before = (await auditRows(id, "billing_subscription_fact_changed")).length;
    await asOwner();
    await db.query("update onzio.club_subscriptions set grace_ends_at = grace_ends_at, status = status, cancel_at_period_end = not cancel_at_period_end where club_id = $1", [id]);
    expect((await auditRows(id, "billing_subscription_fact_changed")).length).toBe(before);
  });

  it("records a Stripe projection with its event id and does not block it", async () => {
    const id = await createClub({ lifecycle: "active", kind: "customer", access: "live" });
    const who = stripeIds();
    await project(id, { ...who, status: "active", paidThrough: new Date(Date.now() + 30 * DAY), graceEndsAt: null, access: "live" });
    expect(await auditRows(id, "billing_subscription_fact_changed")).toEqual([]);
    const second = await project(id, { ...who, status: "past_due", paidThrough: new Date(Date.now() + 30 * DAY), graceEndsAt: new Date(Date.now() + 50 * DAY), access: "live" });
    const rows = await auditRows(id, "billing_subscription_fact_changed");
    expect(rows).toHaveLength(1);
    expect(rows[0].payload).toMatchObject({ old: { status: "active", grace_ends_at: null }, new: { status: "past_due" }, new_stripe_event_id: second.eventId, jwt_role: "service_role" });
  });
});

describe("grants and definer settings", () => {
  it("keeps the rules and the extension writer service_role only and the legacy seam public", async () => {
    await asOwner();
    const privilege = async (role: string, fn: string) =>
      (await db.query("select has_function_privilege($1, $2, 'EXECUTE') as ok", [role, fn])).rows[0].ok;
    for (const fn of [
      "onzio_private.club_access_at(uuid,timestamptz)",
      "onzio_private.club_access_decision(uuid)",
      "onzio_private.extend_club_grace(uuid,timestamptz,text,text)",
      "onzio_private.set_club_operator_hold(uuid,text,text,text)",
    ]) {
      expect(await privilege("anon", fn), `anon ${fn}`).toBe(false);
      expect(await privilege("authenticated", fn), `authenticated ${fn}`).toBe(false);
      expect(await privilege("service_role", fn), `service_role ${fn}`).toBe(true);
    }
    for (const fn of [
      "onzio_private.audit_subscription_fact_change()",
      "onzio_private.club_grace_extensions_append_only()",
    ]) {
      expect(await privilege("anon", fn), `anon ${fn}`).toBe(false);
      expect(await privilege("authenticated", fn), `authenticated ${fn}`).toBe(false);
    }
    // Unchanged grants on the two replaced bodies.
    for (const role of ["anon", "authenticated", "service_role"]) {
      expect(await privilege(role, "onzio_private.subscription_public_access(uuid,timestamptz)"), role).toBe(true);
    }
    for (const role of ["anon", "authenticated"]) {
      expect(await privilege(role, "onzio_private.record_page_event(uuid,text,text)"), role).toBe(true);
    }
    const { rows } = await db.query(
      `select p.proname, p.prosecdef, p.proconfig, p.provolatile
       from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'onzio_private'
         and p.proname in ('club_access_at', 'club_access_decision', 'subscription_public_access', 'record_page_event',
                           'extend_club_grace', 'audit_subscription_fact_change', 'club_grace_extensions_append_only',
                           'set_club_operator_hold')
       order by p.proname`,
    );
    expect(rows.map(row => row.proname)).toEqual([
      "audit_subscription_fact_change", "club_access_at", "club_access_decision", "club_grace_extensions_append_only",
      "extend_club_grace", "record_page_event", "set_club_operator_hold", "subscription_public_access",
    ]);
    for (const row of rows) {
      expect(row.proconfig, row.proname).toContain('search_path=""');
      expect(row.prosecdef, row.proname).toBe(row.proname !== "club_grace_extensions_append_only");
    }
    expect(Object.fromEntries(rows.map(row => [row.proname, row.provolatile]))).toMatchObject({
      club_access_at: "s", club_access_decision: "s", subscription_public_access: "s", extend_club_grace: "v",
      set_club_operator_hold: "v",
    });
    // No new function in the exposed schema.
    expect((await db.query(
      "select count(*)::int as n from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'onzio' and p.proname in ('club_access_at', 'extend_club_grace', 'set_club_operator_hold')",
    )).rows[0].n).toBe(0);
  });
});

describe("database guard: who reads public_access", () => {
  // The decider is the only reader. Everything else here writes the latch or
  // returns it for identity only (design 3.4). A new raw reader fails this test.
  const ALLOWLIST = [
    "onzio.resolve_verified_tenant", // identity only: returns the column to middleware, decides nothing
    "onzio_private.apply_stripe_projection", // writer: the Stripe projection sets the latch
    "onzio_private.club_access_at", // the decider
    "onzio_private.extend_club_grace", // writer: resets a suspended latch to grace, audited
    "onzio_private.resolve_verified_tenant", // identity only, behind onzio.resolve_verified_tenant
    "onzio_private.run_billing_lifecycle", // writer: the cron's latch convergence for clock-closed clubs
  ];

  it("finds public_access only in allowlisted functions and in no policy", async () => {
    await asOwner();
    const functions = (await db.query(
      `select distinct n.nspname || '.' || p.proname as name
       from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname in ('onzio', 'onzio_private')
         and p.prokind in ('f', 'p')
         and (p.prosrc ~ '\\mpublic_access\\M' or pg_get_functiondef(p.oid) ~ '\\mpublic_access\\M')
       order by 1`,
    )).rows.map(row => row.name);
    expect(functions).toEqual(ALLOWLIST);

    const policies = (await db.query(
      `select schemaname || '.' || tablename || '.' || policyname as name
       from pg_policies
       where schemaname in ('onzio', 'onzio_private', 'storage')
         and (coalesce(qual, '') ~ '\\mpublic_access\\M' or coalesce(with_check, '') ~ '\\mpublic_access\\M')
       order by 1`,
    )).rows.map(row => row.name);
    expect(policies).toEqual([]);

    // The word match does not catch the decider's consumers by name.
    expect((await db.query("select 'subscription_public_access club_public_access' ~ '\\mpublic_access\\M' as hit")).rows[0].hit).toBe(false);
  });

  // The operator hold has exactly one reader that decides (the decider), one
  // writer (set_club_operator_hold) and one reader that refuses (extend_club_grace).
  // The Stripe projection and the lifecycle cron must never appear here.
  const HOLD_ALLOWLIST = [
    "onzio_private.club_access_at", // the decider: a hold closes the club
    "onzio_private.extend_club_grace", // refuses a held club (CLUB_OPERATOR_HELD)
    "onzio_private.set_club_operator_hold", // the only writer, audited
  ];

  it("finds club_operator_holds only in allowlisted functions and in no policy", async () => {
    await asOwner();
    const functions = (await db.query(
      `select distinct n.nspname || '.' || p.proname as name
       from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname in ('onzio', 'onzio_private')
         and p.prokind in ('f', 'p')
         and p.prosrc ~ '\\mclub_operator_holds\\M'
       order by 1`,
    )).rows.map(row => row.name);
    expect(functions).toEqual(HOLD_ALLOWLIST);
    const policies = (await db.query(
      `select schemaname || '.' || tablename || '.' || policyname as name
       from pg_policies
       where coalesce(qual, '') ~ '\\mclub_operator_holds\\M' or coalesce(with_check, '') ~ '\\mclub_operator_holds\\M'`,
    )).rows;
    expect(policies).toEqual([]);
  });
});
