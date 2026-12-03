import { Client } from "pg";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { assertSafeTestEnvironment } from "../helpers/environment";
import { localPostgresConfig } from "../helpers/local-postgres";

// G1.5 performance check for the request-path decider. Middleware calls
// onzio_private.club_access_at (through club_public_access) on every public
// request, so this test seeds a few thousand clubs, subscriptions and
// extensions, prints EXPLAIN (ANALYZE, BUFFERS) for a representative call,
// and asserts the planner uses indexes on the three hot tables.
//
// No timing assertion: wall-clock numbers move around on CI. The plan is
// printed under a stable banner so a human can paste it into the PR body.
// ANALYZE after the seed is required (otherwise the planner still thinks
// the tables are the tiny seed); ANALYZE writes are not rolled back, so
// afterEach re-analyzes the same tables once the seed rows are gone.

const CLUB_COUNT = 4000;
const TARGET_ID = "00000000-0000-4000-8000-000000000001";
const HOT_TABLES = ["clubs", "club_subscriptions", "club_grace_extensions"] as const;

const BANNER = "G1.5 club_access_at EXPLAIN (ANALYZE, BUFFERS)";

const BODY_SQL = `
  select
    club.lifecycle,
    club.kind,
    club.public_access,
    subscription.status,
    greatest(subscription.paid_through, subscription.grace_ends_at, extension.granted_until) as closes_at
  from onzio.clubs club
  left join onzio.club_subscriptions subscription
    on subscription.club_id = club.id
  left join lateral (
    select max(grace.granted_until) as granted_until
    from onzio_private.club_grace_extensions grace
    where grace.club_id = club.id
      and subscription.club_id is not null
      and grace.paid_through_at_grant is not distinct from subscription.paid_through
  ) extension on true
  where club.id = $1::uuid
`;

let db: Client;

beforeEach(async () => {
  assertSafeTestEnvironment();
  db = new Client(localPostgresConfig());
  await db.connect();
  await db.query("set statement_timeout='60s'");
  await db.query("begin");
});

afterEach(async () => {
  if (!db) return;
  try {
    await db.query("rollback");
  } catch {
    // The connection may already be gone; still try to restore planner stats.
  }
  try {
    // ANALYZE after the seed is not transactional. Re-run it now that the
    // rolled-back rows are gone so later tests see the real (tiny) counts.
    await db.query("analyze onzio.clubs, onzio.club_subscriptions, onzio_private.club_grace_extensions");
  } catch {
    // ignore
  }
  await db.end().catch(() => undefined);
});

async function explain(sql: string, params: unknown[]): Promise<string> {
  const result = await db.query(`explain (analyze, buffers, format text) ${sql}`, params);
  return result.rows.map((row) => row["QUERY PLAN"] as string).join("\n");
}

function seqScansOn(plan: string): string[] {
  const hits: string[] = [];
  for (const table of HOT_TABLES) {
    const pattern = new RegExp(
      String.raw`(?:Parallel\s+)?Seq Scan on (?:onzio(?:_private)?\.)?${table}\b`,
      "i",
    );
    if (pattern.test(plan)) hits.push(table);
  }
  return hits;
}

function printPlan(label: string, plan: string) {
  const line = `========== ${BANNER} ${label} ==========`;
  // eslint-disable-next-line no-console
  console.log(`\n${line}\n${plan}\n========== ${BANNER} ${label} end ==========\n`);
}

