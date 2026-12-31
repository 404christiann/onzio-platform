import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// Sponsor click/view parity: a sponsor click counts once per visit that saw that sponsor's logo, so a
// sponsor can never have more clicks than logo views, and every row the rollup writes is labelled
// rule_version 2. Older days are recomputed by an operator script that lives in the private ops repo
// (never in this public repo) and calls the cron's own function in its sponsor backfill mode. There is
// no database on every machine, so this file pins the SQL itself;
// tests/database/page-telemetry-rollups.test.ts runs it in CI. The /r/<id> route keeps recording every
// hit (tests/contracts/page-telemetry-sponsor-redirect.test.ts).

const ROOT = process.cwd();
const MIGRATIONS = resolve(ROOT, "supabase/migrations");
const PARITY = "20261230130000_sponsor_click_view_parity.sql";
const ORIGINAL = "20261121230000_page_telemetry_rollups.sql";
/** Where the operator backfill script used to live. It must not be in the public repo. */
const REMOVED_BACKFILL = "scripts/sponsor-rollup-parity-backfill.sql";

const read = (path: string) => readFileSync(path, "utf8");
const migration = read(resolve(MIGRATIONS, PARITY));
const original = read(resolve(MIGRATIONS, ORIGINAL));
const migrationFiles = readdirSync(MIGRATIONS).filter((file) => file.endsWith(".sql")).sort();

/** SQL without full-line comments, whitespace collapsed. */
function normalize(sql: string): string {
  return sql
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n")
    .replace(/\s+/g, " ")
    .trim();
}

/** The full-line comments at the top of a file, before the first statement. */
function header(sql: string): string {
  const lines = sql.split("\n");
  const end = lines.findIndex((line) => line.trim() !== "" && !line.trimStart().startsWith("--"));
  return lines.slice(0, end).join("\n");
}

