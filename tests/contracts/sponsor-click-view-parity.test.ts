import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// Sponsor click/view parity: a sponsor click counts once per visit that saw that sponsor's logo, so a
// sponsor can never have more clicks than logo views. There is no database on every machine, so this
// file pins the SQL itself; tests/database/page-telemetry-rollups.test.ts runs it in CI. Bot and
// prefetch hits on /r/<id> are not recorded at all (tests/contracts/page-telemetry-sponsor-redirect.test.ts).

const ROOT = process.cwd();
const MIGRATIONS = resolve(ROOT, "supabase/migrations");
const PARITY = "20261230130000_sponsor_click_view_parity.sql";
const ORIGINAL = "20261121230000_page_telemetry_rollups.sql";
const BACKFILL = "scripts/sponsor-rollup-parity-backfill.sql";

const read = (path: string) => readFileSync(path, "utf8");
const migration = read(resolve(MIGRATIONS, PARITY));
const original = read(resolve(MIGRATIONS, ORIGINAL));
const backfill = read(resolve(ROOT, BACKFILL));

/** SQL without full-line comments, whitespace collapsed. */
function normalize(sql: string): string {
  return sql
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n")
    .replace(/\s+/g, " ")
    .trim();
}

const DEFINES_ROLLUP = /create (or replace )?function onzio_private\.rollup_page_telemetry\(/;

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

const LOGO_VIEWERS = "count(distinct e.visitor_hash) filter (where e.event_type = 'logo_seen'),";
const OLD_CLICKS = "count(*) filter (where e.event_type = 'click')";
const NEW_CLICKS = normalize(`
  count(distinct e.visit_id) filter (
    where e.event_type = 'click'
      and exists (
        select 1
        from onzio.page_events seen
        where seen.club_id = e.club_id
          and seen.visitor_hash = e.visitor_hash
          and seen.visit_id = e.visit_id
          and seen.sponsor_id = e.sponsor_id
          and seen.local_date = e.local_date
          and seen.event_type = 'logo_seen'
          and not seen.is_staff
      )
  )
`);

/** The clicks expression: what follows logo_viewers in the sponsor rollup select. */
function clicksExpression(definition: string, from: string): string {
  const start = definition.indexOf(LOGO_VIEWERS);
  const end = definition.indexOf(from, start);
  expect(start).toBeGreaterThanOrEqual(0);
  expect(end).toBeGreaterThan(start);
  return definition.slice(start + LOGO_VIEWERS.length, end).trim();
}

describe("sponsor click/view parity migration", () => {
  const before = rollupDefinition(original);
  const after = rollupDefinition(migration);
  const SPONSOR_FROM = "from onzio.page_events e where e.club_id = v_club.id and not e.is_staff and e.sponsor_id is not null";

  it("is the latest migration and the latest definition of the rollup", () => {
    const files = readdirSync(MIGRATIONS).filter((file) => file.endsWith(".sql")).sort();
    expect(files.at(-1)).toBe(PARITY);
    expect(PARITY.slice(0, 14) > "20261230120000").toBe(true);
    const definers = files.filter((file) => DEFINES_ROLLUP.test(normalize(read(resolve(MIGRATIONS, file)))));
    expect(definers).toEqual([ORIGINAL, PARITY]);
  });

  it("counts a click once per visit, only when the same visit saw that sponsor's logo, non-staff on both sides", () => {
    expect(clicksExpression(before, SPONSOR_FROM)).toBe(OLD_CLICKS);
    expect(clicksExpression(after, SPONSOR_FROM)).toBe(NEW_CLICKS);
    // No path or placement in the key: a click with a missing or foreign Referer stores path '/'.
    expect(NEW_CLICKS).not.toMatch(/path/);
  });

  it("changes nothing else: same signature, security definer, search_path, lock, other inserts, logo views and grants", () => {
    expect(after.replace(NEW_CLICKS, OLD_CLICKS)).toBe(before);
    expect(after).toContain("create function onzio_private.rollup_page_telemetry( p_days integer default 3 ) returns jsonb language plpgsql security definer set search_path = ''");
    expect(after).toContain("perform pg_advisory_xact_lock(hashtextextended('onzio.rollup_page_telemetry', 0));");
    expect(after).toContain("count(*) filter (where e.event_type = 'logo_seen'), " + LOGO_VIEWERS);
    expect(after).toContain(
      "revoke all on function onzio_private.rollup_page_telemetry(integer) from public, anon, authenticated, service_role; grant execute on function onzio_private.rollup_page_telemetry(integer) to service_role;",
    );
  });

  it("only redefines the private rollup and never writes raw events", () => {
    const sql = normalize(migration);
    expect([...sql.matchAll(/create (?:or replace )?function ([^\s(]+)/g)].map((match) => match[1])).toEqual([
      "onzio_private.rollup_page_telemetry",
    ]);
    expect(sql).not.toMatch(/(update|delete from|truncate|insert into) onzio\.page_events\b/);
    expect(sql).not.toMatch(/\b(alter|drop) (table|function)\b/);
    expect(migration).toMatch(/ROLLBACK NOTES/);
  });
});

describe("sponsor rollup parity backfill", () => {
  const sql = normalize(backfill);

  it("lives outside supabase/ so no deploy or db push applies it", () => {
    expect(existsSync(resolve(ROOT, BACKFILL))).toBe(true);
    expect(BACKFILL.startsWith("supabase/")).toBe(false);
    expect(readdirSync(MIGRATIONS).some((file) => /parity_backfill|rollup-parity/.test(file))).toBe(false);
  });

  it("writes only sponsor_daily_rollups (and its own temporary tables), never raw events or the other rollups", () => {
    const writes = [...sql.matchAll(/\b(insert into|delete from|update|truncate)\s+([a-z_.]+)/g)].map((match) => match[2]);
    expect(new Set(writes)).toEqual(new Set(["onzio.sponsor_daily_rollups"]));
    expect(sql).not.toMatch(/\b(alter|drop|create) (table|function|index)\b/);
    for (const table of ["page_daily_totals", "page_daily_breakdowns"]) expect(sql).not.toContain(table);
  });

  it("uses the migration's exact rule, the rollup lock, the cron and retention bounds, and is a dry run by default", () => {
    expect(sql).toContain(NEW_CLICKS);
    expect(sql).toContain("count(*) filter (where e.event_type = 'logo_seen'), " + LOGO_VIEWERS);
    expect(sql).toContain("pg_advisory_xact_lock(hashtextextended('onzio.rollup_page_telemetry', 0))");
    expect(sql).toContain("e.local_date < (now() at time zone c.time_zone)::date - 2");
    expect(sql).toContain("e.local_date > ((now() - interval '90 days') at time zone c.time_zone)::date + 1");
    expect(sql).toContain("pg_get_functiondef('onzio_private.rollup_page_telemetry(integer)'::regprocedure)");
    expect(sql.endsWith("rollback;")).toBe(true);
    expect(backfill).toMatch(/ROLLBACK NOTES/);
  });

  it("names no club, sponsor or other id", () => {
    expect(backfill).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
    expect(migration).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
  });
});
