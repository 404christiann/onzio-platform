-- Sponsor click/view parity: one-off backfill of onzio.sponsor_daily_rollups under the new click rule.
-- NOT a migration: it lives outside supabase/migrations on purpose, so no deploy, db push or db reset
-- ever applies it. Run by hand with psql, by an operator, as the database owner, only after a go.
--
-- WHAT IT DOES
--   It calls the exact function the daily cron uses, onzio_private.rollup_page_telemetry(integer) (the
--   cron calls it through onzio.rollup_page_telemetry, see lib/telemetry/rollup.ts), in its sponsor
--   backfill mode (supabase/migrations/20261230130000_sponsor_click_view_parity.sql, header). This file
--   has no counting logic of its own, so the backfill and the cron can never count differently. In that
--   mode the function, for every club:
--     * recomputes onzio.sponsor_daily_rollups for every club-local day from the first fully retained
--       day through today, including the cron's own window (today and the two days before);
--     * leaves onzio.page_daily_totals and onzio.page_daily_breakdowns as they are (this file checks
--       that and aborts if they changed);
--     * never writes onzio.page_events (raw events are only read).
--   Everything happens in ONE transaction that holds the rollup's advisory lock, so it never overlaps
--   a cron run. Idempotent: a second run recomputes the same rows from the same raw events, and its dry
--   run shows no change.
--
--   No separate cron run is needed before (or after) the backfill. Because it recomputes through today,
--   the oldest day of the cron window can no longer keep its old click count when the backfill runs
--   before the first cron run after the migration.
--
-- RETENTION EDGE
--   Raw events are kept 90 days; both retention sweeps delete rows with occurred_at older than 90 days.
--   Per club, the first recomputed day is ((now() - 90 days + 1 day) at time zone <club time zone>)::date
--   + 1, so every recomputed day began, in the club's own time zone, less than 89 days ago: a whole day
--   with at least one day of margin, even if a sweep runs meanwhile or the club's time zone changed.
--     * Older days, partly swept or fully expired, are NOT touched: they keep their stored rows (old
--       click rule). Recomputing them would undercount or erase them.
--     * The month holding the first recomputed day is reported as "partial" in the dry run; months that
--       end before it are reported as "unchanged: older than full raw retention".
--     * Stored rows of untouched days can still have more clicks than logo views; the report shows no
--       click rate for those ("Not enough data"), never one over 100%.
--
-- DRY RUN IS THE DEFAULT
--   Without -v apply=1 it runs everything and prints the result, then ROLLS BACK. That includes piping
--   or redirecting the file into psql. Only apply=1 commits; apply=0 is a dry run; any other value
--   aborts before anything runs. ON_ERROR_STOP is set below, so any error aborts the run and nothing is
--   committed. The output names clubs and sponsors only by the ids the database returns.
--
-- OPERATING STEPS (DB_URL = a direct connection as the database owner, e.g. postgres; never a role set
-- with SET ROLE: the function refuses its backfill mode then)
--   1. Confirm 20261230130000_sponsor_click_view_parity.sql is applied (supabase migration list --linked
--      shows it on the Remote side). The file refuses to run otherwise.
--   2. Dry run, and read the output:
--        psql "$DB_URL" -X -v ON_ERROR_STOP=1 -f scripts/sponsor-rollup-parity-backfill.sql \
--          > sponsor-parity-dry-run.txt
--      Check: "mode" is DRY RUN, rows outside the windows are unchanged, rows_with_more_clicks_than_views
--      inside the windows is 0, the partial and unchanged months are as expected.
--   3. Back up the rows it can replace, as CSV (all sponsor rollup rows; the table is small and this is
--      a superset of the affected rows):
--        psql "$DB_URL" -X -v ON_ERROR_STOP=1 -c "\copy (select club_id, local_date, sponsor_id, logo_views, logo_viewers, clicks from onzio.sponsor_daily_rollups order by club_id, local_date, sponsor_id) to 'sponsor_daily_rollups-before-parity.csv' with (format csv, header)"
--      Check it has a header plus one line per row of select count(*) from onzio.sponsor_daily_rollups.
--      Note the UTC date of the export (for the rollback below). Keep the file private: it holds ids.
--      Go straight on to step 4, so the backup is as fresh as possible.
--   4. Only after a go, the real run:
--        psql "$DB_URL" -X -v ON_ERROR_STOP=1 -v apply=1 -f scripts/sponsor-rollup-parity-backfill.sql \
--          > sponsor-parity-apply.txt
--      It prints the same report and ends with "APPLIED".
--   5. Run step 2 again: every recomputed row now shows old = new (idempotent).
--
-- ROLLBACK NOTES (nothing is applied automatically)
--   a. To put the stored sponsor rows back as they were before step 4, after rolling back the migration
--      itself (its header, step 1; otherwise the next cron run recounts the last 3 days with the new
--      rule), restore the CSV from step 3 in one transaction. backup_day = the UTC date of the export
--      plus one day:
--        psql "$DB_URL" -X -v ON_ERROR_STOP=1 -v backup_day=YYYY-MM-DD <<'SQL'
--        begin;
--        select pg_advisory_xact_lock(hashtextextended('onzio.rollup_page_telemetry', 0));
--        create temporary table sponsor_rollups_backup (like onzio.sponsor_daily_rollups) on commit drop;
--        \copy sponsor_rollups_backup (club_id, local_date, sponsor_id, logo_views, logo_viewers, clicks) from 'sponsor_daily_rollups-before-parity.csv' with (format csv, header)
--        delete from onzio.sponsor_daily_rollups where local_date <= :'backup_day';
--        insert into onzio.sponsor_daily_rollups select * from sponsor_rollups_backup;
--        commit;
--        SQL
--      Then run onzio.rollup_page_telemetry(7) as the service role so the days since the backup are
--      recomputed by the restored function.
--   b. Without the CSV, while raw events are still retained: after rolling back the migration, the old
--      rule can only be re-run for the last 7 days (onzio.rollup_page_telemetry(7)). Older days would
--      keep the new numbers, so take the backup in step 3.