describe("club_access_at request-path plan", () => {
  it("uses index scans on clubs, subscriptions and extensions at a few-thousand-club scale", async () => {
    // Target club: active customer still in stored grace, lapsed (canceled),
    // Stripe grace already past, a valid extension holding the site open.
    // The lateral join therefore finds a row, which is the heavier path.
    await db.query(
      `insert into onzio.clubs (id, slug, name, lifecycle, public_access, tier, kind, stripe_price_id)
       values ($1, 'g15perf-target', 'G15 Perf Target', 'active', 'grace', 'starter', 'customer', 'price_g15_perf')`,
      [TARGET_ID],
    );
    await db.query(
      `insert into onzio.club_subscriptions (club_id, status, paid_through, grace_ends_at)
       values ($1, 'canceled', now() - interval '30 days', now() - interval '10 days')`,
      [TARGET_ID],
    );
    await db.query(
      `insert into onzio_private.club_grace_extensions
         (club_id, granted_until, paid_through_at_grant, reason, granted_by)
       select $1, now() + interval '14 days', paid_through, 'perf target', 'perf-seed'
       from onzio.club_subscriptions
       where club_id = $1`,
      [TARGET_ID],
    );

    // 3999 more clubs (ids 2..4000), each with a subscription; every third
    // club also gets one or two extensions so the extensions table is large.
    await db.query(
      `insert into onzio.clubs (id, slug, name, lifecycle, public_access, tier, kind, stripe_price_id)
       select
         ('00000000-0000-4000-8000-' || lpad(i::text, 12, '0'))::uuid,
         'g15perf-' || i,
         'G15 Perf Club ' || i,
         'active',
         case i % 5 when 0 then 'suspended' when 1 then 'preview' when 2 then 'live' else 'grace' end,
         'starter',
         case when i % 10 = 0 then 'demo' else 'customer' end,
         case when i % 10 = 0 then null else 'price_g15_perf' end
       from generate_series(2, $1) as s(i)`,
      [CLUB_COUNT],
    );
    await db.query(
      `insert into onzio.club_subscriptions (club_id, status, paid_through, grace_ends_at)
       select
         ('00000000-0000-4000-8000-' || lpad(i::text, 12, '0'))::uuid,
         case i % 7 when 0 then 'canceled' when 1 then 'past_due' when 2 then 'unpaid' else 'active' end,
         now() - interval '20 days',
         case when i % 7 in (0, 1, 2) then now() + interval '2 days' else null end
       from generate_series(2, $1) as s(i)`,
      [CLUB_COUNT],
    );
    await db.query(
      `insert into onzio_private.club_grace_extensions
         (club_id, granted_until, paid_through_at_grant, reason, granted_by)
       select
         subscription.club_id,
         now() + interval '10 days',
         subscription.paid_through,
         'perf seed',
         'perf-seed'
       from generate_series(2, $1) as s(i)
       join onzio.club_subscriptions subscription
         on subscription.club_id = ('00000000-0000-4000-8000-' || lpad(i::text, 12, '0'))::uuid
       where i % 3 = 0
       union all
       select
         subscription.club_id,
         now() + interval '20 days',
         subscription.paid_through,
         'perf seed later',
         'perf-seed'
       from generate_series(2, $1) as s(i)
       join onzio.club_subscriptions subscription
         on subscription.club_id = ('00000000-0000-4000-8000-' || lpad(i::text, 12, '0'))::uuid
       where i % 9 = 0`,
      [CLUB_COUNT],
    );

    const counts = (
      await db.query<{ clubs: string; subscriptions: string; extensions: string }>(
        `select
           (select count(*) from onzio.clubs)::text as clubs,
           (select count(*) from onzio.club_subscriptions)::text as subscriptions,
           (select count(*) from onzio_private.club_grace_extensions)::text as extensions`,
      )
    ).rows[0];
    // eslint-disable-next-line no-console
    console.log(
      `${BANNER} seeded rows: clubs=${counts.clubs} subscriptions=${counts.subscriptions} extensions=${counts.extensions}`,
    );

    await db.query("analyze onzio.clubs, onzio.club_subscriptions, onzio_private.club_grace_extensions");

    // Warm the buffers so the published plan is the request-path case, not a
    // cold first read.
    await db.query(
      "select public_site, admin, reason, basis from onzio_private.club_access_at($1, now())",
      [TARGET_ID],
    );

    const functionPlan = await explain(
      "select public_site, admin, reason, basis from onzio_private.club_access_at($1, now())",
      [TARGET_ID],
    );
    const bodyPlan = await explain(BODY_SQL, [TARGET_ID]);

    printPlan("function call", functionPlan);
    printPlan("body query", bodyPlan);

    // If the SQL function is inlined, the function-call plan already names the
    // tables. If it is not, the plan is a Function Scan and the body query is
    // the one that shows index use. Require the body plan (always table-level)
    // to have no sequential scans on the hot tables; also check the function
    // plan when it names those tables.
    expect(seqScansOn(bodyPlan), `seq scan in body plan:\n${bodyPlan}`).toEqual([]);
    if (HOT_TABLES.some((table) => bodyOrFunctionMentions(functionPlan, table))) {
      expect(seqScansOn(functionPlan), `seq scan in function plan:\n${functionPlan}`).toEqual([]);
    }

    const result = await db.query(
      "select public_site, admin, reason, basis from onzio_private.club_access_at($1, now())",
      [TARGET_ID],
    );
    expect(result.rows).toEqual([
      { public_site: "open", admin: "edit", reason: "grace", basis: "stored" },
    ]);
  });
});

function bodyOrFunctionMentions(plan: string, table: string): boolean {
  return new RegExp(String.raw`\b(?:onzio(?:_private)?\.)?${table}\b`, "i").test(plan);
}
