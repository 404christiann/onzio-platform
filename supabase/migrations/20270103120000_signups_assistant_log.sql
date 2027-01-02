-- SIGNUPS A2: the Onzio assistant's log (docs/specs/onzio-assistant.md).
--
-- WHAT IT DOES
--   1. onzio.assistant_actions: one row per change card. It keeps what staff asked for, the change, the exact
--      request for the form RPC, the card as shown, the form's revision at the time, and one operation id each
--      for Apply and Undo, made here.
--   2. onzio.assistant_action_events: one row per status (previewed, applied, undone, conflicted). Nothing is
--      ever updated: the latest event is the action's status. Only the archived-club purge deletes rows.
--   3. create_assistant_action and record_assistant_outcome (owners and admins). Neither writes a form. An
--      applied or undone event is never taken on the caller's word: it needs the form RPC's own receipt for the
--      stored operation id, with the hash of the stored request. The revision and time come from the receipt, and
--      the person from the form snapshot that RPC saved.
--   4. sync_assistant_actions (owners and admins, one club) and reconcile_assistant_actions (service role, all
--      clubs, for the daily cron) add any event missing because the server stopped between the form write and the
--      log. Running them again finds nothing to do.
--
--   5. read_form_version (owners and admins): what decides whether families can sign up, at one saved revision of a
--      form. Undo needs it to know whether to ask first. The snapshots are in onzio_private, which the API does not
--      serve, so they cannot be read from a table.
--   6. list_form_versions (owners and admins): the newest 50 saved revisions of a form, for the builder's version
--      history. It read the table through the API, which answers 406 for that schema, so the panel never loaded.
--
-- No existing function or table changes. The rows hold form settings and choices only, never text typed into a
-- search, and nothing about a family.
--
-- SAFE WHILE THE PREVIOUS BUILD IS LIVE: it only adds tables and functions that build does not know. Apply this
-- before deploying the matching build, whose daily cron calls reconcile_assistant_actions.
--
-- PURGE: both tables cascade from onzio.forms, which onzio_private.purge_archived_club deletes, so it does not
-- change.
--
-- ROLLBACK (nothing runs automatically). Put the older build back first. That is enough: it ignores all of this.
-- To remove it, in one new migration:
--   1. Drop the onzio and then the onzio_private versions of create_assistant_action, record_assistant_outcome,
--      sync_assistant_actions, reconcile_assistant_actions, read_form_version and list_form_versions, then onzio_private.repair_assistant_events and
--      onzio_private.assistant_rpc_name.
--   2. Drop onzio.assistant_action_events, then onzio.assistant_actions. This loses the history. The forms, their
--      versions and the builder's version history stay.
--   3. notify pgrst, 'reload schema';

-- The foreign key takes a short lock on onzio.forms. Give up rather than queue behind live traffic: a timeout
-- rolls everything back.
do $$ begin perform pg_catalog.set_config('lock_timeout', '5s', true); end $$;

-- 1. Tables -------------------------------------------------------------------------------------------

create table onzio.assistant_actions (
  club_id uuid not null,
  id uuid not null,
  form_id uuid not null,
  actor_id uuid not null,
  request jsonb not null constraint assistant_actions_request_check check (jsonb_typeof(request) = 'object'),
  change jsonb not null constraint assistant_actions_change_check check (
    jsonb_typeof(change) = 'object'
    and coalesce(change ->> 'kind' in ('settings', 'open', 'close', 'archive'), false)
  ),
  rpc_request jsonb not null,
  card jsonb not null constraint assistant_actions_card_check check (jsonb_typeof(card) = 'object'),
  before_revision bigint not null constraint assistant_actions_before_revision_check check (before_revision >= 1),
  apply_operation_id uuid not null default gen_random_uuid(),
  undo_operation_id uuid not null default gen_random_uuid(),
  created_at timestamptz not null default now(),
  constraint assistant_actions_pkey primary key (club_id, id),
  constraint assistant_actions_club_id_form_id_fkey foreign key (club_id, form_id)
    references onzio.forms(club_id, id) on delete cascade,
  constraint assistant_actions_apply_operation_id_key unique (club_id, apply_operation_id),
  constraint assistant_actions_undo_operation_id_key unique (club_id, undo_operation_id),
  -- The change names this form too: after a conflict, the fresh card is made from it.
  constraint assistant_actions_change_form_check check (coalesce(change ->> 'formId' = form_id::text, false)),
  -- The stored request is for this form at this revision, so Undo's target is always what Apply started from.
  constraint assistant_actions_rpc_request_check check (coalesce(
    jsonb_typeof(rpc_request) = 'object'
    and rpc_request ->> 'form_id' = form_id::text
    and rpc_request ->> 'expected_revision' = before_revision::text,
    false
  ))
);
create index assistant_actions_club_id_created_at_idx on onzio.assistant_actions (club_id, created_at desc, id);
create index assistant_actions_club_id_form_id_created_at_idx
  on onzio.assistant_actions (club_id, form_id, created_at desc, id);

