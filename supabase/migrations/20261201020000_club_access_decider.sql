-- Single SQL access decider. Inputs are only clubs.lifecycle, kind and
-- public_access (no clock math); the cron owns the grace -> suspended move.
-- is_publicly_accessible and can_mutate_content now read this decision.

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
grant execute on function onzio_private.club_access_decision(uuid)
  to anon, authenticated, service_role;

create or replace function onzio.club_access(p_club_id uuid)
returns table (public_site text, admin text, reason text)
language sql
stable
security invoker
set search_path = ''
as $$
  select decision.public_site, decision.admin, decision.reason
  from onzio_private.club_access_decision(p_club_id) decision;
$$;

revoke all on function onzio.club_access(uuid) from public;
grant execute on function onzio.club_access(uuid)
  to anon, authenticated, service_role;

create or replace function onzio_private.is_publicly_accessible(p_club_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from onzio_private.club_access_decision(p_club_id) decision
    where decision.public_site = 'open'
  );
$$;

create or replace function onzio_private.can_mutate_content(p_club_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select
    onzio_private.is_club_session_fresh()
    and onzio_private.is_club_member(p_club_id)
    and exists (
      select 1
      from onzio_private.club_access_decision(p_club_id) decision
      where decision.admin = 'edit'
    );
$$;