const DEFINES_ROLLUP = /create (or replace )?function onzio_private\.rollup_page_telemetry\(/;
const DEFINES_WRAPPER = /create (or replace )?function onzio\.rollup_page_telemetry\(/;

/** The private rollup function's definition plus its revoke and grant. */
function rollupDefinition(sql: string): string {
  // Comments go first: the new migration's rollback notes quote the old create statement.
  const text = normalize(sql);
  const start = text.search(DEFINES_ROLLUP);
  const grant = "grant execute on function onzio_private.rollup_page_telemetry(integer) to service_role;";
  const end = text.indexOf(grant, start);
  expect(start).toBeGreaterThanOrEqual(0);
  expect(end).toBeGreaterThan(start);
  return text.slice(start, end + grant.length).replace(/^create or replace function/, "create function");
}

/** The text from `from` (included) up to `to` (excluded), after `after`. */
function between(text: string, from: string, to: string, after = 0): string {
  const start = text.indexOf(from, after);
  expect(start, from).toBeGreaterThanOrEqual(0);
  const end = text.indexOf(to, start + from.length);
  expect(end, to).toBeGreaterThan(start);
  return text.slice(start, end).trim();
}

/** The old sponsor insert's counts: logo views, logo viewers, and one click per click row. */
const OLD_COUNTS = normalize(`
  count(*) filter (where e.event_type = 'logo_seen'),
  count(distinct e.visitor_hash) filter (where e.event_type = 'logo_seen'),
  count(*) filter (where e.event_type = 'click')
`);
/** Which events the sponsor rows are built from, in the old and the new statement. */
const SPONSOR_EVENTS =
  "from onzio.page_events e where e.club_id = v_club.id and not e.is_staff and e.sponsor_id is not null and e.local_date between v_start and v_today";
/** The whole new sponsor insert: one grouping per visit, then per day and sponsor. */
const NEW_SPONSOR_INSERT = normalize(`
  insert into onzio.sponsor_daily_rollups (
    club_id, local_date, sponsor_id, logo_views, logo_viewers, clicks, rule_version
  )
  select
    v_club.id, per_visit.local_date, per_visit.sponsor_id,
    sum(per_visit.seen),
    count(distinct per_visit.visitor_hash) filter (where per_visit.seen > 0),
    count(distinct per_visit.visit_id) filter (where per_visit.clicked and per_visit.seen > 0),
    2
  from (
    select
      e.local_date, e.sponsor_id, e.visitor_hash, e.visit_id,
      count(*) filter (where e.event_type = 'logo_seen') as seen,
      bool_or(e.event_type = 'click') as clicked
    from onzio.page_events e
    where e.club_id = v_club.id
      and not e.is_staff
      and e.sponsor_id is not null
      and e.local_date between v_start and v_today
    group by e.local_date, e.sponsor_id, e.visitor_hash, e.visit_id
  ) per_visit
  group by per_visit.local_date, per_visit.sponsor_id;
`);
const SPONSOR_DELETE =
  "delete from onzio.sponsor_daily_rollups r where r.club_id = v_club.id and r.local_date between v_start and v_today;";
const SPONSOR_INSERT = "insert into onzio.sponsor_daily_rollups";
const PAGES_DELETE = "delete from onzio.page_daily_totals t";
const CONTINUE = "continue when v_backfill;";

describe("sponsor click/view parity migration", () => {
  const before = rollupDefinition(original);
  const after = rollupDefinition(migration);

  it("is the latest definition of the rollup; the wrapper is the original one", () => {
    expect(PARITY.slice(0, 14) > "20261230120000").toBe(true);
    const definers = migrationFiles.filter((file) => DEFINES_ROLLUP.test(normalize(read(resolve(MIGRATIONS, file)))));
    expect(definers).toEqual([ORIGINAL, PARITY]);
    const wrappers = migrationFiles.filter((file) => DEFINES_WRAPPER.test(normalize(read(resolve(MIGRATIONS, file)))));
    expect(wrappers).toEqual([ORIGINAL]);
  });

  it("counts a click once per visit, only when the same visit saw that sponsor's logo, non-staff on both sides", () => {
    const oldSponsor = between(before, SPONSOR_INSERT, "get diagnostics");
    const newSponsor = between(after, SPONSOR_INSERT, "get diagnostics");
    expect(newSponsor).toBe(NEW_SPONSOR_INSERT);
    // Same events as before, so a day or sponsor with only clicks still gets a row and staff rows never count.
    expect(oldSponsor).toContain(`${OLD_COUNTS} ${SPONSOR_EVENTS} group by e.local_date, e.sponsor_id;`);
    expect(newSponsor).toContain(`${SPONSOR_EVENTS} group by e.local_date, e.sponsor_id, e.visitor_hash, e.visit_id )`);
    // The events are read once: no self-join, so one visitor's flood of clicks cannot make it quadratic.
    expect(newSponsor.match(/onzio\.page_events/g)).toHaveLength(1);
    expect(newSponsor).not.toMatch(/\b(exists|join|lateral)\b/);
    // No path or placement in the key: a click with a missing or foreign Referer stores path '/'.
    expect(newSponsor).not.toMatch(/path|placement/);
    // One sponsor insert, so the cron and the backfill share it.
    expect(after.split(SPONSOR_INSERT)).toHaveLength(2);
    expect(after.split(SPONSOR_DELETE)).toHaveLength(2);
  });

  it("keeps normal mode unchanged: signature, security definer, search_path, 1..7, lock, club selection, page rollups, return and grants", () => {
    const head = "create function onzio_private.rollup_page_telemetry( p_days integer default 3 ) returns jsonb language plpgsql security definer set search_path = ''";
    expect(before.startsWith(head)).toBe(true);
    expect(after.startsWith(head)).toBe(true);
    expect(after).toContain("perform pg_advisory_xact_lock(hashtextextended('onzio.rollup_page_telemetry', 0));");
    expect(after).toContain("p_days not between 1 and (case when v_backfill then 90 else 7 end)");
    // The normal club selection, word for word, guarded by "not v_backfill".
    const oldWhere = between(before, "from onzio.clubs c where", " loop ").slice("from onzio.clubs c where".length).trim();
    expect(after).toContain(`from onzio.clubs c where (not v_backfill and ( ${oldWhere} )) or (v_backfill and (`);
    // The normal window.
    expect(after).toContain("v_today := (now() at time zone v_club.time_zone)::date; v_start := v_today - (p_days - 1);");
    // page_daily_totals and page_daily_breakdowns: the same deletes and inserts, after the sponsor block.
    const oldPages = between(before, PAGES_DELETE, SPONSOR_INSERT).replace(` ${SPONSOR_DELETE}`, "");
    const newPages = between(after, PAGES_DELETE, "end loop;");
    expect(newPages).toBe(oldPages);
    expect(after.indexOf(CONTINUE)).toBeLessThan(after.indexOf(PAGES_DELETE));
    expect(after.indexOf(SPONSOR_INSERT)).toBeLessThan(after.indexOf(CONTINUE));
    // Normal return value.
    expect(after).toContain(
      "end if; return jsonb_build_object('clubs', v_clubs, 'days', p_days, 'rowsWritten', v_rows); end; $$;",
    );
    expect(after).toContain(
      "revoke all on function onzio_private.rollup_page_telemetry(integer) from public, anon, authenticated, service_role; grant execute on function onzio_private.rollup_page_telemetry(integer) to service_role;",
    );
  });

  it("turns the sponsor backfill mode on only for exactly 'on', only for a direct owner session, and fails safe on anything else", () => {
    expect(after).toContain("v_mode text := current_setting('onzio.sponsor_rollup_backfill', true);");
    expect(after).toContain(
      "if v_mode is null or v_mode in ('', 'off') then v_backfill := false; elsif v_mode = 'on' then if coalesce(current_setting('role', true), 'none') <> 'none' or not pg_has_role(session_user, current_user, 'MEMBER') then raise exception 'SPONSOR_BACKFILL_OWNER_ONLY' using errcode = '42501'; end if; v_backfill := true; else raise exception 'INVALID_ROLLUP_MODE' using errcode = '22023', detail = v_mode; end if;",
    );
    // The mode is read and checked before the window check and the lock.
    expect(after.indexOf("SPONSOR_BACKFILL_OWNER_ONLY")).toBeLessThan(after.indexOf("INVALID_ROLLUP_WINDOW"));
    // Clamped per club to fully retained days, with the one-day margin.
    expect(after).toContain("v_retained_after timestamptz := now() - interval '90 days' + interval '1 day';");
    expect(after).toContain("v_start := greatest(v_start, (v_retained_after at time zone v_club.time_zone)::date + 1);");
  });

  it("only adds rule_version and redefines the private rollup, never writes raw events, and grants nothing new", () => {
    const sql = normalize(migration);
    expect([...sql.matchAll(/create (?:or replace )?function ([^\s(]+)/g)].map((match) => match[1])).toEqual([
      "onzio_private.rollup_page_telemetry",
    ]);
    expect(sql).not.toMatch(/(update|delete from|truncate|insert into) onzio\.page_events\b/);
    // The one table change: the rule_version column, before the function that writes it.
    expect([...sql.matchAll(/\balter table [^;]+;/g)].map((match) => match[0])).toEqual([
      "alter table onzio.sponsor_daily_rollups add column rule_version smallint not null default 1 constraint sponsor_daily_rollups_rule_version check (rule_version in (1, 2));",
    ]);
    expect(sql.indexOf("add column rule_version")).toBeLessThan(sql.search(DEFINES_ROLLUP));
    expect(sql).not.toMatch(/\bdrop (table|function|column|policy)\b/);
    expect(sql).not.toMatch(/\b(create|alter) policy\b/);
    // Table-level grants already cover the new column: no table or column grant or revoke is added.
    expect([...sql.matchAll(/\bgrant [^;]+;/g)].map((match) => match[0])).toEqual([
      "grant execute on function onzio_private.rollup_page_telemetry(integer) to service_role;",
    ]);
    expect(sql).not.toMatch(/\b(grant|revoke) [^;]*\bon (table )?onzio\.sponsor_daily_rollups\b/);
    expect(sql).not.toMatch(/\b(grant|revoke) \w+ \(/);
    expect(migration).toMatch(/ROLLBACK NOTES/);
  });

  it("labels existing rows 1 and rows the rollup writes 2, in normal and backfill mode, and says how to roll it back", () => {
    const text = header(migration).replace(/\s*--\s*/g, " ");
    expect(text).toMatch(/Every existing row gets the default, 1\./);
    expect(text).toMatch(/in normal mode \(cron, service role\) and in backfill mode, is written with 2/);
    expect(text).toMatch(/Rows the backfill does not touch \(partly retained or expired days\) keep 1/);
    // Rollback: the app code and the old function first, the CSV restore, then the column.
    const notes = text.slice(text.indexOf("ROLLBACK NOTES"));
    expect(notes).toContain("alter table onzio.sponsor_daily_rollups drop column rule_version;");
    expect(notes.indexOf("Roll back the app code")).toBeLessThan(notes.indexOf("Restore the previous definition"));
    expect(notes.indexOf("Restore the previous definition")).toBeLessThan(notes.indexOf("drop column rule_version"));
    expect(notes.indexOf("CSV backup")).toBeLessThan(notes.indexOf("drop column rule_version"));
  });

  it("keeps operator steps and the backfill script's path out of the public migration", () => {
    expect(migration).not.toContain("scripts/");
    expect(migration).not.toMatch(/\bpsql\b|\\copy|OPERATING STEPS|DB_URL/);
    expect(header(migration)).toMatch(/backfill script and\s*\n--\s*its operating steps live in the private ops repo/);
  });

  it("names no club, sponsor or other id", () => {
    expect(migration).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
  });

  it("explains the automated clicks and why there is no write-time flag", () => {
    const text = header(migration).replace(/\s*--\s*/g, " ");
    expect(text).toMatch(/automated link-following/);
    expect(text).toMatch(/no page view, no logo view and no heartbeat/);
    expect(text).toMatch(/No write-time flag/);
    // What a real click can lose: it opened a new visit, or fell on the other club-local day.
    expect(text).toMatch(/after an idle gap of 30 minutes or more/);
    expect(text).toMatch(/other side of club-local midnight/);
    expect(text).toMatch(/One pass, no self-join/);
    expect(text).toMatch(/\/r\/ keeps redirecting everyone and recording every hit/);
  });
});

describe("the backfill and the cron share one function", () => {
  const after = rollupDefinition(migration);

  it("the cron calls onzio.rollup_page_telemetry, which calls onzio_private.rollup_page_telemetry", () => {
    const rollup = read(resolve(ROOT, "lib/telemetry/rollup.ts"));
    expect(rollup).toContain('service.schema("onzio").rpc("rollup_page_telemetry", { p_days: days })');
    expect(read(resolve(ROOT, "app/api/cron/telemetry-rollup/route.ts"))).toContain('from "@/lib/telemetry/rollup"');
    const wrapper = between(normalize(original), "create function onzio.rollup_page_telemetry(", "revoke all");
    expect(wrapper).toContain("as $$ select onzio_private.rollup_page_telemetry(p_days); $$;");
  });

  it("backfill mode is a setting of that same function: one sponsor delete and insert, one click rule and one label for both modes", () => {
    // The mode only widens the window and the club selection; the sponsor rows are written once.
    expect(after.split(SPONSOR_DELETE)).toHaveLength(2);
    expect(after.split(SPONSOR_INSERT)).toHaveLength(2);
    expect(after.split(NEW_SPONSOR_INSERT)).toHaveLength(2);
    // The insert sits outside any "if v_backfill" branch: it comes after the window is set and before
    // the only place the modes part, "continue when v_backfill".
    const loop = between(after, "v_clubs := v_clubs + 1;", CONTINUE);
    expect(loop).toContain(SPONSOR_INSERT);
    expect(loop).not.toMatch(/\bif\b[^;]*v_backfill/);
    expect(between(after, SPONSOR_INSERT, CONTINUE)).toContain(NEW_SPONSOR_INSERT);
    // No other migration defines a backfill mode or writes sponsor rollups with their own rule.
    const others = migrationFiles.filter((file) => file !== PARITY).map((file) => normalize(read(resolve(MIGRATIONS, file))));
    expect(others.filter((sql) => sql.includes("onzio.sponsor_rollup_backfill"))).toEqual([]);
    expect(others.filter((sql) => sql.includes("rule_version"))).toEqual([]);
  });
});

describe("the operator backfill script is not in the public repo", () => {
  /** Every file under a directory, relative to the repo root. */
  const filesUnder = (directory: string): string[] =>
    existsSync(resolve(ROOT, directory))
      ? readdirSync(resolve(ROOT, directory), { recursive: true, encoding: "utf8" }).map((file) => `${directory}/${file}`)
      : [];

  it("has no copy at its old path or anywhere under scripts/, supabase/, docs/, lib/ or tests/", () => {
    expect(existsSync(resolve(ROOT, REMOVED_BACKFILL))).toBe(false);
    const files = ["scripts", "supabase", "docs", "lib", "tests"].flatMap(filesUnder);
    expect(files.filter((file) => /parity[-_]backfill/i.test(file))).toEqual([]);
  });

  it("is not named by the migration, the rollup code or the tests that cover them", () => {
    for (const file of [
      `supabase/migrations/${PARITY}`,
      "lib/telemetry/rollup.ts",
      "lib/telemetry/insights-math.ts",
      "tests/database/page-telemetry-rollups.test.ts",
    ]) {
      expect(read(resolve(ROOT, file)), file).not.toContain("sponsor-rollup-parity-backfill");
    }
  });
});