create table onzio.assistant_action_events (
  club_id uuid not null,
  action_id uuid not null,
  status text not null
    constraint assistant_action_events_status_check
      check (status in ('previewed', 'applied', 'undone', 'conflicted')),
  after_revision bigint,
  actor_id uuid not null,
  created_at timestamptz not null default now(),
  constraint assistant_action_events_pkey primary key (club_id, action_id, status),
  constraint assistant_action_events_club_id_action_id_fkey foreign key (club_id, action_id)
    references onzio.assistant_actions(club_id, id) on delete cascade,
  constraint assistant_action_events_after_revision_check
    check ((status in ('applied', 'undone')) = (after_revision is not null))
);

comment on table onzio.assistant_actions is
  'Onzio assistant: one row per change card. Append-only. Holds form settings and choices, no typed search text.';
comment on table onzio.assistant_action_events is
  'Onzio assistant: what happened to each change card, one row per status. Append-only.';

create trigger assistant_actions_append_only
  before update or delete on onzio.assistant_actions
  for each row execute function onzio_private.signup_records_append_only();
create trigger assistant_actions_no_truncate
  before truncate on onzio.assistant_actions
  for each statement execute function onzio_private.signup_records_append_only();
create trigger assistant_action_events_append_only
  before update or delete on onzio.assistant_action_events
  for each row execute function onzio_private.signup_records_append_only();
create trigger assistant_action_events_no_truncate
  before truncate on onzio.assistant_action_events
  for each statement execute function onzio_private.signup_records_append_only();

alter table onzio.assistant_actions enable row level security;
alter table onzio.assistant_action_events enable row level security;
revoke all on table onzio.assistant_actions, onzio.assistant_action_events
  from public, anon, authenticated, service_role;
grant select on table onzio.assistant_actions, onzio.assistant_action_events to authenticated;

create policy assistant_actions_staff_read on onzio.assistant_actions for select to authenticated
  using (onzio_private.is_club_session_fresh() and onzio_private.has_club_role(club_id, array['owner', 'admin']));
create policy assistant_action_events_staff_read on onzio.assistant_action_events for select to authenticated
  using (onzio_private.is_club_session_fresh() and onzio_private.has_club_role(club_id, array['owner', 'admin']));

-- 2. Create -------------------------------------------------------------------------------------------

