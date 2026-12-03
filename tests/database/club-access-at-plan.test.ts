import { Client } from "pg";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { assertSafeTestEnvironment } from "../helpers/environment";
import { localPostgresConfig } from "../helpers/local-postgres";

// G1.5 performance check for the request-path decider. Middleware calls
// onzio_private.club_access_at (through club_public_access) on every public
// request, so this test seeds a few thousand clubs, subscriptions, extensions
// and operator holds, prints EXPLAIN (ANALYZE, BUFFERS) for the decider and
// asserts the planner uses indexes on the four hot tables.
//
// club_access_at is a security definer SQL function, so it is never inlined:
// EXPLAIN of a call is one "Function Scan" line. The primary check therefore
// reads the REAL body from pg_proc.prosrc, binds its two parameters
// (p_club_id -> $1::uuid, p_at -> $2::timestamptz) and explains that exact
// text, so a change to the function's joins changes the plan checked here.
// auto_explain (nested statements) is tried as well, best effort: if the
// session may not LOAD it, the test logs that and relies on the prosrc plan.
//
// No timing assertion: wall-clock numbers move around on CI. Plans are
// printed under a stable banner so a human can paste them into the PR body.
// ANALYZE after the seed is required (otherwise the planner still thinks
// the tables are the tiny seed); ANALYZE writes are not rolled back, so
// afterEach re-analyzes the same tables once the seed rows are gone.

const CLUB_COUNT = 4000;
const TARGET_ID = "00000000-0000-4000-8000-000000000001";
const HOT_TABLES = ["clubs", "club_subscriptions", "club_grace_extensions", "club_operator_holds"] as const;
const ANALYZE_SQL =
  "analyze onzio.clubs, onzio.club_subscriptions, onzio_private.club_grace_extensions, onzio_private.club_operator_holds";

const BANNER = "G1.5 club_access_at EXPLAIN (ANALYZE, BUFFERS)";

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
    await db.query(ANALYZE_SQL);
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

function mentions(plan: string, table: string): boolean {
  return new RegExp(String.raw`\b(?:onzio(?:_private)?\.)?${table}\b`, "i").test(plan);
}

function printPlan(label: string, plan: string) {
  const line = `========== ${BANNER} ${label} ==========`;
  // eslint-disable-next-line no-console
  console.log(`\n${line}\n${plan}\n========== ${BANNER} ${label} end ==========\n`);
}

function log(message: string) {
  // eslint-disable-next-line no-console
  console.log(`${BANNER} ${message}`);
}

// The deployed body of onzio_private.club_access_at with its parameters bound.
async function realBody(): Promise<string> {
  const { rows } = await db.query<{ prosrc: string; args: string }>(
    `select p.prosrc, pg_get_function_identity_arguments(p.oid) as args
     from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'onzio_private' and p.proname = 'club_access_at'`,
  );
  expect(rows, "exactly one onzio_private.club_access_at").toHaveLength(1);
  expect(rows[0].args).toBe("p_club_id uuid, p_at timestamp with time zone");
  // Replacer functions, so "$1" is not read as a capture-group reference.
  const body = rows[0].prosrc
    .replace(/\bp_club_id\b/g, () => "$1::uuid")
    .replace(/\bp_at\b/g, () => "$2::timestamptz")
    .trim()
    .replace(/;\s*$/, "");
  // Every parameter reference was bound, and the body still joins all four tables.
  expect(body).not.toMatch(/\bp_(?:club_id|at)\b/);
  expect(body).toContain("$1::uuid");
  expect(body).toContain("$2::timestamptz");
  for (const table of HOT_TABLES) expect(mentions(body, table), `body joins ${table}`).toBe(true);
  return body;
}

