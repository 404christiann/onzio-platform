import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { USER_IDS } from "../fixtures/entities";
import { assertSafeTestEnvironment } from "../helpers/environment";
import { localPostgresConfig } from "../helpers/local-postgres";

// Package G PR1: onzio_private.club_access_decision / onzio.club_access and the
// rewired is_publicly_accessible / can_mutate_content. Every test runs in a
// transaction that is rolled back, so no club, member, domain or subscription
// survives it.

type Lifecycle = "onboarding" | "active" | "archived";
type Kind = "customer" | "demo" | "test";
type PublicAccess = "preview" | "live" | "grace" | "suspended";
type Decision = { public_site: string; admin: string; reason: string };

const LIFECYCLES: Lifecycle[] = ["onboarding", "active", "archived"];
const KINDS: Kind[] = ["customer", "demo", "test"];
const ACCESSES: PublicAccess[] = ["preview", "live", "grace", "suspended"];
const DAY = 86_400_000;

function expected(lifecycle: Lifecycle, kind: Kind, access: PublicAccess): Decision {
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
async function asMember(user: string) {
  await db.query("reset role");
  const second = Number((await db.query("select floor(extract(epoch from now()))::bigint as second")).rows[0].second);
  await db.query("select set_config('request.jwt.claims',$1,true)", [
    JSON.stringify({ sub: user, role: "authenticated", aal: "aal1", amr: [{ method: "otp", timestamp: second }] }),
  ]);
  await db.query("set local role authenticated");
}

async function createClub(input: {
  lifecycle?: Lifecycle;
  kind?: Kind;
  access?: PublicAccess;
  member?: boolean;
  domain?: boolean;
} = {}) {
  await asOwner();
  const id = randomUUID();
  const lifecycle = input.lifecycle ?? "onboarding";
  await db.query(
    `insert into onzio.clubs (id, slug, name, lifecycle, public_access, tier, kind, stripe_price_id, archived_at)
     values ($1, $2, 'Access Decider Club', $3, $4, 'starter', $5, $6, $7)`,
    [
      id,
      `access-${id.slice(0, 8)}`,
      lifecycle,
      input.access ?? "preview",
      input.kind ?? "customer",
      (input.kind ?? "customer") === "customer" ? "price_contract_customer" : null,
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
      [id, `access-${id.slice(0, 8)}.example`],
    );
  }
  return id;
}

async function decision(id: string): Promise<Decision[]> {
  await asOwner();
  return (await db.query("select public_site, admin, reason from onzio.club_access($1)", [id])).rows;
}

let eventClock = Date.parse("2026-11-01T00:00:00Z");
async function project(clubId: string, args: {
  status: string;
  paidThrough: Date;
  graceEndsAt: Date | null;
  access: PublicAccess;
  customerId: string;
  subscriptionId: string;
}) {
  await asService();
  eventClock += 60_000;
  const result = await db.query(
    "select onzio.apply_stripe_projection($1,$2,$3,'test',$4,$5,$6,'price_contract_customer',$7,false,$8,$9,$10,$11) as data",
    [
      `evt_${randomUUID()}`, "customer.subscription.updated", new Date(eventClock), clubId,
      args.customerId, args.subscriptionId, args.status, args.paidThrough, args.graceEndsAt, args.access, "b".repeat(64),
    ],
  );
  expect(result.rows[0].data.action).toBe("applied");
  await asOwner();
}
async function lifecycleRun(now: Date, suspensionEnabled: boolean) {
  await asService();
  await db.query("select onzio.run_billing_lifecycle($1,$2,false)", [now, suspensionEnabled]);
  await asOwner();
}
async function stored(id: string) {
  await asOwner();
  return (await db.query("select lifecycle, kind, public_access from onzio.clubs where id=$1", [id])).rows[0] as {
    lifecycle: Lifecycle; kind: Kind; public_access: PublicAccess;
  };
}
async function expectStored(id: string, access: PublicAccess, lifecycle: Lifecycle) {
  const row = await stored(id);
  expect(row).toMatchObject({ lifecycle, kind: "customer", public_access: access });
  expect(await decision(id)).toEqual([expected(row.lifecycle, row.kind, row.public_access)]);
}

describe("club access decider: lock-state matrix", () => {
  it.each(matrix)("decides %s / %s / %s exactly", async (lifecycle, kind, access) => {
    const id = await createClub({ lifecycle, kind, access });
    const want = expected(lifecycle, kind, access);
    expect(await decision(id)).toEqual([want]);
    const direct = await db.query("select public_site, admin, reason from onzio_private.club_access_decision($1)", [id]);
    expect(direct.rows).toEqual([want]);
  });
});

describe("club access decider: billing states on a customer club", () => {
  const ids = () => ({ customerId: `cus_${randomUUID()}`, subscriptionId: `sub_${randomUUID()}` });

  it("tracks no subscription, active, past_due before paid_through, in grace, and after grace", async () => {
    const id = await createClub({ kind: "customer" });
    const who = ids();
    const now = new Date();
    await expectStored(id, "preview", "onboarding");

    await project(id, { ...who, status: "active", paidThrough: new Date(+now + 30 * DAY), graceEndsAt: null, access: "live" });
    await expectStored(id, "live", "active");

    await project(id, { ...who, status: "past_due", paidThrough: new Date(+now + 3 * DAY), graceEndsAt: new Date(+now + 23 * DAY), access: "live" });
    await lifecycleRun(now, true);
    await expectStored(id, "live", "active");

    await project(id, { ...who, status: "past_due", paidThrough: new Date(+now - 5 * DAY), graceEndsAt: new Date(+now + 10 * DAY), access: "grace" });
    await lifecycleRun(now, true);
    await expectStored(id, "grace", "active");

    // past_due keeps the first stored deadline (now + 23d); move the clock past it.
    const after = new Date(+now + 24 * DAY);
    await lifecycleRun(after, false);
    await expectStored(id, "grace", "active");
    await lifecycleRun(after, true);
    await expectStored(id, "suspended", "active");
    expect(await decision(id)).toEqual([{ public_site: "closed", admin: "billing_only", reason: "suspended" }]);
  });

  it("tracks past_due after grace with suspension off, then on, on a fresh club", async () => {
    const id = await createClub({ kind: "customer" });
    const now = new Date();
    await project(id, { ...ids(), status: "past_due", paidThrough: new Date(+now - 30 * DAY), graceEndsAt: new Date(+now - DAY), access: "grace" });
    await lifecycleRun(now, false);
    await expectStored(id, "grace", "onboarding");
    await lifecycleRun(now, true);
    await expectStored(id, "suspended", "onboarding");
  });

  it.each(["canceled", "unpaid"])("tracks %s through terminal, in-grace and in-paid-through writes", async status => {
    const now = new Date();
    const terminal = await createClub({ kind: "customer" });
    await project(terminal, { ...ids(), status, paidThrough: new Date(+now - 30 * DAY), graceEndsAt: new Date(+now - DAY), access: "suspended" });
    await expectStored(terminal, "suspended", "onboarding");

    const inGrace = await createClub({ kind: "customer" });
    await project(inGrace, { ...ids(), status, paidThrough: new Date(+now - 5 * DAY), graceEndsAt: new Date(+now + 10 * DAY), access: "grace" });
    await expectStored(inGrace, "grace", "onboarding");

    const inPaid = await createClub({ kind: "customer" });
    await project(inPaid, { ...ids(), status, paidThrough: new Date(+now + 10 * DAY), graceEndsAt: null, access: "live" });
    await expectStored(inPaid, "live", "onboarding");
  });
});

describe("club access decider: parity with the rewired predicates", () => {
  it.each(matrix)("matches is_publicly_accessible, can_mutate_content and anon reads for %s / %s / %s", async (lifecycle, kind, access) => {
    const id = await createClub({ lifecycle, kind, access, member: true, domain: true });
    const want = expected(lifecycle, kind, access);

    await asOwner();
    expect((await db.query("select onzio_private.is_publicly_accessible($1) as v", [id])).rows[0].v)
      .toBe(want.public_site === "open");

    await asMember(USER_IDS.ownerAal2);
    expect((await db.query("select onzio_private.can_mutate_content($1) as v", [id])).rows[0].v)
      .toBe(want.admin === "edit");

    await asAnon();
    const open = lifecycle === "active" && (access === "live" || access === "grace");
    expect(open).toBe(want.public_site === "open");
    expect((await db.query("select id from onzio.clubs where id=$1", [id])).rowCount).toBe(open ? 1 : 0);
    expect((await db.query("select id from onzio.club_domains where club_id=$1", [id])).rowCount).toBe(open ? 1 : 0);
  });
});

describe("onzio.club_access exposure", () => {
  it("lets anon call it and returns exactly the three coarse fields", async () => {
    const id = await createClub({ lifecycle: "active", kind: "customer", access: "live" });
    await asAnon();
    const result = await db.query("select * from onzio.club_access($1)", [id]);
    expect(result.rows).toHaveLength(1);
    expect(Object.keys(result.rows[0]).sort()).toEqual(["admin", "public_site", "reason"]);
    expect(result.rows[0]).toEqual({ public_site: "open", admin: "edit", reason: "live" });
  });

  it("returns no row for an unknown club id", async () => {
    await asAnon();
    const result = await db.query("select * from onzio.club_access($1)", [randomUUID()]);
    expect(result.rows).toEqual([]);
  });
});
