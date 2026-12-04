-- PREPARED REVERT for supabase/migrations/20261203140000_grace_by_clock_decider.sql (G1.5).
-- NOT a migration. This folder is outside supabase/migrations, so `supabase db push`,
-- `supabase db reset` and the migration gate never read it. Apply it only as a new,
-- separately approved forward migration (copy it into supabase/migrations under a new
-- timestamp) or by hand, and only with an explicit "go".
--
-- WARNING: after the revert, #283's club_access_decision decides from the stored latch
-- (clubs.public_access) alone, with no clock, no extensions and no operator hold:
--   active + live/grace         open / edit
--   active + preview            prelaunch (customer view, demo/test edit)
--   active + suspended          closed (customer billing_only, demo/test edit), whatever
--                               the subscription says
--   archived / onboarding / other lifecycle as before.
-- So, at the moment of the revert:
-- * a club the clock closed reopens if its latch is still 'grace' or 'live';
-- * a club closed only by an operator hold reopens if its latch is 'grace' or 'live'
--   (the hold table is dropped; set the latch to 'suspended' first if it must stay down);
-- * a lapsed club the clock held open over a stored 'suspended' (basis clock_open, e.g.
--   a valid extension after the webhook or the cron latched it) CLOSES;
-- * a club whose latch is 'suspended' stays closed. Diverse City
--   (d7a41762-5158-496e-b415-c83c01ab5c70) stays closed because its stored latch is
--   already 'suspended' (the Dec 2 takedown, audit_events 1626), even though its hold
--   row is lost.
-- Hold data is lost on revert (the table is dropped); its history stays in
-- onzio.audit_events (club_operator_hold_set / club_operator_hold_cleared).
--
-- What it does:
-- * onzio_private.club_access_decision(uuid)       restored to #283's exact body
--                                                   (20261201020000_club_access_decider.sql)
-- * onzio_private.subscription_public_access(uuid, timestamptz)
--                                                   restored to its prior exact body
--                                                   (20260804024349_plat_102_billing_entitlement.sql)
-- * onzio_private.record_page_event(uuid, text, text)
--                                                   restored to its prior exact body
--                                                   (20261121230000_page_telemetry_rollups.sql)
-- * trigger club_subscriptions_fact_audit and onzio_private.audit_subscription_fact_change()
--                                                   dropped
-- * onzio_private.extend_club_grace(uuid, timestamptz, text, text)
--                                                   dropped: under #283 its latch reset
--                                                   would reopen a club with nothing to
--                                                   close it again
-- * onzio_private.set_club_operator_hold(uuid, text, text, text)
--                                                   dropped
-- * onzio_private.club_access_at(uuid, timestamptz)
--                                                   dropped: it reads the hold table, and
--                                                   nothing calls it once the bodies above
--                                                   are restored
-- * onzio_private.club_operator_holds              dropped (hold data lost, see above)
-- Left in place, inert: onzio_private.club_grace_extensions (its rows stay as the
-- record of what was granted) and its append-only triggers. Nothing reads or writes
-- the extensions after the revert.
-- The forward migration's only data write is the Diverse City hold row (and its
-- audit row); dropping the table removes the row, the audit row stays as history.

drop trigger if exists club_subscriptions_fact_audit on onzio.club_subscriptions;
drop function if exists onzio_private.audit_subscription_fact_change();