-- The same id with the same change returns the first card, so a repeated request adds nothing.
create function onzio_private.create_assistant_action(
  p_club_id uuid,
  p_action_id uuid,
  p_form_id uuid,
  p_before_revision bigint,
  p_request jsonb,
  p_change jsonb,
  p_rpc_request jsonb,
  p_card jsonb
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_action onzio.assistant_actions;
begin
  perform onzio_private.assert_signups_editor(p_club_id);
  -- Without the version to go back to, the change could not be undone. This also proves the form is the club's.
  if not exists (
    select 1 from onzio_private.form_snapshots s
    where s.club_id = p_club_id and s.form_id = p_form_id and s.revision = p_before_revision
  ) then
    raise exception 'SNAPSHOT_NOT_FOUND' using errcode = 'P0002';
  end if;

  insert into onzio.assistant_actions (
    club_id, id, form_id, actor_id, request, change, rpc_request, card, before_revision
  ) values (
    p_club_id, p_action_id, p_form_id, auth.uid(), p_request, p_change, p_rpc_request, p_card, p_before_revision
  )
  on conflict (club_id, id) do nothing
  returning * into v_action;

  if found then
    insert into onzio.assistant_action_events (club_id, action_id, status, actor_id, created_at)
    values (p_club_id, p_action_id, 'previewed', v_action.actor_id, v_action.created_at);
  else
    select a.* into v_action
    from onzio.assistant_actions a
    where a.club_id = p_club_id and a.id = p_action_id;
    if (v_action.form_id, v_action.actor_id, v_action.request, v_action.change)
       is distinct from (p_form_id, auth.uid(), p_request, p_change) then
      raise exception 'IDEMPOTENCY_CONFLICT'
        using errcode = '23505', detail = 'the action id was already used with different content';
    end if;
  end if;
  return pg_catalog.jsonb_build_object(
    'action_id', v_action.id, 'before_revision', v_action.before_revision, 'card', v_action.card
  );
end;
$$;

-- 3. Outcomes, proven by the form RPC's receipt ---------------------------------------------------------

create function onzio_private.assistant_rpc_name(p_kind text) returns text
language sql
immutable
set search_path = ''
as $$
  select case p_kind
    when 'settings' then 'save_form'
    when 'open' then 'publish_form'
    when 'close' then 'close_form'
    when 'archive' then 'archive_form'
  end
$$;

-- Adds every applied and undone event that a receipt proves and the log is missing, for one action, one club or
-- all of them (null). Returns the club of each event added.
create function onzio_private.repair_assistant_events(p_club_id uuid, p_action_id uuid) returns setof uuid
language plpgsql
set search_path = ''
as $$
begin
  return query
  insert into onzio.assistant_action_events (club_id, action_id, status, after_revision, actor_id, created_at)
  select a.club_id, a.id, 'applied', s.revision, s.actor_id, r.created_at
  from onzio.assistant_actions a
  join onzio_private.signup_action_receipts r
    on r.club_id = a.club_id and r.operation_id = a.apply_operation_id
  join onzio_private.form_snapshots s
    on s.club_id = a.club_id and s.form_id = a.form_id and s.revision = (r.response ->> 'revision')::bigint
  where (p_club_id is null or a.club_id = p_club_id)
    and (p_action_id is null or a.id = p_action_id)
    and r.action = onzio_private.assistant_rpc_name(a.change ->> 'kind')
    and r.request_hash = onzio_private.signup_request_hash(a.rpc_request)
    and not exists (
      select 1 from onzio.assistant_action_events e
      where e.club_id = a.club_id and e.action_id = a.id and e.status = 'applied')
  on conflict (club_id, action_id, status) do nothing
  returning club_id;

  return query
  insert into onzio.assistant_action_events (club_id, action_id, status, after_revision, actor_id, created_at)
  select a.club_id, a.id, 'undone', s.revision, s.actor_id, r.created_at
  from onzio.assistant_actions a
  join onzio.assistant_action_events applied
    on applied.club_id = a.club_id and applied.action_id = a.id and applied.status = 'applied'
  join onzio_private.signup_action_receipts r
    on r.club_id = a.club_id and r.operation_id = a.undo_operation_id
  join onzio_private.form_snapshots s
    on s.club_id = a.club_id and s.form_id = a.form_id and s.revision = (r.response ->> 'revision')::bigint
  where (p_club_id is null or a.club_id = p_club_id)
    and (p_action_id is null or a.id = p_action_id)
    and r.action = 'restore_form_snapshot'
    and r.request_hash = onzio_private.signup_request_hash(pg_catalog.jsonb_build_object(
      'form_id', a.form_id,
      'target_revision', a.before_revision,
      'expected_revision', applied.after_revision
    ))
    and not exists (
      select 1 from onzio.assistant_action_events e
      where e.club_id = a.club_id and e.action_id = a.id and e.status = 'undone')
  on conflict (club_id, action_id, status) do nothing
  returning club_id;
end;
$$;

-- Recording what already happened is allowed while content editing is paused, hence assert_signups_admin.
create function onzio_private.record_assistant_outcome(p_club_id uuid, p_action_id uuid, p_status text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_action onzio.assistant_actions;
  v_event onzio.assistant_action_events;
begin
  perform onzio_private.assert_signups_admin(p_club_id);
  if p_status is null or p_status not in ('applied', 'undone', 'conflicted') then
    raise exception 'INVALID_ASSISTANT_REQUEST' using errcode = '22023';
  end if;
  select a.* into v_action from onzio.assistant_actions a where a.club_id = p_club_id and a.id = p_action_id;
  if not found then
    raise exception 'ASSISTANT_ACTION_NOT_FOUND' using errcode = 'P0002';
  end if;

  if p_status = 'conflicted' then
    -- Under the form's lock no Apply is half done, so a missing receipt and a later revision together mean this
    -- request was refused and always will be.
    perform onzio_private.lock_form(p_club_id, v_action.form_id);
    insert into onzio.assistant_action_events (club_id, action_id, status, actor_id)
    select p_club_id, p_action_id, 'conflicted', auth.uid()
    from onzio.forms f
    where f.club_id = p_club_id and f.id = v_action.form_id
      and f.revision > v_action.before_revision
      and not exists (
        select 1 from onzio_private.signup_action_receipts r
        where r.club_id = p_club_id and r.operation_id = v_action.apply_operation_id)
    on conflict (club_id, action_id, status) do nothing;
  else
    perform onzio_private.repair_assistant_events(p_club_id, p_action_id);
  end if;

  select e.* into v_event
  from onzio.assistant_action_events e
  where e.club_id = p_club_id and e.action_id = p_action_id and e.status = p_status;
  if not found then
    raise exception 'ASSISTANT_OUTCOME_UNPROVEN' using errcode = '55000';
  end if;
  return pg_catalog.jsonb_build_object(
    'action_id', v_event.action_id, 'status', v_event.status, 'after_revision', v_event.after_revision
  );
end;
$$;

-- For staff opening the history: one club.
create function onzio_private.sync_assistant_actions(p_club_id uuid) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_repaired integer;
begin
  perform onzio_private.assert_signups_admin(p_club_id);
  select pg_catalog.count(*)::integer into v_repaired from onzio_private.repair_assistant_events(p_club_id, null);
  return pg_catalog.jsonb_build_object('repaired', v_repaired);
end;
$$;

-- For the daily cron: every club.
create function onzio_private.reconcile_assistant_actions() returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_result jsonb;
begin
  select pg_catalog.jsonb_build_object(
    'repaired', pg_catalog.count(*),
    'club_ids', coalesce(pg_catalog.jsonb_agg(distinct r.club_id), '[]'::jsonb)
  ) into v_result
  from onzio_private.repair_assistant_events(null, null) as r(club_id);
  return v_result;
end;
$$;

-- 4. What Undo would bring back ---------------------------------------------------------------------------

-- Null when the club has no such form or revision.
create function onzio_private.read_form_version(p_club_id uuid, p_form_id uuid, p_revision bigint) returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_form jsonb;
begin
  perform onzio_private.assert_signups_admin(p_club_id);
  select s.snapshot -> 'form' into v_form
  from onzio_private.form_snapshots s
  where s.club_id = p_club_id and s.form_id = p_form_id and s.revision = p_revision;
  if v_form is null then
    return null;
  end if;
  -- A snapshot from before the dates existed has neither key, which reads as no date.
  return pg_catalog.jsonb_build_object(
    'slug', v_form -> 'slug',
    'status', v_form -> 'status',
    'archived_at', v_form -> 'archived_at',
    'opens_at', v_form -> 'opens_at',
    'closes_at', v_form -> 'closes_at',
    'capacity', v_form -> 'capacity'
  );
end;
$$;

-- For the builder's version history. Null when the form is not the club's.
create function onzio_private.list_form_versions(p_club_id uuid, p_form_id uuid) returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform onzio_private.assert_signups_admin(p_club_id);
  if not exists (select 1 from onzio.forms f where f.club_id = p_club_id and f.id = p_form_id) then
    return null;
  end if;
  return (
    select coalesce(pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'revision', s.revision,
        'reason', s.reason,
        'actor_id', s.actor_id,
        'created_at', s.created_at,
        'title', s.snapshot -> 'form' -> 'title',
        'status', s.snapshot -> 'form' -> 'status',
        'archived_at', s.snapshot -> 'form' -> 'archived_at',
        'field_count', case when pg_catalog.jsonb_typeof(s.snapshot -> 'fields') = 'array'
          then pg_catalog.jsonb_array_length(s.snapshot -> 'fields') else 0 end,
        'price_count', case when pg_catalog.jsonb_typeof(s.snapshot -> 'prices') = 'array'
          then pg_catalog.jsonb_array_length(s.snapshot -> 'prices') else 0 end
      ) order by s.revision desc
    ), '[]'::jsonb)
    from (
      select v.revision, v.reason, v.actor_id, v.created_at, v.snapshot
      from onzio_private.form_snapshots v
      where v.club_id = p_club_id and v.form_id = p_form_id
      order by v.revision desc
      limit 50
    ) s
  );
