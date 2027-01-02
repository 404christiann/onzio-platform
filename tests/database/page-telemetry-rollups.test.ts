import { createHash, randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CLUB_IDS, USER_IDS } from "../fixtures/entities";
import { assertSafeTestEnvironment } from "../helpers/environment";
import { localPostgresConfig } from "../helpers/local-postgres";

// TELEMETRY-02: onzio.rollup_page_telemetry and the three rollup tables. Each test runs in a
// transaction that is rolled back. Raw events are seeded directly as the owner role (the writer is
// covered by page-telemetry.test.ts), with local_date set from the club's own clock.

let db: Client;
let today: string;

function hash(seed: string): string {
  return createHash("sha256").update(`rollup:${seed}`).digest("hex");
}

async function asOwner(): Promise<void> {
  await db.query("reset role");
}
async function asAnon(): Promise<void> {
  await db.query("reset role");
  await db.query("select set_config('request.jwt.claims', '', true)");
  await db.query("set local role anon");
}
async function asService(): Promise<void> {
  await db.query("reset role");
  await db.query("set local role service_role");
}
async function asUser(userId: string): Promise<void> {
  await db.query("reset role");
  const timestamp = Number((await db.query("select floor(extract(epoch from now()))::bigint as second")).rows[0].second);
  await db.query("select set_config('request.jwt.claims', $1, true)", [
    JSON.stringify({ sub: userId, role: "authenticated", aal: "aal1", amr: [{ method: "otp", timestamp }] }),
  ]);
  await db.query("set local role authenticated");
}

async function rejects(action: () => Promise<unknown>, expected: { code?: string; message?: string }): Promise<void> {
  await db.query("savepoint expected_failure");
  try {
    await expect(action()).rejects.toMatchObject(expected);
  } finally {
    await db.query("rollback to savepoint expected_failure");
    await asOwner();
  }
}

async function clubToday(clubId: string): Promise<string> {
  await asOwner();
  return (await db.query("select (now() at time zone time_zone)::date::text as day from onzio.clubs where id = $1", [clubId])).rows[0].day;
}

type Seed = {
  ago?: number; // club-local days before today
  mins?: number; // minutes before now (orders events within a day)
  type?: "view" | "logo_seen" | "click" | "heartbeat";
  visitor: string;
  visit: string;
  entry?: boolean;
  path?: string;
  source?: string;
  device?: string;
  country?: string | null;
  city?: string | null;
  ref?: string | null;
  utmC?: string | null;
  utmS?: string | null;
  staff?: boolean;
  sponsor?: string | null;
  engaged?: number | null;
};

async function seed(clubId: string, base: string, o: Seed): Promise<void> {
  await asOwner();
  await db.query(
    `insert into onzio.page_events (club_id, occurred_at, local_date, event_type, visitor_hash, visit_id, is_entry,
        path, referrer_host, source_type, utm_campaign, utm_source, device, country, city, is_staff, sponsor_id, engaged_ms)
     values ($1, now() - ($2::int * interval '1 minute'), $3::date - $4::int, $5, $6, $7, $8,
        $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19)`,
    [
      clubId, o.mins ?? 0, base, o.ago ?? 0, o.type ?? "view", hash(o.visitor), o.visit, o.entry ?? false,
      o.path ?? "/", o.ref ?? null, o.source ?? "direct", o.utmC ?? null, o.utmS ?? null, o.device ?? "mobile",
      o.country === undefined ? "US" : o.country, o.city === undefined ? "Portland" : o.city,
      o.staff ?? false, o.sponsor ?? null, o.engaged ?? null,
    ],
  );
}

async function drops(clubId: string, base: string, ago: number, reason: string, n: number): Promise<void> {
  await asOwner();
  await db.query(
    "insert into onzio_private.page_event_drop_counts (club_id, local_date, reason, dropped) values ($1, $2::date - $3::int, $4, $5)",
    [clubId, base, ago, reason, n],
  );
}

async function rollup(days?: number | null): Promise<{ clubs: number; days: number; rowsWritten: number }> {
  await asService();
  const { rows } =
    days === undefined
      ? await db.query("select onzio.rollup_page_telemetry() as result")
      : await db.query("select onzio.rollup_page_telemetry($1::integer) as result", [days]);
  await asOwner();
  return rows[0].result;
}

async function totals(clubId: string) {
  await asOwner();
  return (
    await db.query(
      `select local_date::text, views, visitors, visits, entries, engaged_ms::int as engaged_ms, engaged_views, dropped, dropped_heartbeats
       from onzio.page_daily_totals where club_id = $1 order by local_date`,
      [clubId],
    )
  ).rows;
}
async function breakdowns(clubId: string, date: string) {
  await asOwner();
  return (
    await db.query(
      `select dimension, value, views, visitors, engaged_ms::int as engaged_ms
       from onzio.page_daily_breakdowns where club_id = $1 and local_date = $2::date
       order by dimension collate "C", value collate "C"`,
      [clubId, date],
    )
  ).rows;
}
async function sponsors(clubId: string, date: string) {
  await asOwner();
  return (
    await db.query(
      `select sponsor_id::text, logo_views, logo_viewers, clicks
       from onzio.sponsor_daily_rollups where club_id = $1 and local_date = $2::date order by sponsor_id`,
      [clubId, date],
    )
  ).rows;
}
/** rule_version per sponsor row of one club-local day. */
async function ruleVersions(clubId: string, date: string) {
  await asOwner();
  return (
    await db.query(
      `select sponsor_id::text, rule_version
       from onzio.sponsor_daily_rollups where club_id = $1 and local_date = $2::date order by sponsor_id`,
      [clubId, date],
    )
  ).rows;
}
async function allRows(clubId: string) {
  await asOwner();
  return (
    await db.query(
      `select k, r from (
         select 't' as k, to_jsonb(t) - 'computed_at' as r from onzio.page_daily_totals t where club_id = $1
         union all select 'b', to_jsonb(b) from onzio.page_daily_breakdowns b where club_id = $1
         union all select 's', to_jsonb(s) from onzio.sponsor_daily_rollups s where club_id = $1
       ) u order by k, r::text`,
      [clubId],
    )
  ).rows;
}

