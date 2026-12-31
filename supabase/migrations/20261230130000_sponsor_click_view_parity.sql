-- Sponsor click/view parity: sponsor clicks are counted in the same unit as logo views, so a sponsor's
-- clicks can never exceed its logo views. Redefines onzio_private.rollup_page_telemetry(integer) only.
--
-- Why: a logo view is recorded by the browser at most once per sponsor per page view, and only after the
-- logo was at least half visible for one second and the beacon arrived (components/telemetry/logo-seen.ts).
-- A click was every non-bot, non-prefetch hit on /r/<sponsor> (app/_clubs/[slug]/r/[sponsor]/route.ts).
-- Repeated clicks, clicks before the one-second dwell, blocked or lost beacons and direct hits on /r/<id>
-- therefore produced more clicks than logo views (a click rate over 100%). Bot/prefetch filtering and the
-- club-local day were already shared by both and are unchanged.
--
-- The body below is a copy of the only earlier definition (20261121230000_page_telemetry_rollups.sql,
-- section 4) with ONE change: the clicks expression of the onzio.sponsor_daily_rollups insert. The
-- signature, default, security definer, search_path, window check, advisory lock, the deletes, the
-- page_daily_totals and page_daily_breakdowns inserts, logo_views, logo_viewers, the return value and the
-- grants are identical. The onzio.rollup_page_telemetry wrapper is not touched. Raw onzio.page_events rows
-- are only read, never updated or deleted.
--
-- New click rule: clicks = the number of distinct visits (visit_id) of that club, club-local day and
-- sponsor that have a non-staff click row AND a non-staff logo_seen row for the same club, visitor,
-- visit, sponsor and day. Repeated clicks on the same logo in one visit count once (a logo view counts
-- once per page view). A click whose visit never recorded that sponsor's logo view (clicked before the
-- one-second dwell, beacon blocked or lost, a direct or shared hit on /r/<id>, a bot with a browser user
-- agent) does not count.
--
-- Guarantee: every counted click visit has at least one logo_seen row of that sponsor on that day, and
-- distinct visits map to distinct rows, so clicks <= distinct logo-seen visits <= logo_seen rows =
-- logo_views, per club, sponsor and day, and so per month.
--
-- The key is the visit, not the page: path and placement are left out on purpose. A click row stores the
-- path of its Referer, and '/' when the Referer is missing or from another site (common with
-- target=_blank and strict referrer policies), so matching on path would drop real clicks.
--
-- A visit never spans two club-local days: the writer (onzio_private.record_page_event, last redefined in
-- 20261203140000_grace_by_clock_decider.sql) finds the open visit by visitor_hash, and visitor_hash is
-- sha256(salt of the club-local day || visitor material), with a new salt each club-local day. After
-- midnight the same person has a new visitor_hash, finds no open visit and starts a new visit_id. The
-- local_date match below is therefore implied, and is kept explicit so the per-day guarantee holds on
-- its own.
--
-- Days older than the rollup window (p_days, at most 7) keep their old click numbers until the separate,
-- manually run scripts/sponsor-rollup-parity-backfill.sql recomputes them. Nothing here backfills.
--
-- ROLLBACK NOTES (nothing here is applied automatically):
--   1. Restore the previous definition: run the "create function onzio_private.rollup_page_telemetry"
--      statement of 20261121230000_page_telemetry_rollups.sql section 4 as "create or replace function"
--      (same text; its clicks expression is count(*) filter (where e.event_type = 'click')), followed by
--      the same revoke and grant as below.
--   2. Optionally run onzio.rollup_page_telemetry(7) as the service role so the last 7 days use the old
--      count again. Older days keep whatever the backfill (if it was run) wrote; see the backfill file.
--   3. notify pgrst, 'reload schema';