end;
$$;

-- 5. API wrappers and grants ----------------------------------------------------------------------------

create function onzio.create_assistant_action(
  p_club_id uuid,
  p_action_id uuid,
  p_form_id uuid,
  p_before_revision bigint,
  p_request jsonb,
  p_change jsonb,
  p_rpc_request jsonb,
  p_card jsonb
) returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select onzio_private.create_assistant_action(
    p_club_id, p_action_id, p_form_id, p_before_revision, p_request, p_change, p_rpc_request, p_card
  )
$$;

create function onzio.record_assistant_outcome(p_club_id uuid, p_action_id uuid, p_status text) returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select onzio_private.record_assistant_outcome(p_club_id, p_action_id, p_status)
$$;

create function onzio.sync_assistant_actions(p_club_id uuid) returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select onzio_private.sync_assistant_actions(p_club_id)
$$;

create function onzio.reconcile_assistant_actions() returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select onzio_private.reconcile_assistant_actions()
$$;

create function onzio.read_form_version(p_club_id uuid, p_form_id uuid, p_revision bigint) returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select onzio_private.read_form_version(p_club_id, p_form_id, p_revision)
$$;

create function onzio.list_form_versions(p_club_id uuid, p_form_id uuid) returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select onzio_private.list_form_versions(p_club_id, p_form_id)
$$;