const S1 = "00000000-0000-4000-8000-0000000000a1";
const S2 = "00000000-0000-4000-8000-0000000000a2";
const SC = "00000000-0000-4000-8000-0000000000c1";
const VA = randomUUID();
const VB = randomUUID();
const VC = randomUUID();
const VD = randomUUID();
const VS = randomUUID();
const VX = randomUUID();

/** Alpha: two local days of mixed events plus a staff visitor, drop counts on three days. Charlie: one day. */
async function seedAll(): Promise<void> {
  const a = CLUB_IDS.alpha;
  const b = today;
  await seed(a, b, { type: "view", visitor: "A", visit: VA, entry: true, mins: 30, path: "/schedule", source: "social", device: "mobile", country: "US", city: "Portland", ref: "instagram.com", utmC: "c1", utmS: "ig" });
  await seed(a, b, { type: "view", visitor: "A", visit: VA, mins: 20, path: "/roster", source: "direct", device: "mobile", country: "US", city: "Portland" });
  await seed(a, b, { type: "view", visitor: "B", visit: VB, entry: true, mins: 25, path: "/schedule", source: "search", device: "desktop", country: null, city: null, ref: "google.com" });
  // Heartbeats carry their own (different) fields; the ones with a view inherit the view's dimensions.
  const own = { source: "direct", device: "desktop", country: "GB", city: "London", ref: "own.example", utmC: "own", utmS: "own" };
  await seed(a, b, { type: "heartbeat", visitor: "A", visit: VA, mins: 28, path: "/schedule", engaged: 10000, ...own });
  await seed(a, b, { type: "heartbeat", visitor: "A", visit: VA, mins: 27, path: "/schedule", engaged: 5000, ...own });
  await seed(a, b, { type: "heartbeat", visitor: "B", visit: VB, mins: 24, path: "/schedule", engaged: 20000, ...own });
  // No view of this visit and path: uses its own fields.
  await seed(a, b, { type: "heartbeat", visitor: "C", visit: VC, mins: 10, path: "/orphan", engaged: 7000, source: "direct", device: "tablet", country: "CA", city: "Vancouver", ref: null });
  await seed(a, b, { type: "logo_seen", visitor: "A", visit: VA, mins: 15, sponsor: S1 });
  await seed(a, b, { type: "logo_seen", visitor: "A", visit: VA, mins: 15, sponsor: S2 });
  await seed(a, b, { type: "logo_seen", visitor: "B", visit: VB, mins: 14, sponsor: S1 });
  await seed(a, b, { type: "click", visitor: "A", visit: VA, mins: 13, sponsor: S1 });
  // Staff rows count nowhere.
  await seed(a, b, { type: "view", visitor: "S", visit: VS, entry: true, mins: 12, path: "/staffonly", staff: true });
  await seed(a, b, { type: "heartbeat", visitor: "S", visit: VS, mins: 11, path: "/staffonly", staff: true, engaged: 30000 });
  await seed(a, b, { type: "logo_seen", visitor: "S", visit: VS, mins: 11, sponsor: S1, staff: true });
  await seed(a, b, { type: "click", visitor: "S", visit: VS, mins: 10, sponsor: S2, staff: true });
  // Yesterday.
  await seed(a, b, { ago: 1, type: "view", visitor: "D", visit: VD, entry: true, mins: 60, path: "/schedule", source: "direct", device: "mobile" });
  await seed(a, b, { ago: 1, type: "logo_seen", visitor: "D", visit: VD, mins: 59, sponsor: S2 });
  await drops(a, b, 0, "network", 2);
  await drops(a, b, 0, "visitor", 1);
  await drops(a, b, 1, "club", 4);
  // A day with only heartbeat drops still gets a totals row, and they never count as dropped views.
  await drops(a, b, 2, "heartbeat", 3);
  await drops(a, b, 0, "heartbeat", 5);
  // Charlie.
  const c = CLUB_IDS.charlie;
  const cb = await clubToday(c);
  await seed(c, cb, { type: "view", visitor: "X", visit: VX, entry: true, mins: 5, path: "/charlie", source: "referral", device: "desktop", country: null, city: "Salem", ref: "news.example" });
  await seed(c, cb, { type: "heartbeat", visitor: "X", visit: VX, mins: 4, path: "/charlie", engaged: 2000, source: "direct", device: "mobile" });
  await seed(c, cb, { type: "logo_seen", visitor: "X", visit: VX, mins: 3, sponsor: SC });
}

const ALPHA_D0_BREAKDOWNS = [
  { dimension: "city", value: "Portland", views: 2, visitors: 1, engaged_ms: 15000 },
  { dimension: "city", value: "Vancouver", views: 0, visitors: 0, engaged_ms: 7000 },
  { dimension: "city", value: "unknown", views: 1, visitors: 1, engaged_ms: 20000 },
  { dimension: "country", value: "CA", views: 0, visitors: 0, engaged_ms: 7000 },
  { dimension: "country", value: "US", views: 2, visitors: 1, engaged_ms: 15000 },
  { dimension: "country", value: "unknown", views: 1, visitors: 1, engaged_ms: 20000 },
  { dimension: "device", value: "desktop", views: 1, visitors: 1, engaged_ms: 20000 },
  { dimension: "device", value: "mobile", views: 2, visitors: 1, engaged_ms: 15000 },
  { dimension: "device", value: "tablet", views: 0, visitors: 0, engaged_ms: 7000 },
  { dimension: "path", value: "/orphan", views: 0, visitors: 0, engaged_ms: 7000 },
  { dimension: "path", value: "/roster", views: 1, visitors: 1, engaged_ms: 0 },
  { dimension: "path", value: "/schedule", views: 2, visitors: 2, engaged_ms: 35000 },
  { dimension: "referrer", value: "google.com", views: 1, visitors: 1, engaged_ms: 20000 },
  { dimension: "referrer", value: "instagram.com", views: 1, visitors: 1, engaged_ms: 15000 },
  { dimension: "source", value: "direct", views: 1, visitors: 1, engaged_ms: 7000 },
  { dimension: "source", value: "search", views: 1, visitors: 1, engaged_ms: 20000 },
  { dimension: "source", value: "social", views: 1, visitors: 1, engaged_ms: 15000 },
  { dimension: "utm_campaign", value: "c1", views: 1, visitors: 1, engaged_ms: 15000 },
  { dimension: "utm_source", value: "ig", views: 1, visitors: 1, engaged_ms: 15000 },
];

