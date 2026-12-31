import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// Sponsor click/view parity: a sponsor click counts once per visit that saw that sponsor's logo, so a
// sponsor can never have more clicks than logo views. The backfill script recomputes older days by
// calling the cron's own function in its sponsor backfill mode. There is no database on every machine,
// so this file pins the SQL itself; tests/database/page-telemetry-rollups.test.ts runs it in CI. The
// /r/<id> route keeps recording every hit (tests/contracts/page-telemetry-sponsor-redirect.test.ts).

const ROOT = process.cwd();
const MIGRATIONS = resolve(ROOT, "supabase/migrations");
const PARITY = "20261230130000_sponsor_click_view_parity.sql";
const ORIGINAL = "20261121230000_page_telemetry_rollups.sql";
const BACKFILL = "scripts/sponsor-rollup-parity-backfill.sql";

const read = (path: string) => readFileSync(path, "utf8");
const migration = read(resolve(MIGRATIONS, PARITY));
const original = read(resolve(MIGRATIONS, ORIGINAL));
const backfill = read(resolve(ROOT, BACKFILL));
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
const SPONSOR_DELETE =
  "delete from onzio.sponsor_daily_rollups r where r.club_id = v_club.id and r.local_date between v_start and v_today;";
const SPONSOR_INSERT = "insert into onzio.sponsor_daily_rollups";
const PAGES_DELETE = "delete from onzio.page_daily_totals t";
const CONTINUE = "continue when v_backfill;";