revoke all on function
  onzio_private.assistant_rpc_name(text),
  onzio_private.repair_assistant_events(uuid, uuid),
  onzio_private.create_assistant_action(uuid, uuid, uuid, bigint, jsonb, jsonb, jsonb, jsonb),
  onzio_private.record_assistant_outcome(uuid, uuid, text),
  onzio_private.sync_assistant_actions(uuid),
  onzio_private.reconcile_assistant_actions(),
  onzio_private.read_form_version(uuid, uuid, bigint),
  onzio.read_form_version(uuid, uuid, bigint),
  onzio_private.list_form_versions(uuid, uuid),
  onzio.list_form_versions(uuid, uuid),
  onzio.create_assistant_action(uuid, uuid, uuid, bigint, jsonb, jsonb, jsonb, jsonb),
  onzio.record_assistant_outcome(uuid, uuid, text),
  onzio.sync_assistant_actions(uuid),
  onzio.reconcile_assistant_actions()
  from public, anon, authenticated, service_role;
grant execute on function
  onzio_private.create_assistant_action(uuid, uuid, uuid, bigint, jsonb, jsonb, jsonb, jsonb),
  onzio_private.record_assistant_outcome(uuid, uuid, text),
  onzio_private.sync_assistant_actions(uuid),
  onzio_private.read_form_version(uuid, uuid, bigint),
  onzio.read_form_version(uuid, uuid, bigint),
  onzio_private.list_form_versions(uuid, uuid),
  onzio.list_form_versions(uuid, uuid),
  onzio.create_assistant_action(uuid, uuid, uuid, bigint, jsonb, jsonb, jsonb, jsonb),
  onzio.record_assistant_outcome(uuid, uuid, text),
  onzio.sync_assistant_actions(uuid)
  to authenticated;
grant execute on function
  onzio_private.reconcile_assistant_actions(),
  onzio.reconcile_assistant_actions()
  to service_role;

notify pgrst, 'reload schema';