beforeEach(async () => {
  assertSafeTestEnvironment();
  db = new Client(localPostgresConfig());
  await db.connect();
  await db.query("begin");
  today = await clubToday(CLUB_IDS.alpha);
});

afterEach(async () => {
  if (db) {
    await db.query("rollback");
    await db.end();
  }
});

describe("onzio.rollup_page_telemetry", () => {
  it("computes exact totals, breakdowns and sponsor rows, excluding staff events everywhere", async () => {
    await seedAll();
    const result = await rollup();
    expect(result.days).toBe(3);
    expect(result.clubs).toBeGreaterThanOrEqual(2);

    const dateOf = async (ago: number) =>
      (await db.query("select ($1::date - $2::int)::text as d", [today, ago])).rows[0].d as string;

    expect(await totals(CLUB_IDS.alpha)).toEqual([
      { local_date: await dateOf(2), views: 0, visitors: 0, visits: 0, entries: 0, engaged_ms: 0, engaged_views: 0, dropped: 0, dropped_heartbeats: 3 },
      { local_date: await dateOf(1), views: 1, visitors: 1, visits: 1, entries: 1, engaged_ms: 0, engaged_views: 0, dropped: 4, dropped_heartbeats: 0 },
      // visitors counts view rows only: heartbeat-only visitor C is not counted.
      { local_date: today, views: 3, visitors: 2, visits: 2, entries: 2, engaged_ms: 42000, engaged_views: 3, dropped: 3, dropped_heartbeats: 5 },
    ]);

    expect(await breakdowns(CLUB_IDS.alpha, today)).toEqual(ALPHA_D0_BREAKDOWNS);
    expect(await breakdowns(CLUB_IDS.alpha, await dateOf(1))).toEqual([
      { dimension: "city", value: "Portland", views: 1, visitors: 1, engaged_ms: 0 },
      { dimension: "country", value: "US", views: 1, visitors: 1, engaged_ms: 0 },
      { dimension: "device", value: "mobile", views: 1, visitors: 1, engaged_ms: 0 },
      { dimension: "path", value: "/schedule", views: 1, visitors: 1, engaged_ms: 0 },
      { dimension: "source", value: "direct", views: 1, visitors: 1, engaged_ms: 0 },
    ]);
    expect(await breakdowns(CLUB_IDS.alpha, await dateOf(2))).toEqual([]);

    expect(await sponsors(CLUB_IDS.alpha, today)).toEqual([
      { sponsor_id: S1, logo_views: 2, logo_viewers: 2, clicks: 1 },
      { sponsor_id: S2, logo_views: 1, logo_viewers: 1, clicks: 0 },
    ]);
    expect(await sponsors(CLUB_IDS.alpha, await dateOf(1))).toEqual([{ sponsor_id: S2, logo_views: 1, logo_viewers: 1, clicks: 0 }]);

    // Staff never appear anywhere.
    await asOwner();
    expect((await db.query("select 1 from onzio.page_daily_breakdowns where club_id = $1 and value = '/staffonly'", [CLUB_IDS.alpha])).rows).toEqual([]);

    // Charlie.
    const cb = await clubToday(CLUB_IDS.charlie);
    expect(await totals(CLUB_IDS.charlie)).toEqual([
      { local_date: cb, views: 1, visitors: 1, visits: 1, entries: 1, engaged_ms: 2000, engaged_views: 1, dropped: 0, dropped_heartbeats: 0 },
    ]);
    expect(await breakdowns(CLUB_IDS.charlie, cb)).toEqual([
      { dimension: "city", value: "Salem", views: 1, visitors: 1, engaged_ms: 2000 },
      { dimension: "country", value: "unknown", views: 1, visitors: 1, engaged_ms: 2000 },
      { dimension: "device", value: "desktop", views: 1, visitors: 1, engaged_ms: 2000 },
      { dimension: "path", value: "/charlie", views: 1, visitors: 1, engaged_ms: 2000 },
      { dimension: "referrer", value: "news.example", views: 1, visitors: 1, engaged_ms: 2000 },
      { dimension: "source", value: "referral", views: 1, visitors: 1, engaged_ms: 2000 },
    ]);
    expect(await sponsors(CLUB_IDS.charlie, cb)).toEqual([{ sponsor_id: SC, logo_views: 1, logo_viewers: 1, clicks: 0 }]);
  });

  it("counts visitors from view rows only, and keeps heartbeat drops apart from dropped", async () => {
    const c = CLUB_IDS.charlie;
    const cb = await clubToday(c);
    await seed(c, cb, { type: "view", visitor: "X", visit: VX, entry: true, mins: 5, path: "/charlie" });
    await seed(c, cb, { type: "heartbeat", visitor: "X", visit: VX, mins: 4, path: "/charlie", engaged: 2000 });
    await seed(c, cb, { type: "heartbeat", visitor: "Y", visit: randomUUID(), mins: 4, path: "/charlie", engaged: 3000 });
    await seed(c, cb, { type: "logo_seen", visitor: "W", visit: randomUUID(), mins: 3, sponsor: SC });
    await seed(c, cb, { type: "click", visitor: "V", visit: randomUUID(), mins: 3, sponsor: SC });
    await drops(c, cb, 0, "visitor", 2);
    await drops(c, cb, 0, "heartbeat", 7);
    await rollup();
    expect(await totals(c)).toEqual([
      { local_date: cb, views: 1, visitors: 1, visits: 1, entries: 1, engaged_ms: 5000, engaged_views: 2, dropped: 2, dropped_heartbeats: 7 },
    ]);
  });

  it("gives a day with only heartbeat drops a totals row", async () => {
    const c = CLUB_IDS.charlie;
    const cb = await clubToday(c);
    await drops(c, cb, 0, "heartbeat", 4);
    await rollup();
    expect(await totals(c)).toEqual([
      { local_date: cb, views: 0, visitors: 0, visits: 0, entries: 0, engaged_ms: 0, engaged_views: 0, dropped: 0, dropped_heartbeats: 4 },
    ]);
  });

  it("is idempotent: a second run gives identical rows and the same rowsWritten", async () => {
    await seedAll();
    const first = await rollup();
    const before = [await allRows(CLUB_IDS.alpha), await allRows(CLUB_IDS.charlie)];
    expect(before[0].length).toBe(3 + 19 + 5 + 3);
    expect(before[1].length).toBe(1 + 6 + 1);
    const second = await rollup();
    expect(second).toEqual(first);
    expect([await allRows(CLUB_IDS.alpha), await allRows(CLUB_IDS.charlie)]).toEqual(before);
  });

  it("recomputes only the requested window and leaves older rows alone", async () => {
    await seedAll();
    await asOwner();
    await db.query("insert into onzio.page_daily_totals (club_id, local_date, views) values ($1, $2::date - 5, 999)", [CLUB_IDS.alpha, today]);
    await db.query("insert into onzio.page_daily_totals (club_id, local_date, views) values ($1, $2::date - 1, 999)", [CLUB_IDS.alpha, today]);
    await rollup(1);
    const afterOneDay = await totals(CLUB_IDS.alpha);
    expect(afterOneDay.find((row) => row.local_date !== today && row.views === 999)).toBeDefined();
    expect(afterOneDay.filter((row) => row.views === 999)).toHaveLength(2);
    await rollup();
    const afterThree = await totals(CLUB_IDS.alpha);
    expect(afterThree.filter((row) => row.views === 999)).toHaveLength(1); // only the day outside the 3-day window remains
  });

  it("leaves club B's rows correct and untouched when club A's data changes", async () => {
    await seedAll();
    await rollup();
    const charlie = await allRows(CLUB_IDS.charlie);
    const alpha = await allRows(CLUB_IDS.alpha);
    await seed(CLUB_IDS.alpha, today, { type: "view", visitor: "Z", visit: randomUUID(), entry: true, mins: 1, path: "/late" });
    await rollup();
    expect(await allRows(CLUB_IDS.charlie)).toEqual(charlie);
    expect(await allRows(CLUB_IDS.alpha)).not.toEqual(alpha);
    expect((await totals(CLUB_IDS.alpha)).find((row) => row.local_date === today)?.views).toBe(4);
  });

  it("rejects a window outside 1..7 or null as INVALID_ROLLUP_WINDOW", async () => {
    for (const days of [0, 8, -1, null]) {
      await rejects(() => rollup(days), { code: "22023", message: "INVALID_ROLLUP_WINDOW" });
    }
    expect((await rollup(1)).days).toBe(1);
    expect((await rollup(7)).days).toBe(7);
  });

  it("can be run only by the service role", async () => {
    for (const actor of [asAnon, () => asUser(USER_IDS.ownerAal2)]) {
      await actor();
      await rejects(() => db.query("select onzio.rollup_page_telemetry()"), { code: "42501" });
      await actor();
      await rejects(() => db.query("select onzio_private.rollup_page_telemetry()"), { code: "42501" });
    }
    const { rows } = await db.query(
      `select has_function_privilege('anon', 'onzio_private.rollup_page_telemetry(integer)', 'execute') as anon,
              has_function_privilege('authenticated', 'onzio_private.rollup_page_telemetry(integer)', 'execute') as authenticated,
              has_function_privilege('service_role', 'onzio_private.rollup_page_telemetry(integer)', 'execute') as service,
              has_function_privilege('anon', 'onzio.rollup_page_telemetry(integer)', 'execute') as wrapper_anon,
              has_function_privilege('authenticated', 'onzio.rollup_page_telemetry(integer)', 'execute') as wrapper_authenticated,
              has_function_privilege('service_role', 'onzio.rollup_page_telemetry(integer)', 'execute') as wrapper_service`,
    );
    expect(rows[0]).toEqual({ anon: false, authenticated: false, service: true, wrapper_anon: false, wrapper_authenticated: false, wrapper_service: true });
    expect((await rollup()).days).toBe(3);
  });

  it("shows an owner or admin only their own club's rollup rows, a non-member nothing, and no one can write", async () => {
    await seedAll();
    await rollup();
    const tables = ["onzio.page_daily_totals", "onzio.page_daily_breakdowns", "onzio.sponsor_daily_rollups"];

    for (const userId of [USER_IDS.ownerAal2, USER_IDS.adminAal2]) {
      await asUser(userId);
      for (const table of tables) {
        const { rows } = await db.query(`select distinct club_id from ${table}`);
        expect(rows.map((row) => row.club_id), table).toEqual([CLUB_IDS.alpha]);
      }
      const visible = (await db.query("select count(*)::int as n from onzio.page_daily_totals")).rows[0].n;
      expect(visible).toBe(3);
    }
    for (const userId of [USER_IDS.unaffiliated, USER_IDS.removed]) {
      await asUser(userId);
      for (const table of tables) expect((await db.query(`select 1 from ${table}`)).rows, table).toEqual([]);
    }
    await asAnon();
    await rejects(() => db.query("select 1 from onzio.page_daily_totals"), { code: "42501" });
    await asUser(USER_IDS.ownerAal2);
    await rejects(() => db.query("delete from onzio.page_daily_totals"), { code: "42501" });
    await asUser(USER_IDS.ownerAal2);
    await rejects(() => db.query("insert into onzio.sponsor_daily_rollups (club_id, local_date, sponsor_id) values ($1, current_date, gen_random_uuid())", [CLUB_IDS.alpha]), { code: "42501" });
    await asService();
    await rejects(() => db.query("delete from onzio.page_daily_breakdowns"), { code: "42501" });
  });
});

