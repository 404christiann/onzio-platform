-- G1.5: the database closes a customer club's public site when its grace ends.
-- Design: plans/grace-by-clock-2026-12-03.md (sections 3, 4, 5, 6, 10).
-- Stacked on 20261201020000_club_access_decider.sql (#283). Forward-only and
-- additive: two new private tables, new private functions, three function
-- bodies replaced, one trigger. No column is added to or changed on any
-- existing table, and no existing row is rewritten. The only data written is
-- the one-club operator hold backfill at the end (section 8), which does
-- nothing on a database without that club.
--
-- The decider (club_access_at) is the only authority. A stored
-- clubs.public_access = 'suspended' never closes a club on its own, lapsed or
-- not. After this migration a club is closed only by: archived or kind rules,
-- the preview hold, the operator hold, or the billing clock (a lapsed
-- subscription past greatest(paid_through, grace_ends_at, a valid extension)).
-- The stored suspended value is a cache the webhook and cron write; it cannot
-- close a paying club, and it cannot undo an extension. An operator who wants
-- a club down on purpose uses onzio_private.set_club_operator_hold, which beats
-- the clock and every extension.
--
-- Objects:
-- * onzio_private.club_grace_extensions            new table: append-only operator grace
--                                                   extensions. RLS on, no policies;
--                                                   select and insert for service_role only.
-- * onzio_private.club_operator_holds              new table: at most one explicit operator
--                                                   hold per club (kind 'operator_suspend').
--                                                   RLS on, no policies; select for
--                                                   service_role only; written only by
--                                                   set_club_operator_hold. A row is the hold;
--                                                   clearing deletes it and onzio.audit_events
--                                                   keeps the history. Private on purpose:
--                                                   anon and authenticated have table-level
--                                                   select on onzio.clubs (clubs_public_read),
--                                                   so a column there would expose the reason
--                                                   and actor through PostgREST.
-- * onzio_private.set_club_operator_hold(uuid, text, text, text)
--                                                   new: sets ('operator_suspend') or clears
--                                                   (null) the hold, audited
--                                                   (club_operator_hold_set / _cleared).
--                                                   service_role only, no onzio wrapper.
-- * onzio_private.club_grace_extensions_append_only new trigger function, and the triggers
--                                                   club_grace_extensions_append_only (before
--                                                   update or delete, per row) and
--                                                   club_grace_extensions_no_truncate: updates
--                                                   and truncates always raise; a delete raises
--                                                   unless the club row is already gone (the
--                                                   on delete cascade from onzio.clubs, which
--                                                   onzio_private.purge_archived_club relies on).
-- * onzio_private.club_access_at(uuid, timestamptz) new: the only place the access rules live.
--                                                   Returns (public_site, admin, reason, basis).
-- * onzio_private.club_access_decision(uuid)        replaced: club_access_at(p_club_id, now())
--                                                   without basis. Same signature and grants.
-- * onzio_private.subscription_public_access(uuid, timestamptz)
--                                                   replaced: built on club_access_at(p_club_id,
--                                                   p_now), so onzio.get_club_runtime_access
--                                                   (unchanged) gets the clock. Same signature,
--                                                   default, volatility and grants.
-- * onzio_private.record_page_event(uuid, text, text)
--                                                   replaced: the latest body (20261121230000)
--                                                   verbatim except one predicate, which now asks
--                                                   club_access_decision for public_site = 'open'.
--                                                   Same signature, grants and onzio wrapper.
-- * onzio_private.extend_club_grace(uuid, timestamptz, text, text)
--                                                   new: the one audited way to extend grace.
--                                                   service_role only, no onzio wrapper.
--                                                   Refuses a held club (CLUB_OPERATOR_HELD).
-- * onzio_private.audit_subscription_fact_change()  new trigger function, and the trigger
--                                                   club_subscriptions_fact_audit (after update
--                                                   of grace_ends_at, paid_through, status):
--                                                   one billing_subscription_fact_changed audit
--                                                   row per changed row. Never raises.
--
-- Unchanged on purpose: onzio_private.club_public_access, onzio_private.club_access,
-- their onzio wrappers, is_publicly_accessible and can_mutate_content keep #283's
-- text; they read club_access_decision, so they get the clock through it.
-- apply_stripe_projection is not changed: it cannot touch an extension or a hold
-- because both live in their own tables. run_billing_lifecycle is not changed
-- either: its latch write ('suspended' past grace_ends_at) is now only a
-- cosmetic cache for a lapsed club, because the clock decides.
--
-- Data: section 8 sets the operator hold on Diverse City
-- (d7a41762-5158-496e-b415-c83c01ab5c70) to record the Dec 2 manual takedown
-- (audit_events id 1626) as an explicit hold. Idempotent; a no-op where that
-- club row does not exist (local and CI databases).
--
-- Apply-time verification (read-only, after this migration applies, before
-- treating the go as successful). Expected result: 0 rows, because Diverse
-- City is backfilled to a hold and a stored 'suspended' alone no longer
-- closes anyone. If the select returns any row, stop.
--
--   select club.id, club.slug, club.lifecycle, club.kind, club.public_access,
--          subscription.status, subscription.paid_through, subscription.grace_ends_at,
--          access.public_site, access.admin, access.reason, access.basis
--   from onzio.clubs club
--   left join onzio.club_subscriptions subscription on subscription.club_id = club.id
--   left join onzio_private.club_operator_holds hold on hold.club_id = club.id
--   cross join lateral onzio_private.club_access_at(club.id, now()) access
--   where club.public_access = 'suspended'
--     and hold.club_id is null
--     and access.public_site = 'open';
--
-- Deferred (not in this migration): run_billing_lifecycle convergence (writing the
-- latch to 'suspended' for clubs the clock closed) and its per-run audit row,
-- design section 10 step 7. Another branch redefines run_billing_lifecycle; that
-- work lands after it. Until then the cron behaves exactly as today, and its
-- p_suspension_enabled switch no longer gates public access: the decider closes a
-- past-grace club whether or not the cron ran.
--
-- Rollback: forward-only. The prepared revert is
-- supabase/reverts/20261203140000_grace_by_clock_decider.revert.sql (not a migration).
-- A revert reopens a club the clock closed only if its latch is still 'grace'
-- or 'live', and it drops the hold table (hold data is lost; the audit rows stay).

-- 1. Grace extensions -------------------------------------------------------

create table onzio_private.club_grace_extensions (
  id uuid primary key default gen_random_uuid(),
  club_id uuid not null references onzio.clubs(id) on delete cascade,
  granted_until timestamptz not null,
  -- The club's paid_through when granted. The extension counts only while
  -- club_subscriptions.paid_through is still this value, so a real payment
  -- (which moves paid_through) voids it.
  paid_through_at_grant timestamptz,
  reason text not null check (btrim(reason) <> ''),
  granted_by text not null check (btrim(granted_by) <> ''),
  created_at timestamptz not null default now()
);

create index club_grace_extensions_club_created_idx
  on onzio_private.club_grace_extensions (club_id, created_at);

alter table onzio_private.club_grace_extensions enable row level security;

revoke all on table onzio_private.club_grace_extensions from public, anon, authenticated, service_role;
grant select, insert on table onzio_private.club_grace_extensions to service_role;

comment on table onzio_private.club_grace_extensions is
  'Append-only operator grace extensions, written only by onzio_private.extend_club_grace. Valid while paid_through_at_grant equals the current club_subscriptions.paid_through.';

create or replace function onzio_private.club_grace_extensions_append_only()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  -- The on delete cascade from onzio.clubs runs after the club row is gone;
  -- that delete (the archived-club hard purge) is the only one allowed.
  if tg_op = 'DELETE' then
    if not exists (select 1 from onzio.clubs club where club.id = old.club_id) then
      return old;
    end if;
  end if;
  raise exception 'GRACE_EXTENSIONS_APPEND_ONLY'
    using errcode = '55000',
      detail = 'club_grace_extensions rows are never updated or deleted';
end;
$$;

revoke all on function onzio_private.club_grace_extensions_append_only() from public, anon, authenticated;

create trigger club_grace_extensions_append_only
  before update or delete on onzio_private.club_grace_extensions
  for each row execute function onzio_private.club_grace_extensions_append_only();

create trigger club_grace_extensions_no_truncate
  before truncate on onzio_private.club_grace_extensions
  for each statement execute function onzio_private.club_grace_extensions_append_only();

-- 1b. Operator holds ----------------------------------------------------------

-- An explicit "keep this club down" decided by an operator. Billing facts, the
-- Stripe webhook, the lifecycle cron and grace extensions never write or clear
-- it; only onzio_private.set_club_operator_hold does.
create table onzio_private.club_operator_holds (
  club_id uuid primary key references onzio.clubs(id) on delete cascade,
  kind text not null check (kind in ('operator_suspend')),
  reason text not null check (btrim(reason) <> ''),
  held_at timestamptz not null default now(),
  held_by text not null check (btrim(held_by) <> '')
);

alter table onzio_private.club_operator_holds enable row level security;

revoke all on table onzio_private.club_operator_holds from public, anon, authenticated, service_role;
grant select on table onzio_private.club_operator_holds to service_role;

comment on table onzio_private.club_operator_holds is
  'Explicit operator holds (one per club). A row closes an active customer club whatever the billing facts say. Written only by onzio_private.set_club_operator_hold; history is in onzio.audit_events (club_operator_hold_set / club_operator_hold_cleared).';

-- 2. The decider ------------------------------------------------------------

-- Rules, in order (design 3.3 / table 3.5, round 1):
--   archived                      closed / none / archived                 basis stored
--   onboarding                    prelaunch / edit / onboarding            basis stored
--   any other lifecycle           closed / none / unknown                  basis stored
--   active demo or test           #283 unchanged; no hold, no clock        basis stored
--   active customer:
--     operator hold               closed / billing_only / operator_hold    basis hold
--                                 (beats preview, the clock and a valid extension)
--     stored preview              prelaunch / view / preview               basis stored
--     stored live/grace/suspended, status lapsed (the clock decides; the
--     stored value only picks the open reason):
--       no deadline at all        closed / billing_only / suspended        basis unresolved
--       p_at >  closes_at         closed / billing_only / suspended        basis clock
--       p_at <= closes_at, stored live or grace
--                                 open / edit / stored value               basis stored
--       p_at <= closes_at, stored suspended
--                                 open / edit / grace                      basis clock_open
--     stored live/grace, status not lapsed
--                                 open / edit / stored value               basis stored
--     stored suspended, status not lapsed (active, null, no row,
--     incomplete, paused, trialing): the cache is ignored
--                                 open / edit / live                       basis clock_open
-- lapsed = status in (past_due, canceled, unpaid, incomplete_expired).
-- closes_at = greatest(paid_through, grace_ends_at, latest valid extension), nulls
-- ignored. basis is one of: stored, hold, clock, clock_open, unresolved.
-- clock_open means a stored 'suspended' (written by the webhook, the cron or a
-- person) was overridden: a lapsed club still in grace or under a valid
-- extension (reason grace), or a non-lapsed club (reason live). A stored
-- suspended never closes a club on its own.
create or replace function onzio_private.club_access_at(p_club_id uuid, p_at timestamptz)
returns table (public_site text, admin text, reason text, basis text)
language sql
stable
security definer
set search_path = ''
as $$
  with facts as (
    select
      club.lifecycle,
      club.kind,
      club.public_access,
      coalesce(club.lifecycle = 'active' and club.kind = 'customer', false) as billable,
      hold.club_id is not null as held,
      coalesce(
        subscription.status in ('past_due', 'canceled', 'unpaid', 'incomplete_expired'),
        false
      ) as lapsed,
      greatest(subscription.paid_through, subscription.grace_ends_at, extension.granted_until) as closes_at
    from onzio.clubs club
    left join onzio_private.club_operator_holds hold
      on hold.club_id = club.id
    left join onzio.club_subscriptions subscription
      on subscription.club_id = club.id
    left join lateral (
      select max(grace.granted_until) as granted_until
      from onzio_private.club_grace_extensions grace
      where grace.club_id = club.id
        and subscription.club_id is not null
        and grace.paid_through_at_grant is not distinct from subscription.paid_through
    ) extension on true
    where club.id = p_club_id
  ),
  decided as (
    select
      facts.*,
      case
        when not facts.billable then 'stored'
        when facts.held then 'hold'
        when facts.public_access not in ('live', 'grace', 'suspended') then 'stored'
        when not facts.lapsed and facts.public_access = 'suspended' then 'clock_open'
        when not facts.lapsed then 'stored'
        when facts.closes_at is null then 'unresolved'
        when p_at is null or p_at > facts.closes_at then 'clock'
        when facts.public_access = 'suspended' then 'clock_open'
        else 'stored'
      end as rule_basis
    from facts
  )
  select
    case
      when club.rule_basis in ('hold', 'clock', 'unresolved') then 'closed'
      when club.rule_basis = 'clock_open' then 'open'
      when club.lifecycle = 'archived' then 'closed'
      when club.lifecycle = 'onboarding' then 'prelaunch'
      when club.lifecycle = 'active' and club.public_access in ('live', 'grace') then 'open'
      when club.lifecycle = 'active' and club.public_access = 'preview' then 'prelaunch'
      else 'closed'
    end,
    case
      when club.rule_basis in ('hold', 'clock', 'unresolved') then 'billing_only'
      when club.rule_basis = 'clock_open' then 'edit'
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
      when club.rule_basis = 'hold' then 'operator_hold'
      when club.rule_basis in ('clock', 'unresolved') then 'suspended'
      when club.rule_basis = 'clock_open' then
        case when club.lapsed then 'grace' else 'live' end
      when club.lifecycle = 'archived' then 'archived'
      when club.lifecycle = 'onboarding' then 'onboarding'
      when club.lifecycle = 'active' and club.public_access = 'live' then 'live'
      when club.lifecycle = 'active' and club.public_access = 'grace' then 'grace'
      when club.lifecycle = 'active' and club.public_access in ('preview', 'suspended')
        and club.kind in ('demo', 'test') then 'demo_or_test'
      when club.lifecycle = 'active' and club.public_access = 'preview' then 'preview'
      when club.lifecycle = 'active' and club.public_access = 'suspended' then 'suspended'
      else 'unknown'
    end,
    club.rule_basis
  from decided club;
$$;

revoke all on function onzio_private.club_access_at(uuid, timestamptz) from public;
revoke all on function onzio_private.club_access_at(uuid, timestamptz) from anon, authenticated;
grant execute on function onzio_private.club_access_at(uuid, timestamptz) to service_role;

comment on function onzio_private.club_access_at(uuid, timestamptz) is
  'The club access rules at instant p_at. basis: stored, hold, clock, clock_open or unresolved. service_role and onzio_private definers only.';

create or replace function onzio_private.club_access_decision(p_club_id uuid)
returns table (public_site text, admin text, reason text)
language sql
stable
security definer
set search_path = ''
as $$
  select access.public_site, access.admin, access.reason
  from onzio_private.club_access_at(p_club_id, now()) access;
$$;

-- The raw decision carries kind-derived reasons, so only the onzio_private
-- definers (and service_role) may call it; anon and authenticated never do.
revoke all on function onzio_private.club_access_decision(uuid) from public;
revoke all on function onzio_private.club_access_decision(uuid) from anon, authenticated;
grant execute on function onzio_private.club_access_decision(uuid) to service_role;

-- 3. Legacy runtime seam ----------------------------------------------------

-- Behind onzio.get_club_runtime_access (unchanged). Closed is 'suspended' (archived,
-- operator hold, latched or past grace), prelaunch is 'preview', open is 'live'
-- or 'grace' (a latched club the clock reopened reads 'grace').
-- p_now is now honored. No club row returns null, as before.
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
  select case access.public_site
    when 'closed' then 'suspended'
    when 'prelaunch' then 'preview'
    else access.reason
  end
  from onzio_private.club_access_at(p_club_id, p_now) access;
$$;

revoke execute on function
  onzio_private.subscription_public_access(uuid, timestamptz)
from public;
grant execute on function
  onzio_private.subscription_public_access(uuid, timestamptz)
to anon, authenticated, service_role;

-- 4. Telemetry: record only for a club the decider says is open ---------------

-- Verbatim copy of 20261121230000_page_telemetry_rollups.sql except the
-- club lookup's access predicate, which now asks the decider.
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
    and exists (
      select 1
      from onzio_private.club_access_decision(p_club_id) decision
      where decision.public_site = 'open'
    );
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

-- 5. Audited grace extension ------------------------------------------------

-- Operator-only (service_role). Operators call it with SQL, never through the
-- app, so there is no onzio wrapper: apply_stripe_projection has one only
-- because the webhook route calls it through PostgREST, which exposes onzio
-- alone. Run it with request.jwt.claims role = service_role set in the same
-- transaction (see the onzio-ops runbook).
-- p_until is an instant. To extend "through" a local day, pass the end of that
-- day minus one microsecond; the result echoes it in the club's time zone and
-- in America/Los_Angeles.
create or replace function onzio_private.extend_club_grace(
  p_club_id uuid,
  p_until timestamptz,
  p_reason text,
  p_granted_by text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_club onzio.clubs%rowtype;
  v_subscription onzio.club_subscriptions%rowtype;
  v_old_deadline timestamptz;
  v_new_deadline timestamptz;
  v_latch_reset boolean := false;
  v_extension_id uuid;
  v_audit_id bigint;
  v_facts jsonb;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'service role required' using errcode = '42501';
  end if;
  if p_club_id is null then
    raise exception 'CLUB_NOT_FOUND' using errcode = 'P0002';
  end if;
  if p_until is null or p_until <= now() then
    raise exception 'GRACE_UNTIL_INVALID'
      using errcode = '22023', detail = 'p_until must be a later instant than now()';
  end if;
  if p_reason is null or btrim(p_reason) = '' then
    raise exception 'GRACE_REASON_REQUIRED' using errcode = '22023';
  end if;
  if p_granted_by is null or btrim(p_granted_by) = '' then
    raise exception 'GRACE_GRANTED_BY_REQUIRED' using errcode = '22023';
  end if;

  -- Same lock order as apply_stripe_projection: club, then subscription.
  select * into v_club
  from onzio.clubs
  where id = p_club_id
  for update;
  if not found then
    raise exception 'CLUB_NOT_FOUND' using errcode = 'P0002';
  end if;
  if v_club.kind <> 'customer' or v_club.lifecycle <> 'active' then
    raise exception 'CLUB_NOT_BILLABLE'
      using errcode = '55000', detail = 'grace extensions apply only to active customer clubs';
  end if;
  -- An operator hold beats every extension; clear it first (set_club_operator_hold).
  if exists (select 1 from onzio_private.club_operator_holds hold where hold.club_id = p_club_id) then
    raise exception 'CLUB_OPERATOR_HELD'
      using errcode = '55000', detail = 'the club has an operator hold; clear it before extending grace';
  end if;

  select * into v_subscription
  from onzio.club_subscriptions
  where club_id = p_club_id
  for update;
  if not found
    or v_subscription.status is null
    or v_subscription.status not in ('past_due', 'canceled', 'unpaid', 'incomplete_expired')
  then
    raise exception 'SUBSCRIPTION_NOT_LAPSED'
      using errcode = '55000', detail = 'the subscription is not in a lapsed status';
  end if;

  -- Effective deadline as onzio_private.club_access_at computes closes_at.
  v_old_deadline := greatest(
    v_subscription.paid_through,
    v_subscription.grace_ends_at,
    (
      select max(grace.granted_until)
      from onzio_private.club_grace_extensions grace
      where grace.club_id = p_club_id
        and grace.paid_through_at_grant is not distinct from v_subscription.paid_through
    )
  );
  v_new_deadline := greatest(v_old_deadline, p_until);

  insert into onzio_private.club_grace_extensions (
    club_id, granted_until, paid_through_at_grant, reason, granted_by
  ) values (
    p_club_id, p_until, v_subscription.paid_through, btrim(p_reason), btrim(p_granted_by)
  )
  returning id into v_extension_id;

  -- The decider already opens a lapsed club latched 'suspended' while the
  -- extension is valid (basis clock_open). Resetting the latch to 'grace' only
  -- keeps the stored value (a cache for humans and legacy readers) in step.
  if v_club.public_access = 'suspended' then
    update onzio.clubs
    set public_access = 'grace', updated_at = now()
    where id = p_club_id;
    v_latch_reset := true;
  end if;

  v_facts := jsonb_build_object(
    'club_id', p_club_id,
    'extension_id', v_extension_id,
    'old_effective_deadline', v_old_deadline,
    'new_effective_deadline', v_new_deadline,
    'granted_until', p_until,
    'granted_until_club_time', to_char(p_until at time zone v_club.time_zone, 'YYYY-MM-DD"T"HH24:MI:SS.US'),
    'club_time_zone', v_club.time_zone,
    'granted_until_los_angeles', to_char(p_until at time zone 'America/Los_Angeles', 'YYYY-MM-DD"T"HH24:MI:SS.US'),
    'paid_through_at_grant', v_subscription.paid_through,
    'subscription_status', v_subscription.status,
    'granted_by', btrim(p_granted_by),
    'reason', btrim(p_reason),
    'previous_public_access', v_club.public_access,
    'latch_reset', v_latch_reset
  );

  insert into onzio.audit_events (
    club_id, actor_type, operation, resource_type, resource_id, payload
  ) values (
    p_club_id, 'operator', 'billing_grace_extended',
    'club_subscription', p_club_id::text, v_facts
  )
  returning id into v_audit_id;

  return v_facts || jsonb_build_object('action', 'extended', 'audit_event_id', v_audit_id);
end;
$$;

revoke all on function onzio_private.extend_club_grace(uuid, timestamptz, text, text)
  from public, anon, authenticated;
grant execute on function onzio_private.extend_club_grace(uuid, timestamptz, text, text)
  to service_role;

-- 5b. Operator hold --------------------------------------------------------

-- Operator-only (service_role), called with SQL like extend_club_grace (see the
-- onzio-ops runbook). p_hold 'operator_suspend' sets the hold on an active or
-- onboarding customer club (it takes effect while the club is active); null
-- clears it on any club. Setting an existing hold of the same kind, or clearing
-- when there is none, changes nothing and writes no audit row. Every change
-- writes one onzio.audit_events row with the old and new hold, the reason and
-- the actor. The Stripe projection, the lifecycle cron and extend_club_grace
-- never touch the hold.
create or replace function onzio_private.set_club_operator_hold(
  p_club_id uuid,
  p_hold text,
  p_reason text,
  p_actor text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_club record;
  v_old onzio_private.club_operator_holds%rowtype;
  v_had boolean;
  v_old_hold jsonb;
  v_new_hold jsonb;
  v_operation text;
  v_audit_id bigint;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'service role required' using errcode = '42501';
  end if;
  if p_club_id is null then
    raise exception 'CLUB_NOT_FOUND' using errcode = 'P0002';
  end if;
  if p_hold is not null and p_hold <> 'operator_suspend' then
    raise exception 'OPERATOR_HOLD_INVALID'
      using errcode = '22023', detail = 'p_hold must be operator_suspend, or null to clear';
  end if;
  if p_reason is null or btrim(p_reason) = '' then
    raise exception 'OPERATOR_HOLD_REASON_REQUIRED' using errcode = '22023';
  end if;
  if p_actor is null or btrim(p_actor) = '' then
    raise exception 'OPERATOR_HOLD_ACTOR_REQUIRED' using errcode = '22023';
  end if;

  -- Same lock order as extend_club_grace and apply_stripe_projection: club first.
  select club.id, club.kind, club.lifecycle
  into v_club
  from onzio.clubs club
  where club.id = p_club_id
  for update;
  if not found then
    raise exception 'CLUB_NOT_FOUND' using errcode = 'P0002';
  end if;

  select * into v_old
  from onzio_private.club_operator_holds hold
  where hold.club_id = p_club_id
  for update;
  v_had := found;
  if v_had then
    v_old_hold := jsonb_build_object(
      'kind', v_old.kind,
      'reason', v_old.reason,
      'held_at', v_old.held_at,
      'held_by', v_old.held_by
    );
  end if;

  if p_hold is null then
    if not v_had then
      return jsonb_build_object('action', 'unchanged', 'club_id', p_club_id, 'hold', null);
    end if;
    delete from onzio_private.club_operator_holds hold where hold.club_id = p_club_id;
    v_operation := 'club_operator_hold_cleared';
  else
    if v_club.kind <> 'customer' or v_club.lifecycle not in ('active', 'onboarding') then
      raise exception 'CLUB_NOT_HOLDABLE'
        using errcode = '55000', detail = 'operator holds apply only to active or onboarding customer clubs';
    end if;
    if v_had and v_old.kind = p_hold then
      return jsonb_build_object('action', 'unchanged', 'club_id', p_club_id, 'hold', v_old_hold);
    end if;
    insert into onzio_private.club_operator_holds as hold (club_id, kind, reason, held_at, held_by)
    values (p_club_id, p_hold, btrim(p_reason), now(), btrim(p_actor))
    on conflict (club_id) do update
      set kind = excluded.kind, reason = excluded.reason, held_at = excluded.held_at, held_by = excluded.held_by;
    v_new_hold := jsonb_build_object(
      'kind', p_hold,
      'reason', btrim(p_reason),
      'held_at', now(),
      'held_by', btrim(p_actor)
    );
    v_operation := 'club_operator_hold_set';
  end if;

  insert into onzio.audit_events (
    club_id, actor_type, operation, resource_type, resource_id, payload
  ) values (
    p_club_id, 'operator', v_operation, 'club_operator_hold', p_club_id::text,
    jsonb_build_object(
      'old', v_old_hold,
      'new', v_new_hold,
      'reason', btrim(p_reason),
      'actor', btrim(p_actor)
    )
  )
  returning id into v_audit_id;

  return jsonb_build_object(
    'action', case when p_hold is null then 'cleared' else 'set' end,
    'club_id', p_club_id,
    'old', v_old_hold,
    'new', v_new_hold,
    'audit_event_id', v_audit_id
  );
end;
$$;

revoke all on function onzio_private.set_club_operator_hold(uuid, text, text, text)
  from public, anon, authenticated;
grant execute on function onzio_private.set_club_operator_hold(uuid, text, text, text)
  to service_role;

-- 6. Audit backstop for bare subscription edits -------------------------------

-- Every change to grace_ends_at, paid_through or status leaves one audit row,
-- whoever made it (the webhook projection or a bare UPDATE). Never blocks the
-- write: an audit failure is reported as a warning only.
create or replace function onzio_private.audit_subscription_fact_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.grace_ends_at is distinct from old.grace_ends_at
    or new.paid_through is distinct from old.paid_through
    or new.status is distinct from old.status
  then
    begin
      insert into onzio.audit_events (
        club_id, actor_type, operation, resource_type, resource_id, payload
      ) values (
        new.club_id, 'system', 'billing_subscription_fact_changed',
        'club_subscription', new.club_id::text,
        jsonb_build_object(
          'old', jsonb_build_object(
            'status', old.status,
            'paid_through', old.paid_through,
            'grace_ends_at', old.grace_ends_at
          ),
          'new', jsonb_build_object(
            'status', new.status,
            'paid_through', new.paid_through,
            'grace_ends_at', new.grace_ends_at
          ),
          -- current_user inside a security definer is the owner, so record the
          -- caller's SET ROLE, session user and JWT role instead.
          'db_role', current_setting('role', true),
          'session_user', session_user,
          'jwt_role', auth.role(),
          -- Unchanged event ids mean the write did not come from a Stripe event.
          'old_stripe_event_id', old.last_applied_stripe_event_id,
          'new_stripe_event_id', new.last_applied_stripe_event_id
        )
      );
    exception
      when others then
        raise warning 'billing_subscription_fact_changed audit not written: %', sqlerrm;
    end;
  end if;
  return null;
end;
$$;

revoke all on function onzio_private.audit_subscription_fact_change() from public, anon, authenticated;

create trigger club_subscriptions_fact_audit
  after update of grace_ends_at, paid_through, status on onzio.club_subscriptions
  for each row execute function onzio_private.audit_subscription_fact_change();

-- 8. Backfill: Diverse City's Dec 2 manual takedown becomes an explicit hold ---

-- The takedown (audit_events id 1626) set the stored latch to 'suspended'. Under
-- the clock rule a stored 'suspended' no longer outranks a valid extension, so
-- the operator's intent is recorded as a hold. Touches only this club, only if
-- its row exists, and only if it has no hold yet (idempotent; a no-op on local
-- and CI databases). tests/database/grace-by-clock.test.ts runs the text between
-- the two marker lines against a fixture club with this id.
-- >>> diverse-city-hold-backfill
do $backfill$
declare
  c_club constant uuid := 'd7a41762-5158-496e-b415-c83c01ab5c70';
  c_reason constant text := 'manual takedown after extended grace (dec 2 11:59pm pt); see audit_events id 1626';
  c_actor constant text := 'migration:20261203140000';
  v_held_at timestamptz := now();
begin
  perform 1 from onzio.clubs club where club.id = c_club for update;
  if not found then
    return;
  end if;
  if exists (select 1 from onzio_private.club_operator_holds hold where hold.club_id = c_club) then
    return;
  end if;

  insert into onzio_private.club_operator_holds (club_id, kind, reason, held_at, held_by)
  values (c_club, 'operator_suspend', c_reason, v_held_at, c_actor);

  insert into onzio.audit_events (
    club_id, actor_type, operation, resource_type, resource_id, payload
  ) values (
    c_club, 'migration', 'club_operator_hold_set', 'club_operator_hold', c_club::text,
    jsonb_build_object(
      'old', null,
      'new', jsonb_build_object(
        'kind', 'operator_suspend',
        'reason', c_reason,
        'held_at', v_held_at,
        'held_by', c_actor
      ),
      'reason', c_reason,
      'actor', c_actor,
      'note', 'backfill of audit_events 1626'
    )
  );
end
$backfill$;
-- <<< diverse-city-hold-backfill

-- Apply-time verification (do not run from this file). After apply, run the
-- read-only select documented in the header. Expected: 0 rows. If not 0, stop
-- before treating the migration go as successful.

notify pgrst, 'reload schema';