create or replace function onzio_private.club_access_decision(p_club_id uuid)
returns table (public_site text, admin text, reason text)
language sql
stable
security definer
set search_path = ''
as $$
  select
    case
      when club.lifecycle = 'archived' then 'closed'
      when club.lifecycle = 'onboarding' then 'prelaunch'
      when club.lifecycle = 'active' and club.public_access in ('live', 'grace') then 'open'
      when club.lifecycle = 'active' and club.public_access = 'preview' then 'prelaunch'
      else 'closed'
    end,
    case
      when club.lifecycle = 'archived' then 'none'
      when club.lifecycle = 'onboarding' then 'edit'
      when club.lifecycle = 'active' and club.public_access in ('live', 'grace') then 'edit'
      when club.lifecycle = 'active' and club.public_access = 'preview' then
        case when club.kind in ('demo', 'test') then 'edit' else 'view' end
      when club.lifecycle = 'active' and club.public_access = 'suspended' then
        case when club.kind in ('demo', 'test') then 'edit' else 'billing_only' end
      else 'none'
    end,
    case
      when club.lifecycle = 'archived' then 'archived'
      when club.lifecycle = 'onboarding' then 'onboarding'
      when club.lifecycle = 'active' and club.public_access = 'live' then 'live'
      when club.lifecycle = 'active' and club.public_access = 'grace' then 'grace'
      when club.lifecycle = 'active' and club.public_access in ('preview', 'suspended')
        and club.kind in ('demo', 'test') then 'demo_or_test'
      when club.lifecycle = 'active' and club.public_access = 'preview' then 'preview'
      when club.lifecycle = 'active' and club.public_access = 'suspended' then 'suspended'
      else 'unknown'
    end
  from onzio.clubs club
  where club.id = p_club_id;
$$;

revoke all on function onzio_private.club_access_decision(uuid) from public;
revoke all on function onzio_private.club_access_decision(uuid) from anon, authenticated;
grant execute on function onzio_private.club_access_decision(uuid) to service_role;

create or replace function onzio_private.subscription_public_access(
  p_club_id uuid,
  p_now timestamptz default now()
)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select case
    when club.lifecycle = 'archived' then 'suspended'
    when club.lifecycle = 'onboarding' then 'preview'
    else club.public_access
  end
  from onzio.clubs club
  where club.id = p_club_id;
$$;

revoke execute on function
  onzio_private.subscription_public_access(uuid, timestamptz)
from public;
grant execute on function
  onzio_private.subscription_public_access(uuid, timestamptz)
to anon, authenticated, service_role;

create or replace function onzio_private.record_page_event(
  p_club_id uuid,
  p_payload text,
  p_signature text
) returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  c_network_limit constant integer := 120;
  c_visitor_limit constant integer := 60;
  c_club_limit constant integer := 1200;
  -- Club-wide heartbeat budget: 1,500 visible tabs at one heartbeat per 15 s.
  c_heartbeat_limit constant integer := 6000;
  -- Per-network heartbeat budget: 300 visible tabs behind one network at one heartbeat per 15 s.
  c_heartbeat_network_limit constant integer := 1200;
  c_max_payload_bytes constant integer := 8192;
  c_max_skew_ms constant numeric := 300000;
  c_visit_gap constant interval := interval '30 minutes';
  c_retention constant interval := interval '90 days';
  c_retention_batch constant integer := 10000;
  c_sweep_batch constant integer := 5000;
  c_keys constant text[] := array[
    'type', 'visitorMaterial', 'networkMaterial', 'wideNetworkMaterial', 'ts', 'path', 'referrerHost', 'sourceType',
    'utmSource', 'utmMedium', 'utmCampaign', 'utmContent', 'utmTerm',
    'device', 'country', 'city', 'isStaff',
    'sponsorIds', 'sponsorId', 'engagedMs'
  ];
  c_utm constant text := '^[^[:cntrl:]]{1,100}$';
  c_uuid constant text := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
  v_now timestamptz := now();
  v_window timestamptz := date_trunc('minute', now());
  v_key bytea;
  v_expected text;
  v_valid boolean := false;
  v_event jsonb;
  v_ts numeric;
  v_type text;
  v_material text;
  v_network text;
  v_wide text;
  v_path text;
  v_referrer_host text;
  v_source_type text;
  v_device text;
  v_country text;
  v_city text;
  v_is_staff boolean;
  v_tz text;
  v_day date;
  v_salt bytea;
  v_hash text;
  v_network_bucket text;
  v_wide_bucket text;
  v_club_hits integer;
  v_hits integer;
  v_drop text;
  v_visit uuid;
  v_entry boolean;
  v_sponsors uuid[];
  v_engaged integer;
  v_engaged_num numeric;