// Sponsor click/view parity (20261230130000_sponsor_click_view_parity.sql): a click counts once per
// visit that saw that sponsor's logo, so a sponsor never has more clicks than logo views. Bot and
// prefetch hits on /r/<id> are never recorded at all (tests/contracts/page-telemetry-sponsor-redirect.test.ts).
describe("onzio.rollup_page_telemetry sponsor clicks", () => {
  const SC2 = "00000000-0000-4000-8000-0000000000c2";

  it("counts a seen-then-clicked visit once, repeated clicks once, and a click without a logo view in its visit not at all", async () => {
    const c = CLUB_IDS.charlie;
    const cb = await clubToday(c);
    // Seen, then clicked: 1 view, 1 click.
    const seenClicked = randomUUID();
    await seed(c, cb, { type: "logo_seen", visitor: "P1", visit: seenClicked, mins: 20, sponsor: SC });
    await seed(c, cb, { type: "click", visitor: "P1", visit: seenClicked, mins: 19, sponsor: SC });
    // Seen once, clicked three times in the same visit: 1 view, 1 click.
    const repeated = randomUUID();
    await seed(c, cb, { type: "logo_seen", visitor: "P2", visit: repeated, mins: 18, sponsor: SC });
    for (const mins of [17, 16, 15]) await seed(c, cb, { type: "click", visitor: "P2", visit: repeated, mins, sponsor: SC });
    // Clicked with no logo view in the visit (before the dwell, blocked beacon, direct hit): 0.
    await seed(c, cb, { type: "click", visitor: "P3", visit: randomUUID(), mins: 14, sponsor: SC });
    await seed(c, cb, { type: "click", visitor: "P3b", visit: randomUUID(), mins: 14, sponsor: SC });
    // Saw another sponsor's logo, clicked this one: 0 for this one, 0 clicks for the other.
    const other = randomUUID();
    await seed(c, cb, { type: "logo_seen", visitor: "P4", visit: other, mins: 13, sponsor: SC2 });
    await seed(c, cb, { type: "click", visitor: "P4", visit: other, mins: 12, sponsor: SC });
    // A staff logo view never makes a click count.
    const staffSeen = randomUUID();
    await seed(c, cb, { type: "logo_seen", visitor: "P5", visit: staffSeen, mins: 11, sponsor: SC, staff: true });
    await seed(c, cb, { type: "click", visitor: "P5", visit: staffSeen, mins: 10, sponsor: SC });
    // Two page views in one visit saw the logo, one click: 2 views, 1 click.
    const twoPages = randomUUID();
    await seed(c, cb, { type: "logo_seen", visitor: "P6", visit: twoPages, mins: 9, sponsor: SC, path: "/" });
    await seed(c, cb, { type: "logo_seen", visitor: "P6", visit: twoPages, mins: 8, sponsor: SC, path: "/news" });
    await seed(c, cb, { type: "click", visitor: "P6", visit: twoPages, mins: 7, sponsor: SC, path: "/" });

    await rollup();
    expect(await sponsors(c, cb)).toEqual([
      { sponsor_id: SC, logo_views: 4, logo_viewers: 3, clicks: 3 },
      { sponsor_id: SC2, logo_views: 1, logo_viewers: 1, clicks: 0 },
    ]);
  });

  it("matches the click to the logo view by visit, not by the click's stored path", async () => {
    const c = CLUB_IDS.charlie;
    const cb = await clubToday(c);
    const visit = randomUUID();
    await seed(c, cb, { type: "logo_seen", visitor: "Q", visit, mins: 5, sponsor: SC, path: "/news/match-report" });
    // A missing or foreign Referer stores path '/'.
    await seed(c, cb, { type: "click", visitor: "Q", visit, mins: 4, sponsor: SC, path: "/" });
    await rollup();
    expect(await sponsors(c, cb)).toEqual([{ sponsor_id: SC, logo_views: 1, logo_viewers: 1, clicks: 1 }]);
  });

  it("never stores more clicks than logo views, whatever the click traffic", async () => {
    const c = CLUB_IDS.charlie;
    const cb = await clubToday(c);
    for (let index = 0; index < 12; index += 1) {
      const visit = randomUUID();
      const visitor = `R${index % 5}`;
      const seenSponsor = index % 2 ? SC : SC2;
      if (index % 3 === 0) await seed(c, cb, { type: "logo_seen", visitor, visit, mins: 30 - index, sponsor: seenSponsor });
      for (let click = 0; click < (index % 4) + 1; click += 1) {
        await seed(c, cb, { type: "click", visitor, visit, mins: 29 - index, sponsor: SC });
        await seed(c, cb, { type: "click", visitor, visit, mins: 29 - index, sponsor: SC2 });
      }
    }
    for (let ago = 0; ago < 3; ago += 1) {
      await seed(c, cb, { ago, type: "click", visitor: `old${ago}`, visit: randomUUID(), mins: 1, sponsor: SC });
    }
    await rollup();
    await asOwner();
    const { rows } = await db.query(
      "select local_date::text, sponsor_id::text, logo_views, clicks from onzio.sponsor_daily_rollups where club_id = $1",
      [c],
    );
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.filter((row) => row.clicks > row.logo_views)).toEqual([]);
    // Visits 0, 3, 6 and 9 saw a logo and clicked it, once each.
    expect(rows.reduce((sum, row) => sum + row.clicks, 0)).toBe(4);
  });

  it("counts a click stored before its logo view: the order of the two rows does not matter", async () => {
    const c = CLUB_IDS.charlie;
    const cb = await clubToday(c);
    const visit = randomUUID();
    // The logo_seen beacon is batched, so a real click is often stored first.
    await seed(c, cb, { type: "click", visitor: "E", visit, mins: 5, sponsor: SC });
    await seed(c, cb, { type: "logo_seen", visitor: "E", visit, mins: 4, sponsor: SC });
    await rollup();
    expect(await sponsors(c, cb)).toEqual([{ sponsor_id: SC, logo_views: 1, logo_viewers: 1, clicks: 1 }]);
  });

  it("does not count a click whose logo view is on another club-local day", async () => {
    const c = CLUB_IDS.charlie;
    const cb = await clubToday(c);
    const yesterday = (await db.query("select ($1::date - 1)::text as d", [cb])).rows[0].d as string;
    // The writer opens a new visit after club-local midnight; even under one visit id the days stay apart.
    const seenThenClicked = randomUUID();
    await seed(c, cb, { ago: 1, type: "logo_seen", visitor: "M", visit: seenThenClicked, mins: 2, sponsor: SC });
    await seed(c, cb, { ago: 0, type: "click", visitor: "M", visit: seenThenClicked, mins: 1, sponsor: SC });
    const clickedThenSeen = randomUUID();
    await seed(c, cb, { ago: 1, type: "click", visitor: "N", visit: clickedThenSeen, mins: 2, sponsor: SC2 });
    await seed(c, cb, { ago: 0, type: "logo_seen", visitor: "N", visit: clickedThenSeen, mins: 1, sponsor: SC2 });
    await rollup();
    // A day with only a click still gets its row, with nothing counted.
    expect(await sponsors(c, yesterday)).toEqual([
      { sponsor_id: SC, logo_views: 1, logo_viewers: 1, clicks: 0 },
      { sponsor_id: SC2, logo_views: 0, logo_viewers: 0, clicks: 0 },
    ]);
    expect(await sponsors(c, cb)).toEqual([
      { sponsor_id: SC, logo_views: 0, logo_viewers: 0, clicks: 0 },
      { sponsor_id: SC2, logo_views: 1, logo_viewers: 1, clicks: 0 },
    ]);
  });

  it("stays fast when one visitor floods one day with clicks", async () => {
    const c = CLUB_IDS.charlie;
    const cb = await clubToday(c);
    const visit = randomUUID();
    await seed(c, cb, { type: "logo_seen", visitor: "F", visit, mins: 60, sponsor: SC });
    await asOwner();
    // 12,000 clicks is 200 minutes at the writer's cap of 60 events a minute per visitor.
    await db.query(
      `insert into onzio.page_events (club_id, occurred_at, local_date, event_type, visitor_hash, visit_id, is_entry,
          path, source_type, device, is_staff, sponsor_id)
       select $1, now() - n * interval '100 milliseconds', $2::date, 'click', $3, $4, false,
          '/', 'direct', 'mobile', false, $5
       from generate_series(1, 12000) as n`,
      [c, cb, hash("F"), visit, SC],
    );
    // One pass takes well under a second. A logo-view lookup per click row takes many times this limit,
    // and in production a run that times out stops the rollup for every club.
    await db.query("set local statement_timeout = '5s'");
    await rollup();
    expect(await sponsors(c, cb)).toEqual([{ sponsor_id: SC, logo_views: 1, logo_viewers: 1, clicks: 1 }]);
  });

  it("never writes to the raw events", async () => {
    const c = CLUB_IDS.charlie;
    const cb = await clubToday(c);
    const visit = randomUUID();
    await seed(c, cb, { type: "logo_seen", visitor: "T", visit, mins: 3, sponsor: SC });
    await seed(c, cb, { type: "click", visitor: "T", visit, mins: 2, sponsor: SC });
    await seed(c, cb, { type: "click", visitor: "T", visit, mins: 1, sponsor: SC });
    await asOwner();
    const raw = "select to_jsonb(e) as r from onzio.page_events e where club_id = $1 order by id";
    const before = (await db.query(raw, [c])).rows;
    await rollup();
    await asOwner();
    expect((await db.query(raw, [c])).rows).toEqual(before);
  });
});

