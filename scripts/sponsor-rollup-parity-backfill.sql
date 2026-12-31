-- Sponsor click/view parity: one-off backfill of onzio.sponsor_daily_rollups for days the daily rollup
-- no longer recomputes. NOT a migration: it lives outside supabase/migrations on purpose, so no deploy,
-- db push or db reset ever applies it. It is run by hand, by an operator, only after a go, as the
-- database owner (no API role has a write grant on the rollup tables).
--
-- What it does: for every club and every club-local day that is
--   * older than the cron's rollup window (the cron runs onzio.rollup_page_telemetry(3), which
--     recomputes today and the two days before it; those already use the new rule), and
--   * still fully inside the 90-day raw retention (one spare day at the old end, because the retention
--     sweep deletes by occurred_at and a partly swept day would undercount), and
--   * still has raw onzio.page_events rows (a day with none keeps its rows as they are),
-- it deletes that day's sponsor_daily_rollups rows and re-inserts logo_views, logo_viewers and clicks
-- from the raw events with exactly the rule of
-- supabase/migrations/20261230130000_sponsor_click_view_parity.sql (see its header): logo_views and
-- logo_viewers as before; clicks = distinct visits with a non-staff click that also have a non-staff
-- logo_seen of the same club, visitor, visit, sponsor and day.
--
-- What it never touches: onzio.page_events (read only), onzio.page_daily_totals,
-- onzio.page_daily_breakdowns, and days older than the raw retention (their numbers stay as they are).
--
-- Idempotent: it recomputes from the same raw rows, so a second run writes the same rows. It takes the
-- rollup's own advisory lock, so it never overlaps a cron run. It refuses to run until the migration
-- above is applied, so the cron and this file always use the same rule.
--
-- It ends with ROLLBACK, so a first run is a dry run that only prints the before/after summary. Read
-- it, then change the last line to COMMIT and run it again.
--
-- BEFORE COMMITTING, keep a copy of the rows it will replace (for the rollback below):
--   select r.* from onzio.sponsor_daily_rollups r join onzio.clubs c on c.id = r.club_id
--   where r.local_date < (now() at time zone c.time_zone)::date - 2
--     and r.local_date > ((now() - interval '90 days') at time zone c.time_zone)::date + 1;
--   (export the result as CSV).
--
-- ROLLBACK NOTES (nothing is applied automatically):
--   a. Restore from the CSV copy: for the exported (club_id, local_date) pairs, delete those
--      sponsor_daily_rollups rows and insert the exported rows back, in one transaction.
--   b. Or, while the raw events are still retained, re-run this file with the old clicks expression,
--      count(*) filter (where e.event_type = 'click'), in place of the count(distinct e.visit_id) ...
--      expression below (and without the migration guard). That reproduces the old numbers for every day
--      still inside retention.
--   Rolling back the migration itself is described in its own header.

begin;

-- Same lock as onzio_private.rollup_page_telemetry: one writer of the rollup tables at a time.
select pg_advisory_xact_lock(hashtextextended('onzio.rollup_page_telemetry', 0));

-- The new rule must already be live, or the cron and this file would disagree.
do $guard$
begin
  if position(
       'seen.sponsor_id = e.sponsor_id'
       in pg_get_functiondef('onzio_private.rollup_page_telemetry(integer)'::regprocedure)
     ) = 0 then
    raise exception 'apply 20261230130000_sponsor_click_view_parity.sql first';
  end if;
end;
$guard$;

create temporary table sponsor_parity_days on commit drop as
select distinct e.club_id, e.local_date
from onzio.page_events e
join onzio.clubs c on c.id = e.club_id
where e.local_date < (now() at time zone c.time_zone)::date - 2
  and e.local_date > ((now() - interval '90 days') at time zone c.time_zone)::date + 1;

create temporary table sponsor_parity_before on commit drop as
select r.*
from onzio.sponsor_daily_rollups r
join sponsor_parity_days d on d.club_id = r.club_id and d.local_date = r.local_date;

delete from onzio.sponsor_daily_rollups r
using sponsor_parity_days d
where r.club_id = d.club_id and r.local_date = d.local_date;

insert into onzio.sponsor_daily_rollups (
  club_id, local_date, sponsor_id, logo_views, logo_viewers, clicks
)
select
  e.club_id, e.local_date, e.sponsor_id,
  count(*) filter (where e.event_type = 'logo_seen'),
  count(distinct e.visitor_hash) filter (where e.event_type = 'logo_seen'),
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
from onzio.page_events e
join sponsor_parity_days d on d.club_id = e.club_id and d.local_date = e.local_date
where not e.is_staff
  and e.sponsor_id is not null
group by e.club_id, e.local_date, e.sponsor_id;

-- Summary, no ids: how many days and rows changed, and the totals before and after.
select
  (select count(*) from sponsor_parity_days) as days_recomputed,
  (select count(*) from sponsor_parity_before) as rows_before,
  (select count(*) from onzio.sponsor_daily_rollups r
     join sponsor_parity_days d on d.club_id = r.club_id and d.local_date = r.local_date) as rows_after,
  (select coalesce(sum(logo_views), 0) from sponsor_parity_before) as logo_views_before,
  (select coalesce(sum(r.logo_views), 0) from onzio.sponsor_daily_rollups r
     join sponsor_parity_days d on d.club_id = r.club_id and d.local_date = r.local_date) as logo_views_after,
  (select coalesce(sum(clicks), 0) from sponsor_parity_before) as clicks_before,
  (select coalesce(sum(r.clicks), 0) from onzio.sponsor_daily_rollups r
     join sponsor_parity_days d on d.club_id = r.club_id and d.local_date = r.local_date) as clicks_after,
  (select count(*) from onzio.sponsor_daily_rollups r
     join sponsor_parity_days d on d.club_id = r.club_id and d.local_date = r.local_date
     where r.clicks > r.logo_views) as rows_with_more_clicks_than_views_after;

-- Dry run by default. Change to COMMIT only after reading the summary above.
rollback;