create or replace function onzio_private.rollup_page_telemetry(
  p_days integer default 3
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_club record;
  v_start date;
  v_today date;
  v_clubs integer := 0;
  v_rows integer := 0;
  v_n integer;
begin
  if p_days is null or p_days not between 1 and 7 then
    raise exception 'INVALID_ROLLUP_WINDOW' using errcode = '22023', detail = coalesce(p_days::text, 'null');
  end if;

  -- One run at a time: two overlapping runs would delete and re-insert the same rows.
  perform pg_advisory_xact_lock(hashtextextended('onzio.rollup_page_telemetry', 0));

  for v_club in
    select c.id, c.time_zone
    from onzio.clubs c
    where exists (
        select 1 from onzio.page_events e
        where e.club_id = c.id
          and e.local_date between (now() at time zone c.time_zone)::date - (p_days - 1)
                               and (now() at time zone c.time_zone)::date
      )
      or exists (
        select 1 from onzio_private.page_event_drop_counts d
        where d.club_id = c.id
          and d.local_date between (now() at time zone c.time_zone)::date - (p_days - 1)
                               and (now() at time zone c.time_zone)::date
      )
  loop
    v_today := (now() at time zone v_club.time_zone)::date;
    v_start := v_today - (p_days - 1);
    v_clubs := v_clubs + 1;

    delete from onzio.page_daily_totals t
    where t.club_id = v_club.id and t.local_date between v_start and v_today;
    delete from onzio.page_daily_breakdowns b
    where b.club_id = v_club.id and b.local_date between v_start and v_today;
    delete from onzio.sponsor_daily_rollups r
    where r.club_id = v_club.id and r.local_date between v_start and v_today;

    insert into onzio.page_daily_totals (
      club_id, local_date, views, visitors, visits, entries, engaged_ms, engaged_views, dropped,
      dropped_heartbeats, computed_at
    )
    with ev as (
      select
        e.local_date,
        count(*) filter (where e.event_type = 'view') as views,
        count(distinct e.visitor_hash) filter (where e.event_type = 'view') as visitors,
        count(distinct e.visit_id) filter (where e.event_type = 'view') as visits,
        count(*) filter (where e.event_type = 'view' and e.is_entry) as entries,
        coalesce(sum(e.engaged_ms) filter (where e.event_type = 'heartbeat'), 0) as engaged_ms,
        count(distinct e.visit_id) filter (where e.event_type = 'heartbeat') as engaged_views
      from onzio.page_events e
      where e.club_id = v_club.id
        and not e.is_staff
        and e.local_date between v_start and v_today
      group by e.local_date
    ),
    dr as (
      select d.local_date,
             coalesce(sum(d.dropped) filter (where d.reason <> 'heartbeat'), 0) as dropped,
             coalesce(sum(d.dropped) filter (where d.reason = 'heartbeat'), 0) as dropped_heartbeats
      from onzio_private.page_event_drop_counts d
      where d.club_id = v_club.id
        and d.local_date between v_start and v_today
      group by d.local_date
    )
    select
      v_club.id, local_date,
      coalesce(ev.views, 0), coalesce(ev.visitors, 0), coalesce(ev.visits, 0), coalesce(ev.entries, 0),
      coalesce(ev.engaged_ms, 0), coalesce(ev.engaged_views, 0), coalesce(dr.dropped, 0),
      coalesce(dr.dropped_heartbeats, 0), now()
    from ev
    full join dr using (local_date);
    get diagnostics v_n = row_count;
    v_rows := v_rows + v_n;

    -- A heartbeat beacon carries no referrer or UTM, so it inherits every dimension value of its
    -- page view: the latest non-staff view of the same club, visit and path at or before it. Without
    -- an earlier view it uses its own fields. Views and heartbeats only; logo_seen and click rows
    -- never appear here.
    insert into onzio.page_daily_breakdowns (
      club_id, local_date, dimension, value, views, visitors, engaged_ms
    )
    with attributed as (
      select
        e.local_date, e.event_type, e.visitor_hash, e.engaged_ms,
        case when pv.found then pv.path else e.path end as path,
        case when pv.found then pv.source_type else e.source_type end as source_type,
        case when pv.found then pv.device else e.device end as device,
        case when pv.found then pv.country else e.country end as country,
        case when pv.found then pv.city else e.city end as city,
        case when pv.found then pv.referrer_host else e.referrer_host end as referrer_host,
        case when pv.found then pv.utm_campaign else e.utm_campaign end as utm_campaign,
        case when pv.found then pv.utm_source else e.utm_source end as utm_source
      from onzio.page_events e
      left join lateral (
        select true as found, v.path, v.source_type, v.device, v.country, v.city,
               v.referrer_host, v.utm_campaign, v.utm_source
        from onzio.page_events v
        where e.event_type = 'heartbeat'
          and v.club_id = e.club_id
          -- A visit belongs to one visitor; matching it lets page_events_club_visitor_idx find the view.
          and v.visitor_hash = e.visitor_hash
          and v.event_type = 'view'
          and not v.is_staff
          and v.visit_id = e.visit_id
          and v.path = e.path
          and v.occurred_at <= e.occurred_at
        order by v.occurred_at desc, v.id desc
        limit 1
      ) pv on true
      where e.club_id = v_club.id
        and not e.is_staff
        and e.event_type in ('view', 'heartbeat')
        and e.local_date between v_start and v_today
    ),
    dims as (
      select a.local_date, d.dimension, d.value, a.event_type, a.visitor_hash, a.engaged_ms
      from attributed a
      cross join lateral (
        values
          ('path', a.path),
          ('source', a.source_type),
          ('device', a.device),
          ('country', coalesce(a.country, 'unknown')),
          ('city', coalesce(a.city, 'unknown')),
          ('referrer', a.referrer_host),
          ('utm_campaign', a.utm_campaign),
          ('utm_source', a.utm_source)
      ) as d(dimension, value)
      where d.value is not null
    )
    select
      v_club.id, x.local_date, x.dimension, x.value,
      count(*) filter (where x.event_type = 'view'),
      count(distinct x.visitor_hash) filter (where x.event_type = 'view'),
      coalesce(sum(x.engaged_ms) filter (where x.event_type = 'heartbeat'), 0)
    from dims x
    group by x.local_date, x.dimension, x.value;
    get diagnostics v_n = row_count;
    v_rows := v_rows + v_n;

    -- Clicks use the logo view's unit: one per visit that saw this sponsor's logo (see the header).
    -- logo_views and logo_viewers are unchanged.
    insert into onzio.sponsor_daily_rollups (
      club_id, local_date, sponsor_id, logo_views, logo_viewers, clicks
    )
    select
      v_club.id, e.local_date, e.sponsor_id,
      count(*) filter (where e.event_type = 'logo_seen'),
      count(distinct e.visitor_hash) filter (where e.event_type = 'logo_seen'),
      count(distinct e.visit_id) filter (
        where e.event_type = 'click'
          and exists (
            select 1
            from onzio.page_events seen
            where seen.club_id = e.club_id
              -- A visit belongs to one visitor; matching it lets page_events_club_visitor_idx find the row.
              and seen.visitor_hash = e.visitor_hash
              and seen.visit_id = e.visit_id
              and seen.sponsor_id = e.sponsor_id
              and seen.local_date = e.local_date
              and seen.event_type = 'logo_seen'
              and not seen.is_staff
          )
      )
    from onzio.page_events e
    where e.club_id = v_club.id
      and not e.is_staff
      and e.sponsor_id is not null
      and e.local_date between v_start and v_today
    group by e.local_date, e.sponsor_id;
    get diagnostics v_n = row_count;
    v_rows := v_rows + v_n;
  end loop;

  return jsonb_build_object('clubs', v_clubs, 'days', p_days, 'rowsWritten', v_rows);
end;
$$;

revoke all on function onzio_private.rollup_page_telemetry(integer)
  from public, anon, authenticated, service_role;
grant execute on function onzio_private.rollup_page_telemetry(integer) to service_role;

notify pgrst, 'reload schema';
