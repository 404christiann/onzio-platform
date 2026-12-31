-- Sponsor click/view parity: sponsor clicks are counted in the same unit as logo views, so a sponsor's
-- clicks can never exceed its logo views. Adds onzio.sponsor_daily_rollups.rule_version, redefines
-- onzio_private.rollup_page_telemetry(integer), and gives it a sponsor-only backfill mode that only the
-- database owner can use.
--
-- Counting-rule label: onzio.sponsor_daily_rollups.rule_version smallint not null default 1, check
-- (rule_version in (1, 2)). 1 = the older click rule (every /r/ hit that passed the bot filter), 2 = the
-- new rule below. Every existing row gets the default, 1. Every row the rollup below writes, in normal
-- mode (cron, service role) and in backfill mode, is written with 2. Rows the backfill does not touch
-- (partly retained or expired days) keep 1. The report never shows a click rate for a month or window
-- that has a row with 1 (lib/telemetry/insights-math.ts, sponsorClickRate), so old and new rates are
-- never shown side by side. The table's existing table-level grants (select to authenticated) and its
-- RLS policy cover the new column; no column-level grant is added.
--
-- Why: a click was every hit on /r/<sponsor> (app/_clubs/[slug]/r/[sponsor]/route.ts) that passed the
-- user-agent bot and prefetch filter, and that filter is not enough: automated link-following with a
-- browser-like user agent passes it, leaving clicks with no page view, no logo view and no heartbeat in the
-- same visit. Real visitors can also click more than once in one visit (a logo view counts at most once per
-- page view, components/telemetry/logo-seen.ts), or click before the one-second dwell or with a lost beacon.
-- Any of these can give more clicks than logo views (a click rate over 100%). The new click rule below drops
-- link-following that never records a logo view.
--
-- Filtering happens here, in the derived rollup, and nowhere else: /r/ keeps redirecting everyone and
-- recording every hit, and raw onzio.page_events stay append-only. Raw events are only read here.
--
-- No write-time flag on click rows (e.g. "a visit was present"). Checked and skipped, because it is not
-- cheap: (a) telemetry is cookieless and the visit id is created inside the database writer
-- (onzio_private.record_page_event, 20261203140000_grace_by_clock_decider.sql), so the route cannot see
-- it and the writer (about 600 lines) would have to be redefined; (b) the logo_seen beacon is batched
-- (up to 2 s, or on page hide), so a real click is often stored before its own logo view and a flag
-- set at write time would be wrong for exactly those clicks; (c) historical clicks have no flag, so the
-- backfill would have to derive it from the events anyway, which the rollup's one grouping pass does.
--
-- The function below is the earlier definition (20261121230000_page_telemetry_rollups.sql, section 4)
-- with these changes only:
--   1. the onzio.sponsor_daily_rollups insert: it groups the events once per visit and then per day and
--      sponsor, for the new click rule below, and writes rule_version 2. logo_views, logo_viewers and
--      which rows are written are unchanged;
--   2. the sponsor block runs first in the club loop, then "continue when v_backfill" skips the
--      page_daily_totals and page_daily_breakdowns block (its deletes and inserts are unchanged);
--   3. the sponsor backfill mode (below), which only the database owner can turn on.
-- Normal mode (the cron and the service role) is otherwise unchanged: same signature, default, security
-- definer, search_path, 1..7 window check, advisory lock, club selection, deletes, inserts, logo_views,
-- logo_viewers, return value and grants. The onzio.rollup_page_telemetry wrapper is not touched.
--
-- Sponsor backfill mode. Turned on only by the transaction-local setting
--   select set_config('onzio.sponsor_rollup_backfill', 'on', true);
-- set by an operator's backfill script right before it calls this function. The backfill script and
-- its operating steps live in the private ops repo, not here. Then:
--   * only onzio.sponsor_daily_rollups is deleted and re-inserted (with rule_version 2);
--     page_daily_totals and page_daily_breakdowns are not touched;
--   * p_days may be 1..90, and per club the window is clamped to the club-local days whose whole day
--     is still inside raw retention, with a margin: the first day is
--       ((now() - 90 days + 1 day) at time zone <club time zone>)::date + 1,
--     so its local midnight is less than 89 days ago. The retention sweeps delete by occurred_at older
--     than 90 days, so no day in the window has lost a row, even if the sweep runs during the backfill
--     or a club's time zone changed (local_date was set at write time). Older days are not touched
--     and keep rule_version 1;
--   * clubs with sponsor events or sponsor rows in that window are recomputed;
--   * the result also has "mode": "sponsor_backfill" and "windows": [{clubId, from, through}].
-- Guard: the mode needs a direct owner session: no SET ROLE active (PostgREST always sets one for anon,
-- authenticated and service_role) and a session user that is a member of the function owner. Anyone
-- else gets SPONSOR_BACKFILL_OWNER_ONLY (42501), so the service role always keeps the normal 1..7
-- window. A setting other than unset, '', 'off' or 'on' raises INVALID_ROLLUP_MODE. anon and
-- authenticated still cannot execute either function at all.
--
-- New click rule: clicks = the number of distinct visits (visit_id) of that club, club-local day and
-- sponsor that have a non-staff click row AND a non-staff logo_seen row for the same club, visitor,
-- visit, sponsor and day. Repeated clicks on the same logo in one visit count once (a logo view counts
-- once per page view). A click whose visit never recorded that sponsor's logo view does not count: that
-- drops the automated link-following described above (no page view, logo view or heartbeat at all), and
-- also a direct or shared hit on /r/<id>, a click before the one-second dwell, and a blocked or lost
-- beacon. The raw click rows of all of them stay in onzio.page_events. The order of the two rows does not
-- matter: the logo_seen beacon is batched, so a real click is often stored before its logo view.
--
-- Also not counted, unless that sponsor's logo is seen again in the new visit: a click after an idle gap of
-- 30 minutes or more (no event from the visitor, so the writer opens a new visit), and a click on the other
-- side of club-local midnight from its logo view (a new visit on a different day, see below).
--
-- People who share one network address and one browser user agent (same phone model on a venue's Wi-Fi) are
-- one visitor to this telemetry (lib/telemetry/visitor.ts), so their clicks on a sponsor in one visit count
-- once, while each of their logo views still counts.
--
-- One pass, no self-join: the events are grouped once per (day, sponsor, visitor, visit) and those groups are
-- then summed per day and sponsor, so the cost grows with the number of events even when one visitor sends
-- thousands of clicks in a day. A lookup of the logo view per click row would grow with the square of that.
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
-- midnight the same person has a new visitor_hash, finds no open visit and starts a new visit_id. The day
-- is therefore implied by the visit, and is kept in the grouping key so the per-day guarantee holds on
-- its own.
--
-- Applying this migration changes no stored numbers; it only labels every existing row
-- rule_version 1. The cron rewrites the last 3 days (as rule_version 2) at its next run; every older
-- day keeps its old click number and rule_version 1 until the manually run backfill (ops repo)
-- recomputes every fully retained day through today. Nothing here backfills.
--
-- ROLLBACK NOTES (nothing here is applied automatically; in this order):
--   1. Roll back the app code that reads rule_version first (lib/telemetry/report-data.ts and
--      lib/telemetry/insights-data.ts select it), or step 4 breaks every sponsor report read.
--   2. Restore the previous definition: run the "create function onzio_private.rollup_page_telemetry"
--      statement of 20261121230000_page_telemetry_rollups.sql section 4 as "create or replace function"
--      (same text; its clicks expression is count(*) filter (where e.event_type = 'click'), it does not
--      name rule_version, so its rows get the default 1, and it has no backfill mode), followed by the
--      same revoke and grant as below. The backfill script then refuses to run (its guard looks for the
--      backfill mode).
--   3. If the backfill was applied, restore onzio.sponsor_daily_rollups from the CSV backup taken before
--      it, as described in the backfill script's rollback notes (ops repo). Then, whether or not the
--      backfill ran, recount every fully retained day under the old rule with the recount block in those
--      notes: the cron has written new-rule rows since this migration, and some may be in the backup. Do
--      both before step 4: the backup has a rule_version column, and step 4 removes the only mark that
--      tells the two rules apart.
--   4. Only after steps 1 to 3, drop the label (its check constraint goes with it):
--        alter table onzio.sponsor_daily_rollups drop column rule_version;
--   5. notify pgrst, 'reload schema';

-- The counting-rule label. Existing rows get 1 (the older click rule); the rollup below writes 2.
alter table onzio.sponsor_daily_rollups
  add column rule_version smallint not null default 1
    constraint sponsor_daily_rollups_rule_version check (rule_version in (1, 2));

comment on column onzio.sponsor_daily_rollups.rule_version is
  'Click counting rule of this row: 1 = older rule (every /r/ hit that passed the bot filter), 2 = one '
  'click per visit that saw the sponsor''s logo (20261230130000_sponsor_click_view_parity.sql). The '
  'report shows no click rate for a month or window with any row of 1.';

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
  v_mode text := current_setting('onzio.sponsor_rollup_backfill', true);
  v_backfill boolean;
  -- Backfill mode only: days whose local midnight is before this keep their rows (see the header).
  v_retained_after timestamptz := now() - interval '90 days' + interval '1 day';
  v_windows jsonb := '[]'::jsonb;
begin
  if v_mode is null or v_mode in ('', 'off') then
    v_backfill := false;
  elsif v_mode = 'on' then
    -- current_user here is the owner (security definer); the role setting and session_user are the
    -- caller's. Only a direct owner session, with no SET ROLE, may backfill.
    if coalesce(current_setting('role', true), 'none') <> 'none'
       or not pg_has_role(session_user, current_user, 'MEMBER') then
      raise exception 'SPONSOR_BACKFILL_OWNER_ONLY' using errcode = '42501';
    end if;
    v_backfill := true;
  else
    raise exception 'INVALID_ROLLUP_MODE' using errcode = '22023', detail = v_mode;
  end if;

  if p_days is null or p_days not between 1 and (case when v_backfill then 90 else 7 end) then
    raise exception 'INVALID_ROLLUP_WINDOW' using errcode = '22023', detail = coalesce(p_days::text, 'null');
  end if;

  -- One run at a time: two overlapping runs would delete and re-insert the same rows.
  perform pg_advisory_xact_lock(hashtextextended('onzio.rollup_page_telemetry', 0));

  for v_club in
    select c.id, c.time_zone
    from onzio.clubs c
    where (not v_backfill and (
      exists (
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
    ))
    or (v_backfill and (
      exists (
        select 1 from onzio.page_events e
        where e.club_id = c.id
          and e.sponsor_id is not null
          and e.local_date between greatest((now() at time zone c.time_zone)::date - (p_days - 1),
                                            (v_retained_after at time zone c.time_zone)::date + 1)
                               and (now() at time zone c.time_zone)::date
      )
      or exists (
        select 1 from onzio.sponsor_daily_rollups r
        where r.club_id = c.id
          and r.local_date between greatest((now() at time zone c.time_zone)::date - (p_days - 1),
                                            (v_retained_after at time zone c.time_zone)::date + 1)
                               and (now() at time zone c.time_zone)::date
      )
    ))
  loop
    v_today := (now() at time zone v_club.time_zone)::date;
    v_start := v_today - (p_days - 1);
    if v_backfill then
      -- Only club-local days that are entirely inside raw retention, with a one-day margin.
      v_start := greatest(v_start, (v_retained_after at time zone v_club.time_zone)::date + 1);
      v_windows := v_windows || jsonb_build_array(
        jsonb_build_object('clubId', v_club.id, 'from', v_start, 'through', v_today)
      );
    end if;
    v_clubs := v_clubs + 1;

    delete from onzio.sponsor_daily_rollups r
    where r.club_id = v_club.id and r.local_date between v_start and v_today;

    -- Clicks use the logo view's unit: one per visit that saw this sponsor's logo (see the header).
    -- One grouping pass per visit, then per day and sponsor; no self-join. logo_views, logo_viewers and
    -- which rows are written are as before. rule_version 2 labels the row with this click rule, in
    -- normal and backfill mode alike.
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
    get diagnostics v_n = row_count;
    v_rows := v_rows + v_n;

    -- The sponsor backfill rewrites sponsor rows only; page totals and breakdowns keep their rows.
    continue when v_backfill;

    delete from onzio.page_daily_totals t
    where t.club_id = v_club.id and t.local_date between v_start and v_today;
    delete from onzio.page_daily_breakdowns b
    where b.club_id = v_club.id and b.local_date between v_start and v_today;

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
  end loop;

  if v_backfill then
    return jsonb_build_object(
      'clubs', v_clubs, 'days', p_days, 'rowsWritten', v_rows,
      'mode', 'sponsor_backfill', 'windows', v_windows
    );
  end if;
  return jsonb_build_object('clubs', v_clubs, 'days', p_days, 'rowsWritten', v_rows);
end;
$$;

revoke all on function onzio_private.rollup_page_telemetry(integer)
  from public, anon, authenticated, service_role;
grant execute on function onzio_private.rollup_page_telemetry(integer) to service_role;

notify pgrst, 'reload schema';