\set ON_ERROR_STOP on

\if :{?apply}
\else
  \set apply 0
\endif

begin;

-- Fail safe: only 0 (dry run) or 1 (apply) is accepted, checked before anything else runs.
select set_config('onzio.sponsor_parity_apply', :'apply', true) as apply_requested;
do $check$
begin
  if current_setting('onzio.sponsor_parity_apply') not in ('0', '1') then
    raise exception 'apply must be 0 (dry run, the default) or 1, not %',
      current_setting('onzio.sponsor_parity_apply');
  end if;
end;
$check$;
select case when :'apply' = '1' then 'on' else 'off' end as apply_on \gset

-- The cron's lock, taken first, so no cron run changes the rollups between the snapshot and the run.
select pg_advisory_xact_lock(hashtextextended('onzio.rollup_page_telemetry', 0));

-- The migration must be applied: the shared function must have its sponsor backfill mode.
do $guard$
begin
  if position(
       'onzio.sponsor_rollup_backfill'
       in pg_get_functiondef('onzio_private.rollup_page_telemetry(integer)'::regprocedure)
     ) = 0 then
    raise exception 'apply 20261230130000_sponsor_click_view_parity.sql first';
  end if;
end;
$guard$;

-- Snapshots for the report and the safety checks (read only).
create temporary table parity_before on commit drop as
select * from onzio.sponsor_daily_rollups;

create temporary table parity_others_before on commit drop as
select
  (select md5(coalesce(string_agg(to_jsonb(t)::text, ',' order by t.club_id, t.local_date), ''))
     from onzio.page_daily_totals t) as totals,
  (select md5(coalesce(string_agg(to_jsonb(b)::text, ',' order by b.club_id, b.local_date, b.dimension, b.value), ''))
     from onzio.page_daily_breakdowns b) as breakdowns;

-- The run: the cron's own function, sponsor backfill mode, the whole retained range (it clamps each
-- club to its fully retained days).
select set_config('onzio.sponsor_rollup_backfill', 'on', true) as backfill_mode;
create temporary table parity_result on commit drop as
select onzio_private.rollup_page_telemetry(90) as result;
select set_config('onzio.sponsor_rollup_backfill', 'off', true) as backfill_mode;

create temporary table parity_windows on commit drop as
select (w ->> 'clubId')::uuid as club_id, (w ->> 'from')::date as from_day, (w ->> 'through')::date as through_day
from parity_result, jsonb_array_elements(result -> 'windows') as w;

create temporary table parity_after on commit drop as
select * from onzio.sponsor_daily_rollups;

-- Safety: page totals and breakdowns unchanged, and no sponsor row outside the windows changed.
do $safety$
begin
  if (select result ->> 'mode' from parity_result) is distinct from 'sponsor_backfill' then
    raise exception 'the rollup did not run in sponsor backfill mode';
  end if;
  if exists (
    select 1 from parity_others_before o
    where o.totals <> (select md5(coalesce(string_agg(to_jsonb(t)::text, ',' order by t.club_id, t.local_date), ''))
                         from onzio.page_daily_totals t)
       or o.breakdowns <> (select md5(coalesce(string_agg(to_jsonb(b)::text, ',' order by b.club_id, b.local_date, b.dimension, b.value), ''))
                             from onzio.page_daily_breakdowns b)
  ) then
    raise exception 'page_daily_totals or page_daily_breakdowns changed; aborting';
  end if;
  if exists (
    (select * from parity_before x
      where not exists (select 1 from parity_windows w
                        where w.club_id = x.club_id and x.local_date between w.from_day and w.through_day)
     except
     select * from parity_after x)
    union all
    (select * from parity_after x
      where not exists (select 1 from parity_windows w
                        where w.club_id = x.club_id and x.local_date between w.from_day and w.through_day)
     except
     select * from parity_before x)
  ) then
    raise exception 'a sponsor row outside the recompute windows changed; aborting';
  end if;