// Best effort: auto_explain with nested statements logs the plan of the
// statement inside the SQL function. Returns null when it cannot be used.
async function autoExplainInnerPlan(sql: string, params: unknown[]): Promise<string | null> {
  const notices: string[] = [];
  const onNotice = (notice: { message?: string }) => {
    if (notice.message) notices.push(notice.message);
  };
  await db.query("savepoint auto_explain_setup");
  try {
    await db.query("load 'auto_explain'");
    await db.query("set local auto_explain.log_nested_statements = on");
    await db.query("set local auto_explain.log_analyze = on");
    await db.query("set local auto_explain.log_buffers = on");
    await db.query("set local auto_explain.log_format = 'text'");
    await db.query("set local auto_explain.log_min_duration = 0");
    await db.query("set local client_min_messages = log");
    await db.query("release savepoint auto_explain_setup");
  } catch (error) {
    await db.query("rollback to savepoint auto_explain_setup");
    log(`auto_explain unavailable, relying on the prosrc plan: ${(error as Error).message}`);
    return null;
  }
  db.on("notice", onNotice);
  try {
    await db.query(sql, params);
  } finally {
    db.removeListener("notice", onNotice);
    await db.query("set local auto_explain.log_min_duration = -1");
    await db.query("set local client_min_messages = notice");
  }
  const inner = notices.filter(
    (message) => /plan:/i.test(message) && HOT_TABLES.some((table) => mentions(message, table)),
  );
  if (inner.length === 0) {
    log(`auto_explain loaded but logged no inner plan (${notices.length} notices); relying on the prosrc plan`);
    return null;
  }
  return inner.join("\n\n");
}

describe("club_access_at request-path plan", () => {
  it("uses index scans on clubs, subscriptions, extensions and holds at a few-thousand-club scale", async () => {
    // Target club: active customer still in stored grace, lapsed (canceled),
    // Stripe grace already past, a valid extension holding the site open, no
    // hold. The lateral join therefore finds a row, which is the heavier path.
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
    // club also gets one or two extensions so the extensions table is large,
    // and every third (offset by one) an operator hold.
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
    await db.query(
      `insert into onzio_private.club_operator_holds (club_id, kind, reason, held_by)
       select ('00000000-0000-4000-8000-' || lpad(i::text, 12, '0'))::uuid, 'operator_suspend', 'perf seed', 'perf-seed'
       from generate_series(2, $1) as s(i)
       where i % 3 = 1`,
      [CLUB_COUNT],
    );

    const counts = (
      await db.query<{ clubs: string; subscriptions: string; extensions: string; holds: string }>(
        `select
           (select count(*) from onzio.clubs)::text as clubs,
           (select count(*) from onzio.club_subscriptions)::text as subscriptions,
           (select count(*) from onzio_private.club_grace_extensions)::text as extensions,
           (select count(*) from onzio_private.club_operator_holds)::text as holds`,
      )
    ).rows[0];
    log(
      `seeded rows: clubs=${counts.clubs} subscriptions=${counts.subscriptions} extensions=${counts.extensions} holds=${counts.holds}`,
    );

    await db.query(ANALYZE_SQL);

    const callSql = "select public_site, admin, reason, basis from onzio_private.club_access_at($1, now())";
    // Warm the buffers so the published plan is the request-path case, not a
    // cold first read.
    await db.query(callSql, [TARGET_ID]);

    const body = await realBody();
    const at = (await db.query<{ now: Date }>("select now() as now")).rows[0].now;
    const functionPlan = await explain(callSql, [TARGET_ID]);
    const bodyPlan = await explain(body, [TARGET_ID, at]);

    printPlan("function call", functionPlan);
    printPlan("real body (pg_proc.prosrc)", bodyPlan);

    // The real body, executed: same answer as the function, and no
    // sequential scan on any hot table. Array rows: the body's output
    // columns are unnamed CASE expressions.
    const bodyRows = (await db.query({ text: body, values: [TARGET_ID, at], rowMode: "array" })).rows;
    expect(bodyRows).toEqual([["open", "edit", "grace", "stored"]]);
    for (const table of HOT_TABLES) {
      expect(mentions(bodyPlan, table), `the body plan reads ${table}:\n${bodyPlan}`).toBe(true);
    }
    expect(seqScansOn(bodyPlan), `seq scan in the real body plan:\n${bodyPlan}`).toEqual([]);
    if (HOT_TABLES.some((table) => mentions(functionPlan, table))) {
      expect(seqScansOn(functionPlan), `seq scan in function plan:\n${functionPlan}`).toEqual([]);
    }

    const innerPlan = await autoExplainInnerPlan(callSql, [TARGET_ID]);
    if (innerPlan !== null) {
      printPlan("auto_explain inner statement", innerPlan);
      expect(seqScansOn(innerPlan), `seq scan in the auto_explain inner plan:\n${innerPlan}`).toEqual([]);
    }

    const result = await db.query(callSql, [TARGET_ID]);
    expect(result.rows).toEqual([
      { public_site: "open", admin: "edit", reason: "grace", basis: "stored" },
    ]);
  });
});