// Sponsor backfill mode of the same function (20261230130000_sponsor_click_view_parity.sql), used by the
// operator backfill script in the ops repo: owner session only, sponsor rows only, every fully retained
// club-local day through today, older days kept.
describe("onzio_private.rollup_page_telemetry sponsor backfill mode", () => {
  type Backfill = {
    clubs: number;
    days: number;
    rowsWritten: number;
    mode: string;
    windows: { clubId: string; from: string; through: string }[];
  };
  const ON = "select set_config('onzio.sponsor_rollup_backfill', 'on', true)";

  async function backfill(days = 90): Promise<Backfill> {
    await asOwner();
    await db.query(ON);
    const { rows } = await db.query("select onzio_private.rollup_page_telemetry($1::integer) as result", [days]);
    await db.query("select set_config('onzio.sponsor_rollup_backfill', 'off', true)");
    return rows[0].result;
  }

  async function dayOf(base: string, ago: number): Promise<string> {
    return (await db.query("select ($1::date - $2::int)::text as d", [base, ago])).rows[0].d;
  }

  /** The first club-local day the backfill may recompute (the migration header's formula). */
  async function firstRetainedDay(clubId: string): Promise<string> {
    await asOwner();
    return (
      await db.query(
        "select (((now() - interval '90 days' + interval '1 day') at time zone time_zone)::date + 1)::text as d from onzio.clubs where id = $1",
        [clubId],
      )
    ).rows[0].d;
  }

  /** A stored row as the old rule wrote it: every click hit counted. */
  async function staleRow(clubId: string, base: string, ago: number, logoViews: number, clicks: number): Promise<void> {
    await asOwner();
    await db.query(
      `insert into onzio.sponsor_daily_rollups (club_id, local_date, sponsor_id, logo_views, logo_viewers, clicks)
       values ($1, $2::date - $3::int, $4, $5, $5, $6)`,
      [clubId, base, ago, SC, logoViews, clicks],
    );
  }

  /** A visitor who saw the logo and clicked it three times, plus an automated click with no visit at all. */
  async function seedDay(clubId: string, base: string, ago: number): Promise<void> {
    const visit = randomUUID();
    await seed(clubId, base, { ago, type: "logo_seen", visitor: `seen${ago}`, visit, mins: 20, sponsor: SC });
    for (const mins of [19, 18, 17]) await seed(clubId, base, { ago, type: "click", visitor: `seen${ago}`, visit, mins, sponsor: SC });
    await seed(clubId, base, { ago, type: "click", visitor: `bot${ago}`, visit: randomUUID(), mins: 16, sponsor: SC, country: "DE", ref: null });
  }

  async function otherRollups(clubId: string) {
    await asOwner();
    return (
      await db.query(
        `select k, r from (
           select 't' as k, to_jsonb(t) as r from onzio.page_daily_totals t where club_id = $1
           union all select 'b', to_jsonb(b) from onzio.page_daily_breakdowns b where club_id = $1
         ) u order by k, r::text`,
        [clubId],
      )
    ).rows;
  }

  const NEW_DAY = { sponsor_id: SC, logo_views: 1, logo_viewers: 1, clicks: 1 };

  it("recomputes old and recent days with the cron's rule, keeps days not fully retained, and leaves totals, breakdowns and raw events alone", async () => {
    const c = CLUB_IDS.charlie;
    const cb = await clubToday(c);
    for (const ago of [0, 2, 30, 85, 92]) {
      await seedDay(c, cb, ago);
      await staleRow(c, cb, ago, 1, 4);
    }
    await asOwner();
    // Rows the backfill must not touch, inside the cron window too.
    for (const ago of [0, 30]) {
      await db.query("insert into onzio.page_daily_totals (club_id, local_date, views) values ($1, $2::date - $3::int, 999)", [c, cb, ago]);
      await db.query(
        "insert into onzio.page_daily_breakdowns (club_id, local_date, dimension, value, views) values ($1, $2::date - $3::int, 'path', '/stale', 7)",
        [c, cb, ago],
      );
    }
    const others = await otherRollups(c);
    const raw = "select to_jsonb(e) as r from onzio.page_events e where club_id = $1 order by id";
    const rawBefore = (await db.query(raw, [c])).rows;

    const result = await backfill();
    expect(result.mode).toBe("sponsor_backfill");
    expect(result.days).toBe(90);
    expect(result.windows).toContainEqual({ clubId: c, from: await firstRetainedDay(c), through: cb });

    for (const ago of [0, 2, 30, 85]) expect(await sponsors(c, await dayOf(cb, ago)), `day -${ago}`).toEqual([NEW_DAY]);
    // 92 days back is not fully retained: its stored row stays, even though some raw rows are left.
    expect(await sponsors(c, await dayOf(cb, 92))).toEqual([{ sponsor_id: SC, logo_views: 1, logo_viewers: 1, clicks: 4 }]);
    expect(await otherRollups(c)).toEqual(others);
    await asOwner();
    expect((await db.query(raw, [c])).rows).toEqual(rawBefore);
  });

  it("is idempotent, and the cron then agrees with it", async () => {
    const c = CLUB_IDS.charlie;
    const cb = await clubToday(c);
    for (const ago of [0, 1, 10]) await seedDay(c, cb, ago);
    const first = await backfill();
    const rows = await allRows(c);
    expect(await backfill()).toEqual(first);
    expect(await allRows(c)).toEqual(rows);
    await rollup();
    expect((await allRows(c)).filter((row) => row.k === "s")).toEqual(rows.filter((row) => row.k === "s"));
  });

  it("fixes the oldest cron-window day without any cron run first", async () => {
    const c = CLUB_IDS.charlie;
    const cb = await clubToday(c);
    // Old-rule rows from the last cron run before the migration: today and the two days before it.
    for (const ago of [0, 1, 2]) {
      await seedDay(c, cb, ago);
      await staleRow(c, cb, ago, 1, 4);
    }
    await backfill();
    for (const ago of [0, 1, 2]) expect(await sponsors(c, await dayOf(cb, ago)), `day -${ago}`).toEqual([NEW_DAY]);
  });

  it("changes nothing when its transaction is rolled back (the script's dry run)", async () => {
    const c = CLUB_IDS.charlie;
    const cb = await clubToday(c);
    await seedDay(c, cb, 5);
    await staleRow(c, cb, 5, 1, 4);
    const before = await allRows(c);
    await db.query("savepoint dry_run");
    await backfill();
    expect(await sponsors(c, await dayOf(cb, 5))).toEqual([NEW_DAY]);
    await db.query("rollback to savepoint dry_run");
    expect(await allRows(c)).toEqual(before);
  });

  it("is refused to the service role and to any SET ROLE session; the normal window stays 1..7", async () => {
    // The service role cannot widen its window with the setting, through the wrapper or directly.
    for (const call of [
      "select onzio.rollup_page_telemetry(3)",
      "select onzio.rollup_page_telemetry(30)",
      "select onzio_private.rollup_page_telemetry(30)",
    ]) {
      await rejects(async () => {
        await asService();
        await db.query(ON);
        await db.query(call);
      }, { code: "42501", message: "SPONSOR_BACKFILL_OWNER_ONLY" });
    }
    // Not even the owner role when it is reached through SET ROLE.
    await rejects(async () => {
      await asOwner();
      await db.query("set local role postgres");
      await db.query(ON);
      await db.query("select onzio_private.rollup_page_telemetry(30)");
    }, { code: "42501", message: "SPONSOR_BACKFILL_OWNER_ONLY" });
    // anon and authenticated cannot execute the function at all.
    for (const actor of [asAnon, () => asUser(USER_IDS.ownerAal2)]) {
      await rejects(async () => {
        await actor();
        await db.query(ON);
        await db.query("select onzio_private.rollup_page_telemetry(30)");
      }, { code: "42501" });
    }
    // Any other value fails safe.
    for (const value of ["yes", "true", "1", "ON"]) {
      await rejects(async () => {
        await asService();
        await db.query("select set_config('onzio.sponsor_rollup_backfill', $1, true)", [value]);
        await db.query("select onzio.rollup_page_telemetry(3)");
      }, { code: "22023", message: "INVALID_ROLLUP_MODE" });
    }
    // Off or empty: the normal mode, still 1..7, with the normal result.
    for (const value of ["off", ""]) {
      await asOwner();
      await db.query("select set_config('onzio.sponsor_rollup_backfill', $1, true)", [value]);
      expect(Object.keys(await rollup(7)).sort()).toEqual(["clubs", "days", "rowsWritten"]);
      await rejects(() => rollup(8), { code: "22023", message: "INVALID_ROLLUP_WINDOW" });
    }
  });

  it("accepts 1..90 days in backfill mode and nothing outside", async () => {
    for (const days of [0, 91, -1]) {
      await rejects(() => backfill(days), { code: "22023", message: "INVALID_ROLLUP_WINDOW" });
    }
    expect((await backfill(1)).days).toBe(1);
    expect((await backfill(90)).days).toBe(90);
  });

  // The counting-rule label: 1 = the older click rule, 2 = the rule above. The report hides the click
  // rate of any month or window with a 1 row (lib/telemetry/insights-math.ts).
  describe("rule_version", () => {
    it("is 1 for a row stored without it (every row present before the migration)", async () => {
      const c = CLUB_IDS.charlie;
      const cb = await clubToday(c);
      await staleRow(c, cb, 40, 3, 5);
      expect(await ruleVersions(c, await dayOf(cb, 40))).toEqual([{ sponsor_id: SC, rule_version: 1 }]);
    });

    it("is 2 for every row the normal rollup writes or recomputes, and 1 outside its window", async () => {
      const c = CLUB_IDS.charlie;
      const cb = await clubToday(c);
      // A brand-new day, an old-rule row in the cron window, and an old-rule row outside it.
      await seedDay(c, cb, 0);
      await seedDay(c, cb, 1);
      await staleRow(c, cb, 1, 1, 4);
      await staleRow(c, cb, 10, 1, 4);
      await rollup();
      expect(await ruleVersions(c, cb)).toEqual([{ sponsor_id: SC, rule_version: 2 }]);
      expect(await ruleVersions(c, await dayOf(cb, 1))).toEqual([{ sponsor_id: SC, rule_version: 2 }]);
      expect(await sponsors(c, await dayOf(cb, 1))).toEqual([NEW_DAY]);
      expect(await ruleVersions(c, await dayOf(cb, 10))).toEqual([{ sponsor_id: SC, rule_version: 1 }]);
    });

    it("is 2 for every row the backfill recomputes; rows on days it does not touch stay 1", async () => {
      const c = CLUB_IDS.charlie;
      const cb = await clubToday(c);
      for (const ago of [0, 30, 85, 92, 120]) await staleRow(c, cb, ago, 1, 4);
      for (const ago of [0, 30, 85, 92]) await seedDay(c, cb, ago);
      await backfill();
      for (const ago of [0, 30, 85]) {
        expect(await ruleVersions(c, await dayOf(cb, ago)), `day -${ago}`).toEqual([{ sponsor_id: SC, rule_version: 2 }]);
      }
      // Partly retained (92) and fully expired (120) days keep their old-rule rows and label.
      for (const ago of [92, 120]) {
        expect(await ruleVersions(c, await dayOf(cb, ago)), `day -${ago}`).toEqual([{ sponsor_id: SC, rule_version: 1 }]);
        expect(await sponsors(c, await dayOf(cb, ago))).toEqual([{ sponsor_id: SC, logo_views: 1, logo_viewers: 1, clicks: 4 }]);
      }
      await asOwner();
      const { rows } = await db.query(
        "select count(*)::int as n from onzio.sponsor_daily_rollups where club_id = $1 and local_date >= $2::date and rule_version <> 2",
        [c, await firstRetainedDay(c)],
      );
      expect(rows[0].n).toBe(0);
    });

    it("accepts only 1 and 2, and is never null", async () => {
      const c = CLUB_IDS.charlie;
      const cb = await clubToday(c);
      for (const value of [0, 3, -1, null]) {
        await rejects(async () => {
          await asOwner();
          await db.query(
            `insert into onzio.sponsor_daily_rollups (club_id, local_date, sponsor_id, logo_views, logo_viewers, clicks, rule_version)
             values ($1, $2::date, $3, 1, 1, 0, $4)`,
            [c, cb, SC, value],
          );
        }, { code: value === null ? "23502" : "23514" });
      }
      await staleRow(c, cb, 3, 1, 0);
      await rejects(async () => {
        await asOwner();
        await db.query("update onzio.sponsor_daily_rollups set rule_version = 3 where club_id = $1", [c]);
      }, { code: "23514", message: expect.stringContaining("sponsor_daily_rollups_rule_version") });
      for (const value of [1, 2]) {
        await asOwner();
        await db.query("update onzio.sponsor_daily_rollups set rule_version = $2 where club_id = $1", [c, value]);
        expect(await ruleVersions(c, await dayOf(cb, 3))).toEqual([{ sponsor_id: SC, rule_version: value }]);
      }
    });

    it("is readable through the table's existing select grant and RLS, with no column-level grant of its own", async () => {
      await asOwner();
      const { rows } = await db.query(
        `select grantee, privilege_type from information_schema.column_privileges
         where table_schema = 'onzio' and table_name = 'sponsor_daily_rollups' and column_name = 'rule_version'
           and grantee in ('anon', 'authenticated', 'service_role') order by grantee, privilege_type`,
      );
      // Column privileges here come only from the table-level grant: select to authenticated.
      expect(rows).toEqual([{ grantee: "authenticated", privilege_type: "SELECT" }]);
      const attacl = await db.query(
        `select a.attacl is null as none from pg_attribute a
         where a.attrelid = 'onzio.sponsor_daily_rollups'::regclass and a.attname = 'rule_version'`,
      );
      expect(attacl.rows).toEqual([{ none: true }]);
    });
  });
});