end;
$safety$;

\echo
\echo '== Summary =='
select
  case when :'apply_on' = 'on' then 'APPLY (commits at the end)' else 'DRY RUN (rolls back at the end)' end as mode,
  (select (result ->> 'clubs')::int from parity_result) as clubs_recomputed,
  (select count(*) from parity_before) as rows_before_total,
  (select count(*) from parity_after) as rows_after_total,
  (select count(*) from parity_before x join parity_windows w
     on w.club_id = x.club_id and x.local_date between w.from_day and w.through_day) as rows_before_in_windows,
  (select count(*) from parity_after x join parity_windows w
     on w.club_id = x.club_id and x.local_date between w.from_day and w.through_day) as rows_after_in_windows,
  (select count(*) from (select * from parity_before except select * from parity_after) d) as rows_changed_or_removed,
  (select count(*) from (select * from parity_after except select * from parity_before) d) as rows_changed_or_added,
  (select count(*) from parity_after x join parity_windows w
     on w.club_id = x.club_id and x.local_date between w.from_day and w.through_day
     where x.clicks > x.logo_views) as rows_with_more_clicks_than_views_in_windows,
  (select count(*) from parity_after x
     where x.clicks > x.logo_views
       and not exists (select 1 from parity_windows w
                       where w.club_id = x.club_id and x.local_date between w.from_day and w.through_day))
    as rows_with_more_clicks_than_views_untouched;

\echo
\echo '== Recompute window per club (club-local days, inclusive) =='
select club_id, from_day, through_day, through_day - from_day + 1 as days
from parity_windows
order by club_id;

\echo
\echo '== Months per club: recomputed, partial (oldest, partly retained) or unchanged =='
with months as (
  select club_id, date_trunc('month', local_date)::date as month_start, count(*) as rows_before
  from parity_before group by 1, 2
  union
  select w.club_id, date_trunc('month', d)::date, null
  from parity_windows w,
       generate_series(date_trunc('month', w.from_day), w.through_day, interval '1 month') as d
),
per_month as (
  select club_id, month_start, max(rows_before) as rows_before from months group by 1, 2
)
select
  m.club_id,
  to_char(m.month_start, 'YYYY-MM') as month,
  case
    when w.club_id is null then 'unchanged: club had nothing to recompute'
    when (m.month_start + interval '1 month')::date <= w.from_day then 'unchanged: older than full raw retention'
    when m.month_start >= w.from_day then 'recomputed'
    else 'partial: recomputed from ' || w.from_day || ', earlier days unchanged'
  end as coverage,
  coalesce(m.rows_before, 0) as rows_before
from per_month m
left join parity_windows w on w.club_id = m.club_id
order by m.club_id, m.month_start;

\echo
\echo '== Per sponsor and month: old vs new logo views and clicks =='
with keys as (
  select club_id, local_date, sponsor_id from parity_before
  union
  select club_id, local_date, sponsor_id from parity_after
),
joined as (
  select
    k.club_id, k.sponsor_id, date_trunc('month', k.local_date)::date as month_start,
    coalesce(b.logo_views, 0) as old_logo_views, coalesce(a.logo_views, 0) as new_logo_views,
    coalesce(b.clicks, 0) as old_clicks, coalesce(a.clicks, 0) as new_clicks
  from keys k
  left join parity_before b using (club_id, local_date, sponsor_id)
  left join parity_after a using (club_id, local_date, sponsor_id)
)
select
  j.club_id,
  j.sponsor_id,
  to_char(j.month_start, 'YYYY-MM') as month,
  case
    when w.club_id is null then 'unchanged'
    when (j.month_start + interval '1 month')::date <= w.from_day then 'unchanged'
    when j.month_start >= w.from_day then 'recomputed'
    else 'partial'
  end as coverage,
  sum(j.old_logo_views) as old_logo_views,
  sum(j.new_logo_views) as new_logo_views,
  sum(j.old_clicks) as old_clicks,
  sum(j.new_clicks) as new_clicks
from joined j
left join parity_windows w on w.club_id = j.club_id
group by j.club_id, j.sponsor_id, j.month_start, w.club_id, w.from_day
order by j.club_id, j.month_start, j.sponsor_id;

\if :apply_on
commit;
\echo 'APPLIED: onzio.sponsor_daily_rollups recomputed.'
\else
rollback;
\echo 'DRY RUN: nothing was written. Re-run with -v apply=1 only after a go.'
\endif