describe("sponsor click/view parity migration", () => {
  const before = rollupDefinition(original);
  const after = rollupDefinition(migration);
  const SPONSOR_FROM = "from onzio.page_events e where e.club_id = v_club.id and not e.is_staff and e.sponsor_id is not null";

  it("is the latest migration and the latest definition of the rollup; the wrapper is the original one", () => {
    expect(migrationFiles.at(-1)).toBe(PARITY);
    expect(PARITY.slice(0, 14) > "20261230120000").toBe(true);
    const definers = migrationFiles.filter((file) => DEFINES_ROLLUP.test(normalize(read(resolve(MIGRATIONS, file)))));
    expect(definers).toEqual([ORIGINAL, PARITY]);
    const wrappers = migrationFiles.filter((file) => DEFINES_WRAPPER.test(normalize(read(resolve(MIGRATIONS, file)))));
    expect(wrappers).toEqual([ORIGINAL]);
  });

  it("counts a click once per visit, only when the same visit saw that sponsor's logo, non-staff on both sides", () => {
    const oldSponsor = between(before, SPONSOR_INSERT, "end loop;");
    const newSponsor = between(after, SPONSOR_INSERT, CONTINUE);
    expect(between(oldSponsor, LOGO_VIEWERS, SPONSOR_FROM).slice(LOGO_VIEWERS.length).trim()).toBe(OLD_CLICKS);
    expect(between(newSponsor, LOGO_VIEWERS, SPONSOR_FROM).slice(LOGO_VIEWERS.length).trim()).toBe(NEW_CLICKS);
    // The only change to the sponsor insert is the clicks expression.
    expect(newSponsor.replace(NEW_CLICKS, OLD_CLICKS)).toBe(oldSponsor);
    // No path or placement in the key: a click with a missing or foreign Referer stores path '/'.
    expect(NEW_CLICKS).not.toMatch(/path/);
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

  it("only redefines the private rollup, never writes raw events, and grants nothing new", () => {
    const sql = normalize(migration);
    expect([...sql.matchAll(/create (?:or replace )?function ([^\s(]+)/g)].map((match) => match[1])).toEqual([
      "onzio_private.rollup_page_telemetry",
    ]);
    expect(sql).not.toMatch(/(update|delete from|truncate|insert into) onzio\.page_events\b/);
    expect(sql).not.toMatch(/\b(alter|drop) (table|function)\b/);
    expect([...sql.matchAll(/\bgrant [^;]+;/g)].map((match) => match[0])).toEqual([
      "grant execute on function onzio_private.rollup_page_telemetry(integer) to service_role;",
    ]);
    expect(migration).toMatch(/ROLLBACK NOTES/);
  });

  it("explains the automated clicks and why there is no write-time flag", () => {
    const text = header(migration).replace(/\s*--\s*/g, " ");
    expect(text).toMatch(/automated link-following/);
    expect(text).toMatch(/no page view, no logo view and no heartbeat/);
    expect(text).toMatch(/No write-time flag/);
    expect(text).toMatch(/\/r\/ keeps redirecting everyone and recording every hit/);
  });
});

describe("the backfill and the cron share one function", () => {
  const sql = normalize(backfill);

  it("the cron calls onzio.rollup_page_telemetry, which calls onzio_private.rollup_page_telemetry", () => {
    const rollup = read(resolve(ROOT, "lib/telemetry/rollup.ts"));
    expect(rollup).toContain('service.schema("onzio").rpc("rollup_page_telemetry", { p_days: days })');
    expect(read(resolve(ROOT, "app/api/cron/telemetry-rollup/route.ts"))).toContain('from "@/lib/telemetry/rollup"');
    const wrapper = between(normalize(original), "create function onzio.rollup_page_telemetry(", "revoke all");
    expect(wrapper).toContain("as $$ select onzio_private.rollup_page_telemetry(p_days); $$;");
  });

  it("the backfill calls that same function in backfill mode and has no counting logic of its own", () => {
    expect(sql).toContain(
      "select set_config('onzio.sponsor_rollup_backfill', 'on', true) as backfill_mode; create temporary table parity_result on commit drop as select onzio_private.rollup_page_telemetry(90) as result; select set_config('onzio.sponsor_rollup_backfill', 'off', true) as backfill_mode;",
    );
    expect(sql.match(/rollup_page_telemetry\(\d+\)/g)).toEqual(["rollup_page_telemetry(90)"]);
    // No click rule, no raw events, no writes of its own (only temporary tables).
    for (const banned of ["page_events", "event_type", "visit_id", "visitor_hash", "logo_seen", "count(distinct"]) {
      expect(sql, banned).not.toContain(banned);
    }
    expect(sql).not.toMatch(/\b(insert into|delete from|update|truncate)\b/);
    expect(sql).not.toMatch(/\b(alter|drop) (table|function|index|view|schema)\b/);
    expect(sql).not.toMatch(/\bcreate (table|function|index|or replace)\b/);
  });
});

describe("sponsor rollup parity backfill script", () => {
  const sql = normalize(backfill);
  const top = header(backfill);

  it("lives outside supabase/ so no deploy or db push applies it", () => {
    expect(existsSync(resolve(ROOT, BACKFILL))).toBe(true);
    expect(BACKFILL.startsWith("supabase/")).toBe(false);
    expect(migrationFiles.some((file) => /parity_backfill|rollup-parity/.test(file))).toBe(false);
  });

  it("aborts on error and is a dry run unless apply=1; any other value fails before anything runs", () => {
    expect(sql.startsWith("\\set ON_ERROR_STOP on \\if :{?apply} \\else \\set apply 0 \\endif begin;")).toBe(true);
    expect(sql).toContain("if current_setting('onzio.sponsor_parity_apply') not in ('0', '1') then raise exception");
    expect(sql).toContain("select case when :'apply' = '1' then 'on' else 'off' end as apply_on \\gset");
    // The validation comes before the lock and the run.
    expect(sql.indexOf("not in ('0', '1')")).toBeLessThan(sql.indexOf("pg_advisory_xact_lock"));
    expect(sql.indexOf("not in ('0', '1')")).toBeLessThan(sql.indexOf("rollup_page_telemetry(90)"));
    // The only commit is behind the apply switch; otherwise it rolls back.
    expect(sql.match(/\bcommit;/g)).toHaveLength(1);
    expect(sql).toMatch(/\\if :apply_on commit; \\echo '[^']*' \\else rollback; \\echo '[^']*' \\endif$/);
  });

  it("checks the migration, takes the cron's lock, and aborts if anything but the recomputed sponsor rows changed", () => {
    expect(sql).toContain("pg_get_functiondef('onzio_private.rollup_page_telemetry(integer)'::regprocedure)");
    expect(sql).toContain("'onzio.sponsor_rollup_backfill' in pg_get_functiondef");
    expect(sql.indexOf("pg_advisory_xact_lock(hashtextextended('onzio.rollup_page_telemetry', 0))")).toBeLessThan(
      sql.indexOf("create temporary table parity_before"),
    );
    expect(sql).toContain("raise exception 'page_daily_totals or page_daily_breakdowns changed; aborting'");
    expect(sql).toContain("raise exception 'a sponsor row outside the recompute windows changed; aborting'");
    expect(sql).toContain("raise exception 'the rollup did not run in sponsor backfill mode'");
  });

  it("reports before/after rows and per-sponsor, per-month old vs new logo views and clicks, with partial and unchanged months", () => {
    for (const column of ["rows_before_total", "rows_after_total", "rows_with_more_clicks_than_views_in_windows"]) {
      expect(sql).toContain(` as ${column}`);
    }
    for (const column of ["old_logo_views", "new_logo_views", "old_clicks", "new_clicks"]) {
      expect(sql).toContain(`sum(j.${column}) as ${column}`);
    }
    expect(sql).toContain("'unchanged: older than full raw retention'");
    expect(sql).toContain("'partial: recomputed from '");
  });

  it("documents the numbered operating steps, exact commands, retention edge, cron window and rollback", () => {
    expect(top).toMatch(/OPERATING STEPS/);
    const steps = [...top.matchAll(/^-- {3}(\d)\. /gm)].map((match) => Number(match[1]));
    expect(steps).toEqual([1, 2, 3, 4, 5]);
    expect(top).toContain("psql \"$DB_URL\" -X -v ON_ERROR_STOP=1 -f scripts/sponsor-rollup-parity-backfill.sql");
    expect(top).toContain("psql \"$DB_URL\" -X -v ON_ERROR_STOP=1 -v apply=1 -f scripts/sponsor-rollup-parity-backfill.sql");
    expect(top).toMatch(/\\copy \(select club_id, local_date, sponsor_id, logo_views, logo_viewers, clicks from onzio\.sponsor_daily_rollups[^)]*\) to '[^']+\.csv' with \(format csv, header\)/);
    expect(top.indexOf("Dry run")).toBeLessThan(top.indexOf("Back up"));
    expect(top.indexOf("Back up")).toBeLessThan(top.indexOf("Only after a go"));
    expect(top).toMatch(/No separate cron run is needed before/);
    expect(top).toMatch(/RETENTION EDGE/);
    expect(top).toMatch(/ROLLBACK NOTES/);
  });

  it("names no club, sponsor or other id", () => {
    const uuid = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
    expect(backfill).not.toMatch(uuid);
    expect(migration).not.toMatch(uuid);
  });
});