begin
  -- Signature first: an unsigned or mis-signed call is parsed, read and written as nothing.
  if p_club_id is not null and p_payload is not null and p_signature is not null
     and octet_length(p_payload) <= c_max_payload_bytes then
    select k.key into v_key from onzio_private.telemetry_ingest_keys k where k.id = 1;
    if v_key is not null then
      v_expected := encode(
        extensions.hmac(convert_to(p_club_id::text || E'\n' || p_payload, 'UTF8'), v_key, 'sha256'),
        'hex'
      );
      -- Both sides are hashed before comparing, so timing says nothing about the signature.
      v_valid := sha256(convert_to(p_signature, 'UTF8')) = sha256(convert_to(v_expected, 'UTF8'));
    end if;
  end if;
  if not coalesce(v_valid, false) then
    return 'bad_signature';
  end if;

  begin
    v_event := p_payload::jsonb;
  exception
    when invalid_text_representation or untranslatable_character or character_not_in_repertoire then
      raise exception 'INVALID_PAGE_EVENT' using errcode = '22023', detail = 'payload';
  end;
  if jsonb_typeof(v_event) <> 'object' then
    raise exception 'INVALID_PAGE_EVENT' using errcode = '22023';
  end if;
  if exists (
    select 1 from jsonb_object_keys(v_event) as k(key) where k.key <> all (c_keys)
  ) then
    raise exception 'INVALID_PAGE_EVENT' using errcode = '22023', detail = 'unknown key';
  end if;

  -- Freshness: the route stamps ts (epoch milliseconds) and never shows the signature to a
  -- browser, so a captured call stops working five minutes later.
  if jsonb_typeof(v_event -> 'ts') is distinct from 'number' then
    raise exception 'INVALID_PAGE_EVENT' using errcode = '22023', detail = 'ts';
  end if;
  v_ts := (v_event ->> 'ts')::numeric;
  if abs(extract(epoch from v_now) * 1000 - v_ts) > c_max_skew_ms then
    return 'stale';
  end if;

  v_type := onzio_private.page_event_text(v_event, 'type', '^(view|logo_seen|click|heartbeat)$', true);
  v_material := onzio_private.page_event_text(v_event, 'visitorMaterial', '^[0-9a-f]{64}$', true);
  v_network := onzio_private.page_event_text(v_event, 'networkMaterial', '^[0-9a-f]{64}$', true);
  -- Only IPv6 callers have a wide (/48) network key; for IPv4 the route omits it (null is accepted too).
  v_wide := onzio_private.page_event_text(v_event, 'wideNetworkMaterial', '^[0-9a-f]{64}$', false);
  -- PostgreSQL regex repetition counts stop at 255, so length is checked apart.
  v_path := onzio_private.page_event_text(v_event, 'path', '^/[^[:space:][:cntrl:]]*$', true);
  if char_length(v_path) > 512 or v_path ~ '^/(admin|api)(/|$)' then
    raise exception 'INVALID_PAGE_EVENT' using errcode = '22023', detail = 'path';
  end if;
  v_referrer_host := onzio_private.page_event_text(v_event, 'referrerHost', '^[a-z0-9.-]{1,253}$', false);
  v_source_type := onzio_private.page_event_text(
    v_event, 'sourceType', '^(direct|search|social|referral|campaign|internal)$', true
  );
  v_device := onzio_private.page_event_text(v_event, 'device', '^(mobile|tablet|desktop)$', true);
  v_country := onzio_private.page_event_text(v_event, 'country', '^[A-Z]{2}$', false);
  v_city := onzio_private.page_event_text(v_event, 'city', '^[^[:cntrl:]]{1,80}$', false);
  if jsonb_typeof(v_event -> 'isStaff') is distinct from 'boolean' then
    raise exception 'INVALID_PAGE_EVENT' using errcode = '22023', detail = 'isStaff';
  end if;
  v_is_staff := (v_event ->> 'isStaff')::boolean;

  -- Per-type keys. Each type requires its own key and rejects the other two; "absent" means the
  -- key is not in the payload at all, so a present null is rejected as well.
  if v_type = 'logo_seen' then
    if jsonb_typeof(v_event -> 'sponsorIds') is distinct from 'array'
       or jsonb_array_length(v_event -> 'sponsorIds') not between 1 and 10 then
      raise exception 'INVALID_PAGE_EVENT' using errcode = '22023', detail = 'sponsorIds';
    end if;
    if exists (
      select 1
      from jsonb_array_elements(v_event -> 'sponsorIds') as el(value)
      where jsonb_typeof(el.value) <> 'string' or (el.value #>> '{}') !~* c_uuid
    ) then
      raise exception 'INVALID_PAGE_EVENT' using errcode = '22023', detail = 'sponsorIds';
    end if;
    select array_agg(distinct (el.value #>> '{}')::uuid)
    into v_sponsors
    from jsonb_array_elements(v_event -> 'sponsorIds') as el(value);
    if cardinality(v_sponsors) <> jsonb_array_length(v_event -> 'sponsorIds') then
      raise exception 'INVALID_PAGE_EVENT' using errcode = '22023', detail = 'sponsorIds';
    end if;
  elsif v_event ? 'sponsorIds' then
    raise exception 'INVALID_PAGE_EVENT' using errcode = '22023', detail = 'sponsorIds';
  end if;

  if v_type = 'click' then
    if jsonb_typeof(v_event -> 'sponsorId') is distinct from 'string'
       or (v_event ->> 'sponsorId') !~* c_uuid then
      raise exception 'INVALID_PAGE_EVENT' using errcode = '22023', detail = 'sponsorId';
    end if;
    v_sponsors := array[(v_event ->> 'sponsorId')::uuid];
  elsif v_event ? 'sponsorId' then
    raise exception 'INVALID_PAGE_EVENT' using errcode = '22023', detail = 'sponsorId';
  end if;

  if v_type = 'heartbeat' then
    if jsonb_typeof(v_event -> 'engagedMs') is distinct from 'number' then
      raise exception 'INVALID_PAGE_EVENT' using errcode = '22023', detail = 'engagedMs';
    end if;
    v_engaged_num := (v_event ->> 'engagedMs')::numeric;
    if v_engaged_num <> trunc(v_engaged_num) or v_engaged_num not between 1000 and 60000 then
      raise exception 'INVALID_PAGE_EVENT' using errcode = '22023', detail = 'engagedMs';
    end if;
    v_engaged := v_engaged_num::integer;
  elsif v_event ? 'engagedMs' then
    raise exception 'INVALID_PAGE_EVENT' using errcode = '22023', detail = 'engagedMs';
  end if;

  select club.time_zone
  into v_tz
  from onzio.clubs club
  where club.id = p_club_id
    and club.lifecycle = 'active'
    and club.public_access in ('live', 'grace');
  if not found then
    return 'not_public';
  end if;
  -- The real gate: telemetry is a paid add-on. Checked before any salt, rate
  -- window or event is written, so a club without it leaves no trace.
  if not onzio_private.club_has_addon(p_club_id, 'telemetry') then
    return 'not_entitled';
  end if;

  -- Sponsor filter (logo_seen and click): keep only sponsors that belong to this club. Nothing
  -- remains for a forged or stale id, which writes nothing at all: no salt, rate window, drop
  -- count or event.
  if v_type in ('logo_seen', 'click') then
    select coalesce(array_agg(s.id), '{}'::uuid[])
    into v_sponsors
    from onzio.site_sponsor_logos s
    where s.club_id = p_club_id and s.id = any (v_sponsors);
    if cardinality(v_sponsors) = 0 then
      return 'unknown_sponsor';
    end if;
  end if;
  v_day := (v_now at time zone v_tz)::date;

  select s.salt into v_salt
  from onzio_private.page_visitor_salts s
  where s.club_id = p_club_id and s.salt_day = v_day;
  -- A heartbeat never creates a salt: with no salt there is no visit today, so nothing is written.
  if not found and v_type = 'heartbeat' then
    return 'no_visit';
  end if;
  if not found then
    insert into onzio_private.page_visitor_salts (club_id, salt_day, salt)
    values (
      p_club_id,
      v_day,
      decode(replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''), 'hex')
    )
    on conflict (club_id, salt_day) do nothing
    returning salt into v_salt;

    if v_salt is null then
      select s.salt into strict v_salt
      from onzio_private.page_visitor_salts s
      where s.club_id = p_club_id and s.salt_day = v_day;
    else
      -- First event of the club's day: forget earlier salts so nobody can
      -- link a visitor across days, then apply raw-event retention.
      delete from onzio_private.page_visitor_salts s
      where s.club_id = p_club_id and s.salt_day < v_day;
      delete from onzio.page_events e
      where e.id in (
        select old.id
        from onzio.page_events old
        where old.club_id = p_club_id
          and old.occurred_at < v_now - c_retention
        order by old.occurred_at
        limit c_retention_batch
      );
    end if;
  end if;

  v_hash := encode(sha256(v_salt || convert_to(v_material, 'UTF8')), 'hex');
  -- The network keys are salted like the visitor hash and stored only in rate windows, under
  -- their own prefixes ('n:' the IPv4 address or IPv6 /64, 'w:' the IPv6 /48), never in page_events.
  v_network_bucket := 'n:' || encode(sha256(v_salt || convert_to(v_network, 'UTF8')), 'hex');
  if v_wide is not null then
    v_wide_bucket := 'w:' || encode(sha256(v_salt || convert_to(v_wide, 'UTF8')), 'hex');
  end if;

  -- Open-visit gate (heartbeats), before any rate window, drop count or event is written, so a rejected
  -- heartbeat spends no budget. A heartbeat is accepted only into the visitor's open visit (latest
  -- event of this visitor hash within c_visit_gap) and only when that visit began with a view, which
  -- itself passed the network and club caps. A visitor whose user agent rotates gets a new visitor hash,
  -- so has no open visit and cannot heartbeat. Accepted heartbeats keep the visit's latest event fresh,
  -- so a long read stays open. 'no_visit' is not a drop and is not counted.
  if v_type = 'heartbeat' then
    select e.visit_id into v_visit
    from onzio.page_events e
    where e.club_id = p_club_id
      and e.visitor_hash = v_hash
      and e.occurred_at > v_now - c_visit_gap
    order by e.occurred_at desc
    limit 1;
    if v_visit is null or not exists (
      select 1
      from onzio.page_events e
      where e.club_id = p_club_id
        and e.visitor_hash = v_hash
        and e.visit_id = v_visit
        and e.event_type = 'view'
    ) then
      return 'no_visit';
    end if;
  end if;

  -- What the club has already used of this minute's budget. It decides whether a network over its
  -- 120 floor is still accepted (its own count plus this must stay under 1,320). It is read once,
  -- so concurrent calls can overshoot that headroom share by the number of calls in flight; the
  -- club cap below is atomic and is never overshot.
  v_club_hits := coalesce((
    select w.hits
    from onzio_private.page_event_rate_windows w
    where w.club_id = p_club_id and w.bucket = '*' and w.window_start = v_window
  ), 0);

  -- Exit this block on the first cap that says no, remembering which one; the drop is counted once,
  -- after the block. The block has no exception clause, so it costs no subtransaction.
  <<limits>>
  begin
    -- Heartbeats only undercount engaged time, so they never touch the network, wide network or club
    -- counters that views depend on: the per-visitor cap (shared with the other types), then their
    -- own per-network cap ('hn:', keyed on the IPv6 /48 when present, else the IPv4 address or IPv6
    -- /64, like the route limiter), then their own club-wide budget on 'h:*'. Every refusal counts
    -- one drop under the reason 'heartbeat'.
    if v_type = 'heartbeat' then
      v_hits := null;
      insert into onzio_private.page_event_rate_windows as w (club_id, bucket, window_start, hits)
      values (p_club_id, v_hash, v_window, 1)
      on conflict (club_id, bucket, window_start) do update set hits = w.hits + 1
        where w.hits < c_visitor_limit
      returning w.hits into v_hits;
      if v_hits is null then
        v_drop := 'heartbeat';
        exit limits;
      end if;

      v_hits := null;
      insert into onzio_private.page_event_rate_windows as w (club_id, bucket, window_start, hits)
      values (
        p_club_id,
        'hn:' || encode(sha256(v_salt || convert_to(coalesce(v_wide, v_network), 'UTF8')), 'hex'),
        v_window,
        1
      )
      on conflict (club_id, bucket, window_start) do update set hits = w.hits + 1
        where w.hits < c_heartbeat_network_limit
      returning w.hits into v_hits;
      if v_hits is null then
        v_drop := 'heartbeat';
        exit limits;
      end if;

      v_hits := null;
      insert into onzio_private.page_event_rate_windows as w (club_id, bucket, window_start, hits)
      values (p_club_id, 'h:*', v_window, 1)
      on conflict (club_id, bucket, window_start) do update set hits = w.hits + 1
        where w.hits < c_heartbeat_limit
      returning w.hits into v_hits;
      if v_hits is null then
        v_drop := 'heartbeat';
      end if;
      exit limits;
    end if;

    -- Cap 1, per network (IPv4 address or IPv6 /64): one machine rotating user agents is still one
    -- network. Headroom share: over c_network_limit it is accepted only while its own count plus the
    -- club's count is under c_club_limit + c_network_limit, so it takes at most half of the club's
    -- remaining headroom, and its counter stops there. A counter that says no is not written
    -- again, so a flood costs reads, not row versions.
    v_hits := null;
    insert into onzio_private.page_event_rate_windows as w (club_id, bucket, window_start, hits)
    values (p_club_id, v_network_bucket, v_window, 1)
    on conflict (club_id, bucket, window_start) do update set hits = w.hits + 1
      where w.hits < c_network_limit
         or w.hits + v_club_hits < c_club_limit + c_network_limit
    returning w.hits into v_hits;
    if v_hits is null then
      v_drop := 'network';
      exit limits;
    end if;

    -- Cap 1b, per IPv6 /48 (IPv6 callers only), same headroom share: one block rotating its /64s
    -- still shares one budget. An event must pass both this and cap 1.
    if v_wide_bucket is not null then
      v_hits := null;
      insert into onzio_private.page_event_rate_windows as w (club_id, bucket, window_start, hits)
      values (p_club_id, v_wide_bucket, v_window, 1)
      on conflict (club_id, bucket, window_start) do update set hits = w.hits + 1
        where w.hits < c_network_limit
           or w.hits + v_club_hits < c_club_limit + c_network_limit
      returning w.hits into v_hits;
      if v_hits is null then
        v_drop := 'network';
        exit limits;
      end if;
    end if;

    -- Cap 2, per visitor.
    v_hits := null;
    insert into onzio_private.page_event_rate_windows as w (club_id, bucket, window_start, hits)
    values (p_club_id, v_hash, v_window, 1)
    on conflict (club_id, bucket, window_start) do update set hits = w.hits + 1
      where w.hits < c_visitor_limit
    returning w.hits into v_hits;
    if v_hits is null then
      v_drop := 'visitor';
      exit limits;
    end if;

    -- Cap 3, club-wide. Only an event that passed every cap above spends this budget.
    v_hits := null;
    insert into onzio_private.page_event_rate_windows as w (club_id, bucket, window_start, hits)
    values (p_club_id, '*', v_window, 1)
    on conflict (club_id, bucket, window_start) do update set hits = w.hits + 1
      where w.hits < c_club_limit
    returning w.hits into v_hits;
    if v_hits is null then
      v_drop := 'club';
      exit limits;
    end if;
  end limits;

  if v_drop is not null then
    -- Counted, not silent: the report can say how many views and sponsor events the abuse limits
    -- dropped; rate-limited heartbeats are counted apart, under the reason 'heartbeat'.
    insert into onzio_private.page_event_drop_counts as d (club_id, local_date, reason, dropped)
    values (p_club_id, v_day, v_drop, 1)
    on conflict (club_id, local_date, reason) do update set dropped = d.dropped + 1;
    return 'rate_limited';
  end if;
  if v_hits = 1 then
    -- A new minute for this club, on accepted traffic (this also fires when a club's heartbeat minute
    -- opens, still at most once per club per bucket per minute): prune its old counters, then run the
    -- bounded global sweep, so clubs that lost the add-on or went quiet are cleaned too.
    delete from onzio_private.page_event_rate_windows old
    where old.club_id = p_club_id and old.window_start < v_window - interval '5 minutes';
    -- Salts older than two UTC days cannot be any club's current day (offsets reach 14 hours).
    delete from onzio_private.page_visitor_salts s
    where s.salt_day < (v_now at time zone 'UTC')::date - 2;
    delete from onzio.page_events e
    where e.id in (
      select old.id
      from onzio.page_events old
      where old.occurred_at < v_now - c_retention
      order by old.occurred_at
      limit c_sweep_batch
      for update skip locked
    );
  end if;

  -- Any event type joins the visitor's open visit; only a view that opens a new visit is an entry.
  -- A heartbeat already found its open visit in the gate above.
  if v_type <> 'heartbeat' then
    select e.visit_id into v_visit
    from onzio.page_events e
    where e.club_id = p_club_id
      and e.visitor_hash = v_hash
      and e.occurred_at > v_now - c_visit_gap
    order by e.occurred_at desc
    limit 1;
  end if;
  v_entry := v_type = 'view' and v_visit is null;
  v_visit := coalesce(v_visit, gen_random_uuid());

  -- logo_seen writes one row per kept sponsor, all sharing the visit and every other field; the
  -- other types write one row (a null sponsor id for view and heartbeat).
  insert into onzio.page_events (
    club_id, occurred_at, local_date, event_type, visitor_hash, visit_id, is_entry,
    path, referrer_host, source_type,
    utm_source, utm_medium, utm_campaign, utm_content, utm_term,
    device, country, city, is_staff, sponsor_id, engaged_ms
  )
  select
    p_club_id, v_now, v_day, v_type, v_hash, v_visit, v_entry,
    v_path, v_referrer_host, v_source_type,
    onzio_private.page_event_text(v_event, 'utmSource', c_utm, false),
    onzio_private.page_event_text(v_event, 'utmMedium', c_utm, false),
    onzio_private.page_event_text(v_event, 'utmCampaign', c_utm, false),
    onzio_private.page_event_text(v_event, 'utmContent', c_utm, false),
    onzio_private.page_event_text(v_event, 'utmTerm', c_utm, false),
    v_device, v_country, v_city, v_is_staff, sp.id, v_engaged
  from unnest(
    case when v_type in ('logo_seen', 'click') then v_sponsors else array[null::uuid] end
  ) as sp(id);

  return 'recorded';
end;
$$;

revoke all on function onzio_private.record_page_event(uuid, text, text) from public;
grant execute on function onzio_private.record_page_event(uuid, text, text)
  to anon, authenticated;

-- Last, once nothing above reads them.
drop function if exists onzio_private.extend_club_grace(uuid, timestamptz, text, text);
drop function if exists onzio_private.set_club_operator_hold(uuid, text, text, text);
drop function if exists onzio_private.club_access_at(uuid, timestamptz);
drop table if exists onzio_private.club_operator_holds;

notify pgrst, 'reload schema';
