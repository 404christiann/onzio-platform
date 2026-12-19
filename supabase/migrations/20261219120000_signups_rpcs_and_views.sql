-- SIGNUPS P2 (M1b): sign-up functions, the onzio.signup_list view and form save/publish/undo. Expand
-- only, on top of 20261218120000_signups_expand_schema.sql. No existing table, column, policy, grant,
-- function or app route changes (onzio_private.purge_archived_club is not redefined), so this migration
-- is safe to apply while the current application code is running.
--
-- New objects:
-- * onzio_private.form_snapshots              deterministic Undo store (one row per form revision).
--     Both foreign keys cascade, so the archived-club purge removes snapshots with the forms.
-- * onzio.signup_payments_one_per_signup_key  unique (club_id, signup_id): one payment row per signup.
-- * onzio.signup_list                         security-invoker view, one row per signup.
-- * private helpers (no API role may execute them):
--     onzio_private.lock_form, form_spots_taken, signup_has_active_hold, capture_form_snapshot,
--     assert_signups_admin, assert_signups_editor, check_signup_receipt, store_signup_receipt,
--     signup_request_object, lock_form_for_change, apply_form_fields, apply_form_prices,
--     apply_form_payment_methods, apply_form_waivers, assert_form_capped_methods,
--     assert_form_publishable
-- * sign-up functions. Each is a security-definer core in onzio_private (empty search path, execute
--   granted to exactly one role) behind a security-invoker wrapper of the same name and grants in onzio:
--     staff (authenticated): save_form, publish_form, close_form, archive_form, restore_form_snapshot,
--       save_club_payment_method, publish_waiver_version, create_waiver_request,
--       mark_signup_payment_paid, undo_mark_signup_payment_paid, waive_signup_payment,
--       mark_signup_payment_refunded, cancel_signup
--     server (service_role): sign_waiver, submit_signup, create_payment_attempt,
--       record_payment_attempt_authorized, mark_payment_attempt_capturing,
--       confirm_payment_attempt_captured, release_payment_attempt, record_payment_provider_event,
--       finish_payment_provider_event, apply_provider_refund_event
--
-- Authorization: form, waiver and request functions use assert_signups_editor (the content-edit
-- decision, can_mutate_feature). Money buttons, cancellation and club payment methods use
-- assert_signups_admin (fresh session AND owner/admin role AND club not archived), never
-- can_mutate_feature, so they stay owner/admin only.
--
-- Spots: a signup holds a spot when it is confirmed (spot_confirmed_at set, not cancelled) or when one
-- of its payment attempts is authorized or capturing (authorize-first hold). An unpaid signup with no
-- such attempt holds nothing. Every capacity decision runs under the per-form advisory lock.
--
-- ROLLBACK NOTES (in this order; nothing here is applied automatically):
--   1. drop view onzio.signup_list;
--   2. drop the onzio wrappers:
--        drop function onzio.save_form(uuid, jsonb, uuid), onzio.publish_form(uuid, uuid, bigint, uuid),
--          onzio.close_form(uuid, uuid, bigint, uuid), onzio.archive_form(uuid, uuid, bigint, uuid),
--          onzio.restore_form_snapshot(uuid, uuid, bigint, bigint, uuid),
--          onzio.save_club_payment_method(uuid, jsonb, uuid),
--          onzio.publish_waiver_version(uuid, uuid, text, text, uuid),
--          onzio.create_waiver_request(uuid, uuid, text, text, timestamptz, uuid, uuid),
--          onzio.sign_waiver(uuid, uuid, uuid, text, text, text, uuid, text),
--          onzio.submit_signup(uuid, uuid, uuid, text, jsonb, text, uuid, text, jsonb),
--          onzio.create_payment_attempt(uuid, uuid, text, text, text, text, timestamptz, uuid),
--          onzio.record_payment_attempt_authorized(uuid, text, text, text, timestamptz, text),
--          onzio.mark_payment_attempt_capturing(uuid, uuid),
--          onzio.confirm_payment_attempt_captured(uuid, text, text, text, text),
--          onzio.release_payment_attempt(uuid, text, text, text, text, text, text),
--          onzio.record_payment_provider_event(text, text, uuid, text, text, timestamptz, text),
--          onzio.finish_payment_provider_event(text, text, text, text),
--          onzio.apply_provider_refund_event(uuid, text, text, integer, text, boolean),
--          onzio.mark_signup_payment_paid(uuid, uuid, uuid, text, uuid),
--          onzio.undo_mark_signup_payment_paid(uuid, uuid, text, uuid),
--          onzio.waive_signup_payment(uuid, uuid, text, uuid),
--          onzio.mark_signup_payment_refunded(uuid, uuid, integer, boolean, text, text, uuid),
--          onzio.cancel_signup(uuid, uuid, uuid);
--   3. drop the onzio_private cores (same names and argument lists as step 2, schema onzio_private);
--   4. drop the onzio_private helpers:
--        drop function onzio_private.assert_form_publishable(uuid, uuid),
--          onzio_private.assert_form_capped_methods(uuid, uuid),
--          onzio_private.apply_form_waivers(uuid, uuid, jsonb, boolean),
--          onzio_private.apply_form_payment_methods(uuid, uuid, jsonb, boolean),
--          onzio_private.apply_form_prices(uuid, uuid, jsonb, boolean),
--          onzio_private.apply_form_fields(uuid, uuid, jsonb),
--          onzio_private.lock_form_for_change(uuid, uuid, bigint),
--          onzio_private.signup_request_object(jsonb, text[], text),
--          onzio_private.store_signup_receipt(uuid, uuid, text, jsonb),
--          onzio_private.check_signup_receipt(uuid, uuid, text),
--          onzio_private.assert_signups_editor(uuid), onzio_private.assert_signups_admin(uuid),
--          onzio_private.capture_form_snapshot(uuid, uuid, bigint, uuid, text),
--          onzio_private.signup_has_active_hold(uuid, uuid),
--          onzio_private.form_spots_taken(uuid, uuid), onzio_private.lock_form(uuid, uuid);
--   5. drop index onzio.signup_payments_one_per_signup_key;
--   6. drop table onzio_private.form_snapshots;
--   7. notify pgrst, 'reload schema';

-- 1. Snapshot store and one-payment-per-signup index -------------------------------------------------

create table onzio_private.form_snapshots (
  club_id uuid not null
    constraint form_snapshots_club_id_fkey references onzio.clubs(id) on delete cascade,
  form_id uuid not null,
  revision bigint not null constraint form_snapshots_revision_check check (revision >= 1),
  snapshot jsonb not null constraint form_snapshots_snapshot_check check (jsonb_typeof(snapshot) = 'object'),
  actor_id uuid,
  reason text not null default 'save'
    constraint form_snapshots_reason_check
      check (reason in ('save', 'publish', 'close', 'archive', 'restore')),
  created_at timestamptz not null default now(),
  constraint form_snapshots_pkey primary key (club_id, form_id, revision),
  constraint form_snapshots_club_id_form_id_fkey foreign key (club_id, form_id)
    references onzio.forms(club_id, id) on delete cascade
);

comment on table onzio_private.form_snapshots is
  'SIGNUPS form configuration at each revision (form, fields, prices, payment methods, waivers), '
  'for deterministic Undo. Written and read only by the sign-up security-definer functions.';

alter table onzio_private.form_snapshots enable row level security;
revoke all on table onzio_private.form_snapshots from public, anon, authenticated, service_role;
grant select, insert on table onzio_private.form_snapshots to service_role;

create unique index signup_payments_one_per_signup_key
  on onzio.signup_payments (club_id, signup_id);

-- 2. Private helpers ---------------------------------------------------------------------------------

-- Serializes every capacity and lifecycle decision for one form (64-bit key namespaced by club and form).
create or replace function onzio_private.lock_form(p_club_id uuid, p_form_id uuid)
returns void
language plpgsql
set search_path = ''
as $$
begin
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('onzio:form:' || p_club_id::text || ':' || p_form_id::text, 0)
  );
end;
$$;

-- Confirmed spots plus authorize-first holds. Unpaid signups without an authorized or capturing
-- attempt hold nothing.
create or replace function onzio_private.form_spots_taken(p_club_id uuid, p_form_id uuid)
returns integer
language sql
stable
set search_path = ''
as $$
  select pg_catalog.count(*)::integer
  from onzio.signups s
  where s.club_id = p_club_id
    and s.form_id = p_form_id
    and s.cancelled_at is null
    and (
      s.spot_confirmed_at is not null
      or exists (
        select 1
        from onzio.signup_payments p
        join onzio.signup_payment_attempts a on a.club_id = p.club_id and a.payment_id = p.id
        where p.club_id = s.club_id
          and p.signup_id = s.id
          and a.outcome in ('authorized', 'capturing')
      )
    );
$$;

create or replace function onzio_private.signup_has_active_hold(p_club_id uuid, p_signup_id uuid)
returns boolean
language sql
stable
set search_path = ''
as $$
  select exists (
    select 1
    from onzio.signup_payments p
    join onzio.signup_payment_attempts a on a.club_id = p.club_id and a.payment_id = p.id
    where p.club_id = p_club_id
      and p.signup_id = p_signup_id
      and a.outcome in ('authorized', 'capturing')
  );
$$;

create or replace function onzio_private.capture_form_snapshot(
  p_club_id uuid,
  p_form_id uuid,
  p_revision bigint,
  p_actor_id uuid,
  p_reason text
) returns void
language plpgsql
set search_path = ''
as $$
declare
  v_snapshot jsonb;
begin
  select pg_catalog.jsonb_build_object(
    'form', pg_catalog.jsonb_build_object(
      'slug', f.slug,
      'title', f.title,
      'description', f.description,
      'kind', f.kind,
      'participant_mode', f.participant_mode,
      'status', f.status,
      'closed_at', f.closed_at,
      'archived_at', f.archived_at,
      'capacity', f.capacity,
      'collect_payment', f.collect_payment,
      'currency', f.currency,
      'revision', f.revision
    ),
    'fields', coalesce((
      select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'field_key', ff.field_key,
          'label', ff.label,
          'field_type', ff.field_type,
          'options', ff.options,
          'required', ff.required,
          'is_core', ff.is_core,
          'participant_scope', ff.participant_scope
        ) order by ff.position, ff.field_key
      )
      from onzio.form_fields ff
      where ff.club_id = f.club_id and ff.form_id = f.id
    ), '[]'::jsonb),
    'prices', coalesce((
      select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'id', fp.id,
          'label', fp.label,
          'amount_cents', fp.amount_cents,
          'active', fp.active
        ) order by fp.position, fp.id
      )
      from onzio.form_prices fp
      where fp.club_id = f.club_id and fp.form_id = f.id
    ), '[]'::jsonb),
    'payment_method_ids', coalesce((
      select pg_catalog.jsonb_agg(fm.method_id order by fm.method_id)
      from onzio.form_payment_methods fm
      where fm.club_id = f.club_id and fm.form_id = f.id
    ), '[]'::jsonb),
    'waivers', coalesce((
      select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object('waiver_id', fw.waiver_id, 'position', fw.position)
        order by fw.position, fw.waiver_id
      )
      from onzio.form_waivers fw
      where fw.club_id = f.club_id and fw.form_id = f.id
    ), '[]'::jsonb)
  )
  into v_snapshot
  from onzio.forms f
  where f.club_id = p_club_id and f.id = p_form_id;

  if v_snapshot is null then
    raise exception 'FORM_NOT_FOUND' using errcode = 'P0002';
  end if;

  insert into onzio_private.form_snapshots (club_id, form_id, revision, snapshot, actor_id, reason)
  values (p_club_id, p_form_id, p_revision, v_snapshot, p_actor_id, p_reason);
end;
$$;

-- Money buttons and club payment methods: fresh session, owner or admin, club not archived. Does not
-- use can_mutate_feature on purpose.
create or replace function onzio_private.assert_signups_admin(p_club_id uuid)
returns void
language plpgsql
set search_path = ''
as $$
begin
  if not coalesce(
    p_club_id is not null
    and onzio_private.is_club_session_fresh()
    and onzio_private.has_club_role(p_club_id, array['owner', 'admin'])
    and exists (
      select 1 from onzio.clubs c where c.id = p_club_id and c.lifecycle <> 'archived'
    ),
    false
  ) then
    raise exception 'NOT_AUTHORIZED' using errcode = '42501';
  end if;
end;
$$;

-- Forms, waivers and waiver requests: the club content-edit decision.
create or replace function onzio_private.assert_signups_editor(p_club_id uuid)
returns void
language plpgsql
set search_path = ''
as $$
begin
  if not coalesce(p_club_id is not null and onzio_private.can_mutate_feature(p_club_id, 'signups'), false) then
    raise exception 'NOT_AUTHORIZED' using errcode = '42501';
  end if;
end;
$$;

-- Returns the stored response for a replayed operation id (same action), null when the operation is
-- new or no operation id was given. The advisory lock makes a concurrent replay wait for the first
-- call and then read its receipt.
create or replace function onzio_private.check_signup_receipt(
  p_club_id uuid,
  p_operation_id uuid,
  p_action text
) returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_action text;
  v_response jsonb;
begin
  if p_operation_id is null then
    return null;
  end if;
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('onzio:signup-receipt:' || p_club_id::text || ':' || p_operation_id::text, 0)
  );
  select r.action, r.response
  into v_action, v_response
  from onzio_private.signup_action_receipts r
  where r.club_id = p_club_id and r.operation_id = p_operation_id;
  if not found then
    return null;
  end if;
  if v_action is distinct from p_action then
    raise exception 'IDEMPOTENCY_CONFLICT'
      using errcode = '23505',
        detail = 'the operation id was already used for another action';
  end if;
  return v_response;
end;
$$;

create or replace function onzio_private.store_signup_receipt(
  p_club_id uuid,
  p_operation_id uuid,
  p_action text,
  p_response jsonb
) returns void
language plpgsql
set search_path = ''
as $$
begin
  if p_operation_id is null then
    return;
  end if;
  insert into onzio_private.signup_action_receipts (club_id, operation_id, action, response)
  values (p_club_id, p_operation_id, p_action, p_response);
end;
$$;

-- Raises p_code unless p_value is a JSON object whose keys are all in p_allowed.
create or replace function onzio_private.signup_request_object(
  p_value jsonb,
  p_allowed text[],
  p_code text
) returns void
language plpgsql
set search_path = ''
as $$
begin
  if p_value is null or pg_catalog.jsonb_typeof(p_value) <> 'object' then
    raise exception '%', p_code using errcode = '22023';
  end if;
  if exists (
    select 1 from pg_catalog.jsonb_object_keys(p_value) k where k <> all (p_allowed)
  ) then
    raise exception '%', p_code using errcode = '22023', detail = 'unknown key';
  end if;
end;
$$;

-- Takes the form lock, locks the row and checks the expected revision (null skips the check).
create or replace function onzio_private.lock_form_for_change(
  p_club_id uuid,
  p_form_id uuid,
  p_expected_revision bigint
) returns onzio.forms
language plpgsql
set search_path = ''
as $$
declare
  v_form onzio.forms;
begin
  if p_club_id is null or p_form_id is null then
    raise exception 'FORM_NOT_FOUND' using errcode = 'P0002';
  end if;
  perform onzio_private.lock_form(p_club_id, p_form_id);
  select f.* into v_form
  from onzio.forms f
  where f.club_id = p_club_id and f.id = p_form_id
  for update;
  if not found then
    raise exception 'FORM_NOT_FOUND' using errcode = 'P0002';
  end if;
  if p_expected_revision is not null and p_expected_revision <> v_form.revision then
    raise exception 'REVISION_CONFLICT'
      using errcode = '40001',
        detail = pg_catalog.format('expected revision %s, current revision %s', p_expected_revision, v_form.revision);
  end if;
  return v_form;
end;
$$;

-- Replaces the form's fields with p_fields (array order is position), upserting by field_key.
create or replace function onzio_private.apply_form_fields(p_club_id uuid, p_form_id uuid, p_fields jsonb)
returns void
language plpgsql
set search_path = ''
as $$
declare
  v_item jsonb;
  v_keys text[];
begin
  if p_fields is null or pg_catalog.jsonb_typeof(p_fields) <> 'array' then
    raise exception 'INVALID_FORM_REQUEST' using errcode = '22023', detail = 'fields must be an array';
  end if;
  for v_item in select e from pg_catalog.jsonb_array_elements(p_fields) e loop
    perform onzio_private.signup_request_object(
      v_item,
      array['field_key', 'label', 'field_type', 'options', 'required', 'is_core', 'participant_scope'],
      'INVALID_FORM_REQUEST'
    );
    if pg_catalog.jsonb_typeof(v_item -> 'field_key') is distinct from 'string' then
      raise exception 'INVALID_FORM_REQUEST' using errcode = '22023', detail = 'field_key must be a string';
    end if;
  end loop;
  v_keys := array(select e ->> 'field_key' from pg_catalog.jsonb_array_elements(p_fields) e);
  if pg_catalog.cardinality(v_keys) <> (select pg_catalog.count(distinct k) from pg_catalog.unnest(v_keys) k) then
    raise exception 'INVALID_FORM_REQUEST' using errcode = '22023', detail = 'duplicate field_key';
  end if;

  delete from onzio.form_fields ff
  where ff.club_id = p_club_id and ff.form_id = p_form_id and ff.field_key <> all (v_keys);

  insert into onzio.form_fields (
    club_id, form_id, field_key, label, field_type, options, required, is_core, participant_scope, position
  )
  select
    p_club_id,
    p_form_id,
    t.e ->> 'field_key',
    t.e ->> 'label',
    t.e ->> 'field_type',
    coalesce(t.e -> 'options', '[]'::jsonb),
    coalesce((t.e ->> 'required')::boolean, false),
    coalesce((t.e ->> 'is_core')::boolean, false),
    coalesce(t.e ->> 'participant_scope', 'all'),
    (t.ord - 1)::integer
  from pg_catalog.jsonb_array_elements(p_fields) with ordinality as t(e, ord)
  on conflict (club_id, form_id, field_key) do update
  set label = excluded.label,
      field_type = excluded.field_type,
      options = excluded.options,
      required = excluded.required,
      is_core = excluded.is_core,
      participant_scope = excluded.participant_scope,
      position = excluded.position;
end;
$$;

-- Upserts prices by id. A price omitted from p_prices is deleted when no signup references it and
-- deactivated otherwise (signups reference prices on delete restrict). p_restore lets an id that no
-- longer exists be re-inserted with that id (Undo of a deletion); a save refuses unknown ids.
create or replace function onzio_private.apply_form_prices(
  p_club_id uuid,
  p_form_id uuid,
  p_prices jsonb,
  p_restore boolean
) returns void
language plpgsql
set search_path = ''
as $$
declare
  v_item jsonb;
  v_ids uuid[];
begin
  if p_prices is null or pg_catalog.jsonb_typeof(p_prices) <> 'array' then
    raise exception 'INVALID_FORM_REQUEST' using errcode = '22023', detail = 'prices must be an array';
  end if;
  for v_item in select e from pg_catalog.jsonb_array_elements(p_prices) e loop
    perform onzio_private.signup_request_object(
      v_item, array['id', 'label', 'amount_cents', 'active'], 'INVALID_FORM_REQUEST'
    );
  end loop;
  v_ids := array(
    select (e ->> 'id')::uuid from pg_catalog.jsonb_array_elements(p_prices) e where e ->> 'id' is not null
  );
  if pg_catalog.cardinality(v_ids) <> (select pg_catalog.count(distinct i) from pg_catalog.unnest(v_ids) i) then
    raise exception 'INVALID_FORM_REQUEST' using errcode = '22023', detail = 'duplicate price id';
  end if;
  -- An id that belongs to another form of the club is never taken over.
  if exists (
    select 1 from onzio.form_prices fp
    where fp.club_id = p_club_id and fp.id = any (v_ids) and fp.form_id <> p_form_id
  ) then
    raise exception 'INVALID_PRICE_OPTION' using errcode = '22023';
  end if;
  if not p_restore and exists (
    select 1 from pg_catalog.unnest(v_ids) i
    where not exists (
      select 1 from onzio.form_prices fp
      where fp.club_id = p_club_id and fp.form_id = p_form_id and fp.id = i
    )
  ) then
    raise exception 'INVALID_PRICE_OPTION' using errcode = '22023';
  end if;

  update onzio.form_prices fp
  set active = false
  where fp.club_id = p_club_id
    and fp.form_id = p_form_id
    and fp.id <> all (v_ids)
    and fp.active
    and exists (select 1 from onzio.signups s where s.club_id = fp.club_id and s.price_option_id = fp.id);

  delete from onzio.form_prices fp
  where fp.club_id = p_club_id
    and fp.form_id = p_form_id
    and fp.id <> all (v_ids)
    and not exists (select 1 from onzio.signups s where s.club_id = fp.club_id and s.price_option_id = fp.id);

  insert into onzio.form_prices (club_id, id, form_id, label, amount_cents, active, position)
  select
    p_club_id,
    coalesce((t.e ->> 'id')::uuid, pg_catalog.gen_random_uuid()),
    p_form_id,
    t.e ->> 'label',
    (t.e ->> 'amount_cents')::integer,
    coalesce((t.e ->> 'active')::boolean, true),
    (t.ord - 1)::integer
  from pg_catalog.jsonb_array_elements(p_prices) with ordinality as t(e, ord)
  on conflict (club_id, id) do update
  set label = excluded.label,
      amount_cents = excluded.amount_cents,
      active = excluded.active,
      position = excluded.position;
end;
$$;

-- Replaces the form's payment methods. p_strict refuses an id that is not one of the club's methods;
-- otherwise (restore) such ids are dropped.
create or replace function onzio_private.apply_form_payment_methods(
  p_club_id uuid,
  p_form_id uuid,
  p_method_ids jsonb,
  p_strict boolean
) returns void
language plpgsql
set search_path = ''
as $$
declare
  v_ids uuid[];
begin
  if p_method_ids is null or pg_catalog.jsonb_typeof(p_method_ids) <> 'array' or exists (
    select 1 from pg_catalog.jsonb_array_elements(p_method_ids) e where pg_catalog.jsonb_typeof(e) <> 'string'
  ) then
    raise exception 'INVALID_FORM_REQUEST' using errcode = '22023', detail = 'payment_method_ids must be an array of ids';
  end if;
  v_ids := array(select distinct e::uuid from pg_catalog.jsonb_array_elements_text(p_method_ids) e);
  if p_strict then
    if pg_catalog.jsonb_array_length(p_method_ids) <> pg_catalog.cardinality(v_ids)
       or pg_catalog.cardinality(v_ids) <> (
         select pg_catalog.count(*) from onzio.club_payment_methods m
         where m.club_id = p_club_id and m.id = any (v_ids)
       ) then
      raise exception 'INVALID_PAYMENT_METHOD' using errcode = '22023';
    end if;
  else
    v_ids := array(
      select m.id from onzio.club_payment_methods m where m.club_id = p_club_id and m.id = any (v_ids)
    );
  end if;

  delete from onzio.form_payment_methods fm
  where fm.club_id = p_club_id and fm.form_id = p_form_id and fm.method_id <> all (v_ids);

  insert into onzio.form_payment_methods (club_id, form_id, method_id)
  select p_club_id, p_form_id, i from pg_catalog.unnest(v_ids) i
  on conflict (club_id, form_id, method_id) do nothing;
end;
$$;

-- Replaces the form's waivers (array order is position). p_strict refuses an id that is not one of
-- the club's waivers; otherwise (restore) such ids are dropped.
create or replace function onzio_private.apply_form_waivers(
  p_club_id uuid,
  p_form_id uuid,
  p_waiver_ids jsonb,
  p_strict boolean
) returns void
language plpgsql
set search_path = ''
as $$
declare
  v_ids uuid[];
begin
  if p_waiver_ids is null or pg_catalog.jsonb_typeof(p_waiver_ids) <> 'array' or exists (
    select 1 from pg_catalog.jsonb_array_elements(p_waiver_ids) e where pg_catalog.jsonb_typeof(e) <> 'string'
  ) then
    raise exception 'INVALID_FORM_REQUEST' using errcode = '22023', detail = 'waiver_ids must be an array of ids';
  end if;
  v_ids := array(
    select t.e::uuid from pg_catalog.jsonb_array_elements_text(p_waiver_ids) with ordinality as t(e, ord)
    order by t.ord
  );
  if pg_catalog.cardinality(v_ids) <> (select pg_catalog.count(distinct i) from pg_catalog.unnest(v_ids) i) then
    raise exception 'INVALID_FORM_REQUEST' using errcode = '22023', detail = 'duplicate waiver id';
  end if;
  if p_strict then
    if pg_catalog.cardinality(v_ids) <> (
      select pg_catalog.count(*) from onzio.waivers w where w.club_id = p_club_id and w.id = any (v_ids)
    ) then
      raise exception 'INVALID_WAIVER' using errcode = '22023';
    end if;
  else
    v_ids := array(
      select t.i from pg_catalog.unnest(v_ids) with ordinality as t(i, ord)
      where exists (select 1 from onzio.waivers w where w.club_id = p_club_id and w.id = t.i)
      order by t.ord
    );
  end if;

  delete from onzio.form_waivers fw
  where fw.club_id = p_club_id and fw.form_id = p_form_id and fw.waiver_id <> all (v_ids);

  insert into onzio.form_waivers (club_id, form_id, waiver_id, position)
  select p_club_id, p_form_id, t.i, (t.ord - 1)::integer
  from pg_catalog.unnest(v_ids) with ordinality as t(i, ord)
  on conflict (club_id, form_id, waiver_id) do update set position = excluded.position;
end;
$$;

-- A paid form with a capacity takes money authorize-first, which only the Stripe provider supports.
create or replace function onzio_private.assert_form_capped_methods(p_club_id uuid, p_form_id uuid)
returns void
language plpgsql
set search_path = ''
as $$
begin
  if exists (
    select 1
    from onzio.forms f
    join onzio.form_payment_methods fm on fm.club_id = f.club_id and fm.form_id = f.id
    join onzio.club_payment_methods m on m.club_id = fm.club_id and m.id = fm.method_id
    where f.club_id = p_club_id
      and f.id = p_form_id
      and f.capacity is not null
      and f.collect_payment
      and not (m.kind = 'provider' and m.provider = 'stripe')
  ) then
    raise exception 'CAPPED_FORM_REQUIRES_MANUAL_CAPTURE_METHOD' using errcode = '22023';
  end if;
end;
$$;

create or replace function onzio_private.assert_form_publishable(p_club_id uuid, p_form_id uuid)
returns void
language plpgsql
set search_path = ''
as $$
declare
  v_form onzio.forms;
begin
  select f.* into v_form from onzio.forms f where f.club_id = p_club_id and f.id = p_form_id;
  if not found then
    raise exception 'FORM_NOT_FOUND' using errcode = 'P0002';
  end if;
  if not exists (
    select 1 from onzio.form_fields ff where ff.club_id = p_club_id and ff.form_id = p_form_id
  ) then
    raise exception 'FORM_MISSING_FIELDS' using errcode = '55000';
  end if;
  if v_form.collect_payment then
    if not exists (
      select 1 from onzio.form_prices fp
      where fp.club_id = p_club_id and fp.form_id = p_form_id and fp.active
    ) then
      raise exception 'FORM_MISSING_ACTIVE_PRICE' using errcode = '55000';
    end if;
    if not exists (
      select 1
      from onzio.form_payment_methods fm
      join onzio.club_payment_methods m on m.club_id = fm.club_id and m.id = fm.method_id
      where fm.club_id = p_club_id and fm.form_id = p_form_id and m.enabled
    ) then
      raise exception 'FORM_MISSING_PAYMENT_METHOD' using errcode = '55000';
    end if;
  end if;
  perform onzio_private.assert_form_capped_methods(p_club_id, p_form_id);
  if exists (
    select 1
    from onzio.form_waivers fw
    join onzio.waivers w on w.club_id = fw.club_id and w.id = fw.waiver_id
    where fw.club_id = p_club_id
      and fw.form_id = p_form_id
      and (w.archived_at is not null or w.current_version_id is null)
  ) then
    raise exception 'FORM_WAIVER_UNPUBLISHED' using errcode = '55000';
  end if;
end;
$$;

revoke all on function onzio_private.lock_form(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function onzio_private.form_spots_taken(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function onzio_private.signup_has_active_hold(uuid, uuid)
  from public, anon, authenticated, service_role;
revoke all on function onzio_private.capture_form_snapshot(uuid, uuid, bigint, uuid, text)
  from public, anon, authenticated, service_role;
revoke all on function onzio_private.assert_signups_admin(uuid) from public, anon, authenticated, service_role;
revoke all on function onzio_private.assert_signups_editor(uuid) from public, anon, authenticated, service_role;
revoke all on function onzio_private.check_signup_receipt(uuid, uuid, text)
  from public, anon, authenticated, service_role;
revoke all on function onzio_private.store_signup_receipt(uuid, uuid, text, jsonb)
  from public, anon, authenticated, service_role;
revoke all on function onzio_private.signup_request_object(jsonb, text[], text)
  from public, anon, authenticated, service_role;
revoke all on function onzio_private.lock_form_for_change(uuid, uuid, bigint)
  from public, anon, authenticated, service_role;
revoke all on function onzio_private.apply_form_fields(uuid, uuid, jsonb)
  from public, anon, authenticated, service_role;
revoke all on function onzio_private.apply_form_prices(uuid, uuid, jsonb, boolean)
  from public, anon, authenticated, service_role;
revoke all on function onzio_private.apply_form_payment_methods(uuid, uuid, jsonb, boolean)
  from public, anon, authenticated, service_role;
revoke all on function onzio_private.apply_form_waivers(uuid, uuid, jsonb, boolean)
  from public, anon, authenticated, service_role;
revoke all on function onzio_private.assert_form_capped_methods(uuid, uuid)
  from public, anon, authenticated, service_role;
revoke all on function onzio_private.assert_form_publishable(uuid, uuid)
  from public, anon, authenticated, service_role;

-- 3. Group A: form save, lifecycle and Undo (staff, content-edit decision) ---------------------------

create or replace function onzio_private.save_form(p_club_id uuid, p_request jsonb, p_operation_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_receipt jsonb;
  v_form onzio.forms;
  v_form_id uuid;
  v_new boolean;
  v_explicit_methods boolean;
  v_snapshot jsonb;
  v_result jsonb;
begin
  perform onzio_private.assert_signups_editor(p_club_id);
  v_receipt := onzio_private.check_signup_receipt(p_club_id, p_operation_id, 'save_form');
  if v_receipt is not null then
    return v_receipt;
  end if;

  perform onzio_private.signup_request_object(
    p_request,
    array[
      'form_id', 'expected_revision', 'slug', 'title', 'description', 'kind', 'participant_mode',
      'capacity', 'collect_payment', 'fields', 'prices', 'payment_method_ids', 'waiver_ids'
    ],
    'INVALID_FORM_REQUEST'
  );
  v_form_id := (p_request ->> 'form_id')::uuid;
  v_new := v_form_id is null;
  v_explicit_methods := pg_catalog.jsonb_typeof(p_request -> 'payment_method_ids') is not distinct from 'array';

  if v_new then
    insert into onzio.forms (
      club_id, slug, title, description, kind, participant_mode, capacity, collect_payment, status, revision
    ) values (
      p_club_id,
      p_request ->> 'slug',
      p_request ->> 'title',
      coalesce(p_request ->> 'description', ''),
      coalesce(p_request ->> 'kind', 'registration'),
      coalesce(p_request ->> 'participant_mode', 'both'),
      (p_request ->> 'capacity')::integer,
      coalesce((p_request ->> 'collect_payment')::boolean, false),
      'draft',
      1
    )
    returning * into v_form;
  else
    v_form := onzio_private.lock_form_for_change(
      p_club_id, v_form_id, (p_request ->> 'expected_revision')::bigint
    );
    if v_form.archived_at is not null then
      raise exception 'FORM_ARCHIVED' using errcode = '55000';
    end if;
    update onzio.forms f
    set slug = coalesce(p_request ->> 'slug', f.slug),
        title = coalesce(p_request ->> 'title', f.title),
        description = case when p_request ? 'description' then coalesce(p_request ->> 'description', '') else f.description end,
        kind = coalesce(p_request ->> 'kind', f.kind),
        participant_mode = coalesce(p_request ->> 'participant_mode', f.participant_mode),
        capacity = case when p_request ? 'capacity' then (p_request ->> 'capacity')::integer else f.capacity end,
        collect_payment = coalesce((p_request ->> 'collect_payment')::boolean, f.collect_payment),
        revision = f.revision + 1
    where f.club_id = p_club_id and f.id = v_form_id
    returning f.* into v_form;
  end if;

  if p_request ? 'fields' then
    perform onzio_private.apply_form_fields(p_club_id, v_form.id, p_request -> 'fields');
  end if;
  if p_request ? 'prices' then
    perform onzio_private.apply_form_prices(p_club_id, v_form.id, p_request -> 'prices', false);
  end if;
  if v_explicit_methods then
    perform onzio_private.apply_form_payment_methods(p_club_id, v_form.id, p_request -> 'payment_method_ids', true);
  elsif v_new then
    -- Default: every enabled club method; for a paid form with a capacity, only the enabled Stripe one.
    insert into onzio.form_payment_methods (club_id, form_id, method_id)
    select p_club_id, v_form.id, m.id
    from onzio.club_payment_methods m
    where m.club_id = p_club_id
      and m.enabled
      and (
        v_form.capacity is null
        or not v_form.collect_payment
        or (m.kind = 'provider' and m.provider = 'stripe')
      );
  end if;
  if p_request ? 'waiver_ids' then
    perform onzio_private.apply_form_waivers(p_club_id, v_form.id, p_request -> 'waiver_ids', true);
  end if;

  if v_explicit_methods then
    perform onzio_private.assert_form_capped_methods(p_club_id, v_form.id);
  end if;
  -- An open form stays publishable after every save.
  if v_form.status = 'open' then
    perform onzio_private.assert_form_publishable(p_club_id, v_form.id);
  end if;

  perform onzio_private.capture_form_snapshot(p_club_id, v_form.id, v_form.revision, auth.uid(), 'save');
  select s.snapshot into v_snapshot
  from onzio_private.form_snapshots s
  where s.club_id = p_club_id and s.form_id = v_form.id and s.revision = v_form.revision;

  v_result := pg_catalog.jsonb_build_object(
    'form_id', v_form.id,
    'revision', v_form.revision,
    'status', v_form.status,
    'snapshot', v_snapshot
  );
  perform onzio_private.store_signup_receipt(p_club_id, p_operation_id, 'save_form', v_result);
  return v_result;
end;
$$;

create or replace function onzio_private.publish_form(
  p_club_id uuid,
  p_form_id uuid,
  p_expected_revision bigint,
  p_operation_id uuid
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_receipt jsonb;
  v_form onzio.forms;
  v_result jsonb;
begin
  perform onzio_private.assert_signups_editor(p_club_id);
  v_receipt := onzio_private.check_signup_receipt(p_club_id, p_operation_id, 'publish_form');
  if v_receipt is not null then
    return v_receipt;
  end if;

  v_form := onzio_private.lock_form_for_change(p_club_id, p_form_id, p_expected_revision);
  if v_form.archived_at is not null then
    raise exception 'FORM_ARCHIVED' using errcode = '55000';
  end if;
  perform onzio_private.assert_form_publishable(p_club_id, p_form_id);

  update onzio.forms f
  set status = 'open', closed_at = null, revision = f.revision + 1
  where f.club_id = p_club_id and f.id = p_form_id
  returning f.* into v_form;

  perform onzio_private.capture_form_snapshot(p_club_id, p_form_id, v_form.revision, auth.uid(), 'publish');
  v_result := pg_catalog.jsonb_build_object('form_id', v_form.id, 'revision', v_form.revision, 'status', v_form.status);
  perform onzio_private.store_signup_receipt(p_club_id, p_operation_id, 'publish_form', v_result);
  return v_result;
end;
$$;

create or replace function onzio_private.close_form(
  p_club_id uuid,
  p_form_id uuid,
  p_expected_revision bigint,
  p_operation_id uuid
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_receipt jsonb;
  v_form onzio.forms;
  v_result jsonb;
begin
  perform onzio_private.assert_signups_editor(p_club_id);
  v_receipt := onzio_private.check_signup_receipt(p_club_id, p_operation_id, 'close_form');
  if v_receipt is not null then
    return v_receipt;
  end if;

  v_form := onzio_private.lock_form_for_change(p_club_id, p_form_id, p_expected_revision);
  update onzio.forms f
  set status = 'closed',
      closed_at = case when f.status = 'closed' then f.closed_at else pg_catalog.now() end,
      revision = f.revision + 1
  where f.club_id = p_club_id and f.id = p_form_id
  returning f.* into v_form;

  perform onzio_private.capture_form_snapshot(p_club_id, p_form_id, v_form.revision, auth.uid(), 'close');
  v_result := pg_catalog.jsonb_build_object(
    'form_id', v_form.id, 'revision', v_form.revision, 'status', v_form.status, 'closed_at', v_form.closed_at
  );
  perform onzio_private.store_signup_receipt(p_club_id, p_operation_id, 'close_form', v_result);
  return v_result;
end;
$$;

create or replace function onzio_private.archive_form(
  p_club_id uuid,
  p_form_id uuid,
  p_expected_revision bigint,
  p_operation_id uuid
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_receipt jsonb;
  v_form onzio.forms;
  v_result jsonb;
begin
  perform onzio_private.assert_signups_editor(p_club_id);
  v_receipt := onzio_private.check_signup_receipt(p_club_id, p_operation_id, 'archive_form');
  if v_receipt is not null then
    return v_receipt;
  end if;

  v_form := onzio_private.lock_form_for_change(p_club_id, p_form_id, p_expected_revision);
  update onzio.forms f
  set archived_at = coalesce(f.archived_at, pg_catalog.now()),
      status = case when f.status = 'open' then 'closed' else f.status end,
      closed_at = case when f.status = 'open' then pg_catalog.now() else f.closed_at end,
      revision = f.revision + 1
  where f.club_id = p_club_id and f.id = p_form_id
  returning f.* into v_form;

  perform onzio_private.capture_form_snapshot(p_club_id, p_form_id, v_form.revision, auth.uid(), 'archive');
  v_result := pg_catalog.jsonb_build_object(
    'form_id', v_form.id, 'revision', v_form.revision, 'status', v_form.status, 'archived_at', v_form.archived_at
  );
  perform onzio_private.store_signup_receipt(p_club_id, p_operation_id, 'archive_form', v_result);
  return v_result;
end;
$$;

-- Deterministic Undo: puts the form configuration back as it was at p_target_revision. Never touches
-- signups, payments or signatures; prices referenced by signups are kept (deactivated if omitted),
-- payment methods and waivers that no longer exist are skipped.
create or replace function onzio_private.restore_form_snapshot(
  p_club_id uuid,
  p_form_id uuid,
  p_target_revision bigint,
  p_expected_revision bigint,
  p_operation_id uuid
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_receipt jsonb;
  v_form onzio.forms;
  v_snapshot jsonb;
  v_target jsonb;
  v_result jsonb;
begin
  perform onzio_private.assert_signups_editor(p_club_id);
  v_receipt := onzio_private.check_signup_receipt(p_club_id, p_operation_id, 'restore_form_snapshot');
  if v_receipt is not null then
    return v_receipt;
  end if;

  v_form := onzio_private.lock_form_for_change(p_club_id, p_form_id, p_expected_revision);
  select s.snapshot into v_snapshot
  from onzio_private.form_snapshots s
  where s.club_id = p_club_id and s.form_id = p_form_id and s.revision = p_target_revision;
  if not found then
    raise exception 'SNAPSHOT_NOT_FOUND' using errcode = 'P0002';
  end if;
  v_target := v_snapshot -> 'form';

  update onzio.forms f
  set slug = v_target ->> 'slug',
      title = v_target ->> 'title',
      description = v_target ->> 'description',
      kind = v_target ->> 'kind',
      participant_mode = v_target ->> 'participant_mode',
      capacity = (v_target ->> 'capacity')::integer,
      collect_payment = (v_target ->> 'collect_payment')::boolean,
      status = v_target ->> 'status',
      closed_at = case
        when v_target ->> 'status' = 'closed'
          then coalesce((v_target ->> 'closed_at')::timestamptz, pg_catalog.now())
      end,
      archived_at = (v_target ->> 'archived_at')::timestamptz,
      revision = f.revision + 1
  where f.club_id = p_club_id and f.id = p_form_id
  returning f.* into v_form;

  perform onzio_private.apply_form_fields(p_club_id, p_form_id, coalesce(v_snapshot -> 'fields', '[]'::jsonb));
  perform onzio_private.apply_form_prices(p_club_id, p_form_id, coalesce(v_snapshot -> 'prices', '[]'::jsonb), true);
  perform onzio_private.apply_form_payment_methods(
    p_club_id, p_form_id, coalesce(v_snapshot -> 'payment_method_ids', '[]'::jsonb), false
  );
  perform onzio_private.apply_form_waivers(
    p_club_id,
    p_form_id,
    coalesce((
      select pg_catalog.jsonb_agg(t.w -> 'waiver_id' order by t.ord)
      from pg_catalog.jsonb_array_elements(v_snapshot -> 'waivers') with ordinality as t(w, ord)
    ), '[]'::jsonb),
    false
  );

  if v_form.status = 'open' then
    perform onzio_private.assert_form_publishable(p_club_id, p_form_id);
  end if;

  perform onzio_private.capture_form_snapshot(p_club_id, p_form_id, v_form.revision, auth.uid(), 'restore');
  v_result := pg_catalog.jsonb_build_object(
    'form_id', v_form.id,
    'revision', v_form.revision,
    'status', v_form.status,
    'restored_revision', p_target_revision
  );
  perform onzio_private.store_signup_receipt(p_club_id, p_operation_id, 'restore_form_snapshot', v_result);
  return v_result;
end;
$$;

-- 4. Group B: club payment methods (owners and admins) -----------------------------------------------

create or replace function onzio_private.save_club_payment_method(
  p_club_id uuid,
  p_request jsonb,
  p_operation_id uuid
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_receipt jsonb;
  v_method onzio.club_payment_methods;
  v_id uuid;
  v_result jsonb;
begin
  perform onzio_private.assert_signups_admin(p_club_id);
  v_receipt := onzio_private.check_signup_receipt(p_club_id, p_operation_id, 'save_club_payment_method');
  if v_receipt is not null then
    return v_receipt;
  end if;

  perform onzio_private.signup_request_object(
    p_request,
    array['id', 'kind', 'provider', 'label', 'instructions', 'link_url', 'enabled', 'position'],
    'INVALID_PAYMENT_METHOD_REQUEST'
  );
  v_id := (p_request ->> 'id')::uuid;

  if v_id is null then
    insert into onzio.club_payment_methods (
      club_id, kind, provider, label, instructions, link_url, enabled, position
    ) values (
      p_club_id,
      p_request ->> 'kind',
      p_request ->> 'provider',
      p_request ->> 'label',
      p_request ->> 'instructions',
      p_request ->> 'link_url',
      coalesce((p_request ->> 'enabled')::boolean, true),
      coalesce((p_request ->> 'position')::integer, 0)
    )
    returning * into v_method;
  else
    update onzio.club_payment_methods m
    set kind = coalesce(p_request ->> 'kind', m.kind),
        provider = case when p_request ? 'provider' then p_request ->> 'provider' else m.provider end,
        label = coalesce(p_request ->> 'label', m.label),
        instructions = case when p_request ? 'instructions' then p_request ->> 'instructions' else m.instructions end,
        link_url = case when p_request ? 'link_url' then p_request ->> 'link_url' else m.link_url end,
        enabled = coalesce((p_request ->> 'enabled')::boolean, m.enabled),
        position = coalesce((p_request ->> 'position')::integer, m.position)
    where m.club_id = p_club_id and m.id = v_id
    returning m.* into v_method;
    if not found then
      raise exception 'PAYMENT_METHOD_NOT_FOUND' using errcode = 'P0002';
    end if;
  end if;

  v_result := pg_catalog.to_jsonb(v_method);
  perform onzio_private.store_signup_receipt(p_club_id, p_operation_id, 'save_club_payment_method', v_result);
  return v_result;
end;
$$;

-- 5. Group C: waivers -------------------------------------------------------------------------------

create or replace function onzio_private.publish_waiver_version(
  p_club_id uuid,
  p_waiver_id uuid,
  p_title text,
  p_body text,
  p_operation_id uuid
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_receipt jsonb;
  v_waiver onzio.waivers;
  v_digest text;
  v_version_id uuid;
  v_version_number integer;
  v_result jsonb;
begin
  perform onzio_private.assert_signups_editor(p_club_id);
  v_receipt := onzio_private.check_signup_receipt(p_club_id, p_operation_id, 'publish_waiver_version');
  if v_receipt is not null then
    return v_receipt;
  end if;
  if p_body is null then
    raise exception 'INVALID_WAIVER_REQUEST' using errcode = '22023', detail = 'body is required';
  end if;

  if p_waiver_id is null then
    if p_title is null then
      raise exception 'INVALID_WAIVER_REQUEST' using errcode = '22023', detail = 'title is required';
    end if;
    insert into onzio.waivers (club_id, title) values (p_club_id, p_title) returning * into v_waiver;
  else
    select w.* into v_waiver
    from onzio.waivers w
    where w.club_id = p_club_id and w.id = p_waiver_id
    for update;
    if not found then
      raise exception 'WAIVER_NOT_FOUND' using errcode = 'P0002';
    end if;
    if v_waiver.archived_at is not null then
      raise exception 'WAIVER_ARCHIVED' using errcode = '55000';
    end if;
    if p_title is not null then
      update onzio.waivers w set title = p_title
      where w.club_id = p_club_id and w.id = p_waiver_id
      returning w.* into v_waiver;
    end if;
  end if;

  v_digest := pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_body, 'UTF8')), 'hex');
  select coalesce(pg_catalog.max(v.version_number), 0) + 1 into v_version_number
  from onzio.waiver_versions v
  where v.club_id = p_club_id and v.waiver_id = v_waiver.id;

  insert into onzio.waiver_versions (club_id, waiver_id, version_number, body, content_sha256, published_by)
  values (p_club_id, v_waiver.id, v_version_number, p_body, v_digest, auth.uid())
  returning id into v_version_id;

  update onzio.waivers w set current_version_id = v_version_id
  where w.club_id = p_club_id and w.id = v_waiver.id;

  v_result := pg_catalog.jsonb_build_object(
    'waiver_id', v_waiver.id,
    'version_id', v_version_id,
    'version_number', v_version_number,
    'content_sha256', v_digest
  );
  perform onzio_private.store_signup_receipt(p_club_id, p_operation_id, 'publish_waiver_version', v_result);
  return v_result;
end;
$$;

-- p_signup_id may be null: a standalone link to a parent's email before any signup exists.
create or replace function onzio_private.create_waiver_request(
  p_club_id uuid,
  p_waiver_id uuid,
  p_recipient_email text,
  p_token_hash text,
  p_expires_at timestamptz,
  p_signup_id uuid,
  p_operation_id uuid
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_receipt jsonb;
  v_request onzio.waiver_requests;
  v_result jsonb;
begin
  perform onzio_private.assert_signups_editor(p_club_id);
  v_receipt := onzio_private.check_signup_receipt(p_club_id, p_operation_id, 'create_waiver_request');
  if v_receipt is not null then
    return v_receipt;
  end if;

  if not exists (
    select 1 from onzio.waivers w
    where w.club_id = p_club_id
      and w.id = p_waiver_id
      and w.archived_at is null
      and w.current_version_id is not null
  ) then
    raise exception 'WAIVER_NOT_PUBLISHED' using errcode = '55000';
  end if;
  if p_signup_id is not null and not exists (
    select 1 from onzio.signups s where s.club_id = p_club_id and s.id = p_signup_id
  ) then
    raise exception 'SIGNUP_NOT_FOUND' using errcode = 'P0002';
  end if;

  insert into onzio.waiver_requests (club_id, waiver_id, signup_id, recipient_email, token_hash, expires_at, sent_by)
  values (p_club_id, p_waiver_id, p_signup_id, p_recipient_email, p_token_hash, p_expires_at, auth.uid())
  returning * into v_request;

  v_result := pg_catalog.jsonb_build_object(
    'request_id', v_request.id,
    'waiver_id', v_request.waiver_id,
    'signup_id', v_request.signup_id,
    'expires_at', v_request.expires_at
  );
  perform onzio_private.store_signup_receipt(p_club_id, p_operation_id, 'create_waiver_request', v_result);
  return v_result;
end;
$$;

-- Public signing (server only). Any published version of the waiver may be signed in v1.
create or replace function onzio_private.sign_waiver(
  p_club_id uuid,
  p_waiver_id uuid,
  p_waiver_version_id uuid,
  p_signer_email text,
  p_typed_name text,
  p_signed_for_name text,
  p_signup_id uuid,
  p_request_token_hash text
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_request onzio.waiver_requests;
  v_request_id uuid;
  v_signup_id uuid := p_signup_id;
  v_digest text;
  v_signature onzio.waiver_signatures;
begin
  if p_request_token_hash is not null then
    select r.* into v_request from onzio.waiver_requests r where r.token_hash = p_request_token_hash;
    if not found or v_request.club_id <> p_club_id or v_request.waiver_id <> p_waiver_id then
      raise exception 'WAIVER_REQUEST_NOT_FOUND' using errcode = 'P0002';
    end if;
    if v_request.revoked_at is not null then
      raise exception 'WAIVER_REQUEST_REVOKED' using errcode = '55000';
    end if;
    if v_request.expires_at <= pg_catalog.now() then
      raise exception 'WAIVER_REQUEST_EXPIRED' using errcode = '55000';
    end if;
    if v_signup_id is not null and v_request.signup_id is not null and v_signup_id <> v_request.signup_id then
      raise exception 'WAIVER_REQUEST_MISMATCH' using errcode = '22023';
    end if;
    v_request_id := v_request.id;
    v_signup_id := coalesce(v_signup_id, v_request.signup_id);
  end if;

  if not exists (
    select 1 from onzio.waivers w
    where w.club_id = p_club_id and w.id = p_waiver_id and w.archived_at is null
  ) then
    raise exception 'WAIVER_NOT_PUBLISHED' using errcode = '55000';
  end if;
  select v.content_sha256 into v_digest
  from onzio.waiver_versions v
  where v.club_id = p_club_id and v.id = p_waiver_version_id and v.waiver_id = p_waiver_id;
  if not found then
    raise exception 'WAIVER_VERSION_NOT_FOUND' using errcode = 'P0002';
  end if;
  if v_signup_id is not null and not exists (
    select 1 from onzio.signups s where s.club_id = p_club_id and s.id = v_signup_id
  ) then
    raise exception 'SIGNUP_NOT_FOUND' using errcode = 'P0002';
  end if;

  insert into onzio.waiver_signatures (
    club_id, waiver_id, waiver_version_id, content_sha256, signer_email, typed_name, signed_for_name,
    signup_id, request_id
  ) values (
    p_club_id, p_waiver_id, p_waiver_version_id, v_digest, p_signer_email, p_typed_name,
    nullif(pg_catalog.btrim(p_signed_for_name), ''), v_signup_id, v_request_id
  )
  returning * into v_signature;

  return pg_catalog.jsonb_build_object(
    'signature_id', v_signature.id,
    'waiver_id', v_signature.waiver_id,
    'waiver_version_id', v_signature.waiver_version_id,
    'content_sha256', v_signature.content_sha256,
    'signup_id', v_signature.signup_id,
    'request_id', v_signature.request_id,
    'signed_at', v_signature.signed_at
  );
end;
$$;

-- 6. Group D: public submission and the authorize-first payment lifecycle (server only) -------------

create or replace function onzio_private.submit_signup(
  p_club_id uuid,
  p_form_id uuid,
  p_submission_id uuid,
  p_participant_type text,
  p_answers jsonb,
  p_contact_email text,
  p_price_option_id uuid,
  p_status_token_hash text,
  p_inline_waivers jsonb
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_existing onzio.signups;
  v_form onzio.forms;
  v_price onzio.form_prices;
  v_signup onzio.signups;
  v_payment_id uuid;
  v_item jsonb;
  v_digest text;
begin
  if p_club_id is null or p_form_id is null or p_submission_id is null then
    raise exception 'INVALID_SIGNUP_REQUEST' using errcode = '22023';
  end if;

  perform onzio_private.lock_form(p_club_id, p_form_id);

  -- Idempotent replay: return the stored signup without re-counting capacity.
  select s.* into v_existing
  from onzio.signups s
  where s.club_id = p_club_id and s.submission_id = p_submission_id;
  if found then
    if v_existing.form_id <> p_form_id then
      raise exception 'SUBMISSION_CONFLICT' using errcode = '23505';
    end if;
    select p.id into v_payment_id
    from onzio.signup_payments p
    where p.club_id = p_club_id and p.signup_id = v_existing.id;
    return pg_catalog.jsonb_build_object(
      'signup_id', v_existing.id,
      'payment_id', v_payment_id,
      'amount_cents', v_existing.amount_cents,
      'spot_confirmed_at', v_existing.spot_confirmed_at,
      'already_existed', true
    );
  end if;

  select f.* into v_form from onzio.forms f where f.club_id = p_club_id and f.id = p_form_id;
  if not found or v_form.status <> 'open' or v_form.archived_at is not null then
    raise exception 'FORM_NOT_OPEN' using errcode = 'P0001';
  end if;
  if p_participant_type is null
     or p_participant_type not in ('minor', 'adult')
     or (v_form.participant_mode = 'minor_only' and p_participant_type <> 'minor')
     or (v_form.participant_mode = 'adult_only' and p_participant_type <> 'adult') then
    raise exception 'INVALID_PARTICIPANT_TYPE' using errcode = '22023';
  end if;

  if v_form.collect_payment then
    if p_price_option_id is null then
      raise exception 'INVALID_PRICE_OPTION' using errcode = '22023';
    end if;
    select fp.* into v_price
    from onzio.form_prices fp
    where fp.club_id = p_club_id and fp.form_id = p_form_id and fp.id = p_price_option_id and fp.active;
    if not found then
      raise exception 'INVALID_PRICE_OPTION' using errcode = '22023';
    end if;
  elsif p_price_option_id is not null then
    raise exception 'UNEXPECTED_PRICE_OPTION' using errcode = '22023';
  end if;

  if v_form.capacity is not null
     and onzio_private.form_spots_taken(p_club_id, p_form_id) >= v_form.capacity then
    raise exception 'FORM_FULL' using errcode = 'P0001';
  end if;

  if p_inline_waivers is not null and pg_catalog.jsonb_typeof(p_inline_waivers) <> 'array' then
    raise exception 'INVALID_INLINE_WAIVER' using errcode = '22023';
  end if;

  -- A free signup takes its spot now. A paid one takes none until money is captured or authorized.
  insert into onzio.signups (
    club_id, form_id, submission_id, participant_type, answers, contact_email, price_option_id,
    price_label, amount_cents, status_token_hash, spot_confirmed_at
  ) values (
    p_club_id, p_form_id, p_submission_id, p_participant_type, p_answers, p_contact_email,
    v_price.id, v_price.label, v_price.amount_cents, p_status_token_hash,
    case when v_form.collect_payment then null else pg_catalog.now() end
  )
  returning * into v_signup;

  if v_form.collect_payment then
    insert into onzio.signup_payments (club_id, signup_id, amount_cents, currency, status)
    values (p_club_id, v_signup.id, v_price.amount_cents, v_form.currency, 'unpaid')
    returning id into v_payment_id;
  end if;

  for v_item in select e from pg_catalog.jsonb_array_elements(coalesce(p_inline_waivers, '[]'::jsonb)) e loop
    perform onzio_private.signup_request_object(
      v_item, array['waiver_id', 'waiver_version_id', 'typed_name', 'signed_for_name'], 'INVALID_INLINE_WAIVER'
    );
    if not exists (
      select 1
      from onzio.form_waivers fw
      join onzio.waivers w on w.club_id = fw.club_id and w.id = fw.waiver_id
      where fw.club_id = p_club_id
        and fw.form_id = p_form_id
        and fw.waiver_id = (v_item ->> 'waiver_id')::uuid
        and w.archived_at is null
    ) then
      raise exception 'INLINE_WAIVER_NOT_ATTACHED' using errcode = '22023';
    end if;
    select v.content_sha256 into v_digest
    from onzio.waiver_versions v
    where v.club_id = p_club_id
      and v.id = (v_item ->> 'waiver_version_id')::uuid
      and v.waiver_id = (v_item ->> 'waiver_id')::uuid;
    if not found then
      raise exception 'WAIVER_VERSION_NOT_FOUND' using errcode = 'P0002';
    end if;
    insert into onzio.waiver_signatures (
      club_id, waiver_id, waiver_version_id, content_sha256, signer_email, typed_name, signed_for_name, signup_id
    ) values (
      p_club_id,
      (v_item ->> 'waiver_id')::uuid,
      (v_item ->> 'waiver_version_id')::uuid,
      v_digest,
      p_contact_email,
      v_item ->> 'typed_name',
      nullif(pg_catalog.btrim(v_item ->> 'signed_for_name'), ''),
      v_signup.id
    );
  end loop;

  return pg_catalog.jsonb_build_object(
    'signup_id', v_signup.id,
    'payment_id', v_payment_id,
    'amount_cents', v_signup.amount_cents,
    'spot_confirmed_at', v_signup.spot_confirmed_at,
    'already_existed', false
  );
end;
$$;

-- Records a checkout the server just opened. An open attempt holds no spot.
create or replace function onzio_private.create_payment_attempt(
  p_club_id uuid,
  p_signup_id uuid,
  p_provider text,
  p_environment text,
  p_provider_checkout_id text,
  p_capture_mode text,
  p_expires_at timestamptz,
  p_method_id uuid
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_form_id uuid;
  v_signup onzio.signups;
  v_payment onzio.signup_payments;
  v_form onzio.forms;
  v_attempt onzio.signup_payment_attempts;
begin
  select s.form_id into v_form_id from onzio.signups s where s.club_id = p_club_id and s.id = p_signup_id;
  if not found then
    raise exception 'SIGNUP_NOT_FOUND' using errcode = 'P0002';
  end if;
  perform onzio_private.lock_form(p_club_id, v_form_id);

  select s.* into v_signup from onzio.signups s where s.club_id = p_club_id and s.id = p_signup_id for update;
  select p.* into v_payment
  from onzio.signup_payments p
  where p.club_id = p_club_id and p.signup_id = p_signup_id
  for update;
  if not found then
    raise exception 'PAYMENT_NOT_FOUND' using errcode = 'P0002';
  end if;

  -- Replaying the same checkout returns the stored attempt.
  select a.* into v_attempt
  from onzio.signup_payment_attempts a
  where a.provider = p_provider and a.provider_checkout_id = p_provider_checkout_id;
  if found then
    if v_attempt.club_id <> p_club_id or v_attempt.payment_id <> v_payment.id then
      raise exception 'ATTEMPT_CONFLICT' using errcode = '23505';
    end if;
    return pg_catalog.jsonb_build_object(
      'attempt_id', v_attempt.id, 'payment_id', v_payment.id, 'outcome', v_attempt.outcome, 'already_existed', true
    );
  end if;

  if v_signup.cancelled_at is not null then
    raise exception 'SIGNUP_CANCELLED' using errcode = '55000';
  end if;
  if v_payment.status <> 'unpaid' then
    raise exception 'PAYMENT_NOT_UNPAID' using errcode = '55000';
  end if;

  select f.* into v_form from onzio.forms f where f.club_id = p_club_id and f.id = v_form_id;
  if v_form.capacity is not null then
    if p_capture_mode is distinct from 'manual' then
      raise exception 'CAPPED_FORM_REQUIRES_MANUAL_CAPTURE' using errcode = '22023';
    end if;
    if onzio_private.form_spots_taken(p_club_id, v_form_id) >= v_form.capacity then
      raise exception 'FORM_FULL' using errcode = 'P0001';
    end if;
  end if;

  if p_method_id is not null then
    if not exists (
      select 1
      from onzio.club_payment_methods m
      join onzio.form_payment_methods fm on fm.club_id = m.club_id and fm.method_id = m.id
      where m.club_id = p_club_id
        and m.id = p_method_id
        and fm.form_id = v_form_id
        and m.kind = 'provider'
        and m.provider = p_provider
        and m.enabled
    ) then
      raise exception 'INVALID_PAYMENT_METHOD' using errcode = '22023';
    end if;
    update onzio.signup_payments p set method_id = p_method_id
    where p.club_id = p_club_id and p.id = v_payment.id;
  end if;

  insert into onzio.signup_payment_attempts (
    club_id, payment_id, provider, environment, provider_checkout_id, capture_mode, expires_at, outcome
  ) values (
    p_club_id, v_payment.id, p_provider, p_environment, p_provider_checkout_id,
    coalesce(p_capture_mode, 'automatic'), p_expires_at, 'open'
  )
  returning * into v_attempt;

  return pg_catalog.jsonb_build_object(
    'attempt_id', v_attempt.id, 'payment_id', v_payment.id, 'outcome', v_attempt.outcome, 'already_existed', false
  );
end;
$$;

-- Manual-capture checkout completed: the money is authorized, not captured. The attempt now holds the
-- spot; the payment stays unpaid and the signup unconfirmed until capture is confirmed.
create or replace function onzio_private.record_payment_attempt_authorized(
  p_club_id uuid,
  p_provider text,
  p_provider_checkout_id text,
  p_provider_payment_intent_id text,
  p_capture_before timestamptz,
  p_provider_event_id text
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_attempt onzio.signup_payment_attempts;
  v_payment onzio.signup_payments;
  v_signup onzio.signups;
  v_form onzio.forms;
  v_reason text;
  v_outcome text;
begin
  select a.* into v_attempt
  from onzio.signup_payment_attempts a
  where a.provider = p_provider and a.provider_checkout_id = p_provider_checkout_id;
  if not found or v_attempt.club_id <> p_club_id then
    raise exception 'ATTEMPT_NOT_FOUND' using errcode = 'P0002';
  end if;
  select p.* into v_payment from onzio.signup_payments p where p.club_id = p_club_id and p.id = v_attempt.payment_id;
  select s.* into v_signup from onzio.signups s where s.club_id = p_club_id and s.id = v_payment.signup_id;
  perform onzio_private.lock_form(p_club_id, v_signup.form_id);

  select a.* into v_attempt from onzio.signup_payment_attempts a
  where a.club_id = p_club_id and a.id = v_attempt.id for update;
  select p.* into v_payment from onzio.signup_payments p
  where p.club_id = p_club_id and p.id = v_attempt.payment_id for update;
  select s.* into v_signup from onzio.signups s
  where s.club_id = p_club_id and s.id = v_payment.signup_id for update;
  select f.* into v_form from onzio.forms f where f.club_id = p_club_id and f.id = v_signup.form_id;

  if v_attempt.outcome in ('authorized', 'capturing') then
    return pg_catalog.jsonb_build_object(
      'action', 'capture_intent', 'attempt_id', v_attempt.id, 'payment_id', v_payment.id,
      'signup_id', v_signup.id, 'capture_before', v_attempt.capture_before, 'already_applied', true
    );
  end if;
  if v_attempt.outcome = 'captured' then
    return pg_catalog.jsonb_build_object(
      'action', 'none', 'reason', 'ALREADY_CAPTURED', 'attempt_id', v_attempt.id,
      'payment_id', v_payment.id, 'signup_id', v_signup.id, 'already_applied', true
    );
  end if;
  if v_attempt.outcome <> 'open' then
    -- Released earlier (expired, cancelled or a duplicate): the authorization must be voided.
    update onzio.signup_payment_attempts a
    set provider_payment_intent_id = coalesce(a.provider_payment_intent_id, p_provider_payment_intent_id)
    where a.club_id = p_club_id and a.id = v_attempt.id;
    return pg_catalog.jsonb_build_object(
      'action', 'cancel_intent', 'reason', 'ATTEMPT_RELEASED', 'attempt_id', v_attempt.id
    );
  end if;

  if v_payment.status <> 'unpaid' then
    v_reason := 'ALREADY_PAID';
    v_outcome := 'duplicate_cancelled';
  elsif v_signup.cancelled_at is not null then
    v_reason := 'SIGNUP_CANCELLED';
    v_outcome := 'cancelled';
  elsif v_form.capacity is not null
        and onzio_private.form_spots_taken(p_club_id, v_form.id) >= v_form.capacity then
    v_reason := 'FORM_FULL';
    v_outcome := 'cancelled';
  end if;

  if v_reason is not null then
    update onzio.signup_payment_attempts a
    set outcome = v_outcome,
        provider_payment_intent_id = coalesce(a.provider_payment_intent_id, p_provider_payment_intent_id)
    where a.club_id = p_club_id and a.id = v_attempt.id;
    return pg_catalog.jsonb_build_object('action', 'cancel_intent', 'reason', v_reason, 'attempt_id', v_attempt.id);
  end if;

  update onzio.signup_payment_attempts a
  set outcome = 'authorized',
      provider_payment_intent_id = p_provider_payment_intent_id,
      capture_before = p_capture_before
  where a.club_id = p_club_id and a.id = v_attempt.id;

  return pg_catalog.jsonb_build_object(
    'action', 'capture_intent', 'attempt_id', v_attempt.id, 'payment_id', v_payment.id,
    'signup_id', v_signup.id, 'capture_before', p_capture_before, 'already_applied', false
  );
end;
$$;

create or replace function onzio_private.mark_payment_attempt_capturing(p_club_id uuid, p_attempt_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_attempt onzio.signup_payment_attempts;
  v_form_id uuid;
begin
  select s.form_id into v_form_id
  from onzio.signup_payment_attempts a
  join onzio.signup_payments p on p.club_id = a.club_id and p.id = a.payment_id
  join onzio.signups s on s.club_id = p.club_id and s.id = p.signup_id
  where a.club_id = p_club_id and a.id = p_attempt_id;
  if not found then
    raise exception 'ATTEMPT_NOT_FOUND' using errcode = 'P0002';
  end if;
  perform onzio_private.lock_form(p_club_id, v_form_id);

  select a.* into v_attempt from onzio.signup_payment_attempts a
  where a.club_id = p_club_id and a.id = p_attempt_id for update;
  if v_attempt.outcome = 'capturing' then
    return pg_catalog.jsonb_build_object('attempt_id', v_attempt.id, 'outcome', 'capturing', 'already_applied', true);
  end if;
  if v_attempt.outcome <> 'authorized' then
    raise exception 'INVALID_ATTEMPT_STATE'
      using errcode = '55000', detail = pg_catalog.format('attempt is %s', v_attempt.outcome);
  end if;
  update onzio.signup_payment_attempts a set outcome = 'capturing'
  where a.club_id = p_club_id and a.id = p_attempt_id;
  return pg_catalog.jsonb_build_object('attempt_id', v_attempt.id, 'outcome', 'capturing', 'already_applied', false);
end;
$$;

-- Money captured (manual-capture payment_intent.succeeded, or automatic-capture checkout completed).
create or replace function onzio_private.confirm_payment_attempt_captured(
  p_club_id uuid,
  p_provider text,
  p_provider_payment_intent_id text,
  p_provider_checkout_id text,
  p_provider_event_id text
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_attempt onzio.signup_payment_attempts;
  v_payment onzio.signup_payments;
  v_signup onzio.signups;
  v_form onzio.forms;
  v_reason text;
begin
  if p_provider_payment_intent_id is not null then
    select a.* into v_attempt
    from onzio.signup_payment_attempts a
    where a.provider = p_provider and a.provider_payment_intent_id = p_provider_payment_intent_id;
  end if;
  if v_attempt.id is null and p_provider_checkout_id is not null then
    select a.* into v_attempt
    from onzio.signup_payment_attempts a
    where a.provider = p_provider and a.provider_checkout_id = p_provider_checkout_id;
  end if;
  if v_attempt.id is null or v_attempt.club_id <> p_club_id then
    raise exception 'ATTEMPT_NOT_FOUND' using errcode = 'P0002';
  end if;
  select p.* into v_payment from onzio.signup_payments p where p.club_id = p_club_id and p.id = v_attempt.payment_id;
  select s.* into v_signup from onzio.signups s where s.club_id = p_club_id and s.id = v_payment.signup_id;
  perform onzio_private.lock_form(p_club_id, v_signup.form_id);

  select a.* into v_attempt from onzio.signup_payment_attempts a
  where a.club_id = p_club_id and a.id = v_attempt.id for update;
  select p.* into v_payment from onzio.signup_payments p
  where p.club_id = p_club_id and p.id = v_attempt.payment_id for update;
  select s.* into v_signup from onzio.signups s
  where s.club_id = p_club_id and s.id = v_payment.signup_id for update;
  select f.* into v_form from onzio.forms f where f.club_id = p_club_id and f.id = v_signup.form_id;

  if v_attempt.outcome = 'captured' and v_payment.paid_attempt_id = v_attempt.id then
    return pg_catalog.jsonb_build_object(
      'action', 'confirmed', 'attempt_id', v_attempt.id, 'payment_id', v_payment.id,
      'signup_id', v_signup.id, 'spot_confirmed_at', v_signup.spot_confirmed_at, 'already_applied', true
    );
  end if;

  if v_payment.status <> 'unpaid' then
    update onzio.signup_payment_attempts a
    set outcome = 'duplicate_paid',
        provider_payment_intent_id = coalesce(a.provider_payment_intent_id, p_provider_payment_intent_id)
    where a.club_id = p_club_id and a.id = v_attempt.id;
    return pg_catalog.jsonb_build_object(
      'action', 'refund_duplicate', 'attempt_id', v_attempt.id, 'payment_id', v_payment.id
    );
  end if;

  -- Money arrived for an attempt that holds no spot (released, or never authorized): keep it only if
  -- the signup is live and the form has room.
  if v_attempt.outcome not in ('authorized', 'capturing') then
    if v_attempt.outcome <> 'open' and v_signup.cancelled_at is not null then
      v_reason := 'SIGNUP_CANCELLED';
    elsif v_form.capacity is not null
          and v_signup.spot_confirmed_at is null
          and onzio_private.form_spots_taken(p_club_id, v_form.id) >= v_form.capacity then
      v_reason := 'FORM_FULL';
    end if;
    if v_reason is not null then
      update onzio.signup_payment_attempts a
      set provider_payment_intent_id = coalesce(a.provider_payment_intent_id, p_provider_payment_intent_id)
      where a.club_id = p_club_id and a.id = v_attempt.id;
      return pg_catalog.jsonb_build_object(
        'action', 'refund_released', 'reason', v_reason, 'attempt_id', v_attempt.id, 'payment_id', v_payment.id
      );
    end if;
  end if;

  update onzio.signup_payment_attempts a
  set outcome = 'captured',
      provider_payment_intent_id = coalesce(a.provider_payment_intent_id, p_provider_payment_intent_id)
  where a.club_id = p_club_id and a.id = v_attempt.id
  returning a.* into v_attempt;

  update onzio.signup_payments p
  set status = 'paid',
      paid_attempt_id = v_attempt.id,
      method_kind = 'provider',
      provider = p_provider,
      provider_payment_id = coalesce(v_attempt.provider_payment_intent_id, v_attempt.provider_checkout_id),
      confirmed_by = null,
      confirmed_at = pg_catalog.now(),
      confirmed_via = 'provider_event'
  where p.club_id = p_club_id and p.id = v_payment.id;

  update onzio.signups s
  set spot_confirmed_at = coalesce(s.spot_confirmed_at, pg_catalog.now())
  where s.club_id = p_club_id and s.id = v_signup.id and s.cancelled_at is null
  returning s.* into v_signup;
  if v_signup.id is null then
    select s.* into v_signup from onzio.signups s where s.club_id = p_club_id and s.id = v_payment.signup_id;
  end if;

  insert into onzio.signup_payment_events (
    club_id, payment_id, from_status, to_status, amount_cents, actor_type, provider_event_id
  ) values (
    p_club_id, v_payment.id, 'unpaid', 'paid', v_payment.amount_cents, 'provider', p_provider_event_id
  );

  return pg_catalog.jsonb_build_object(
    'action', 'confirmed', 'attempt_id', v_attempt.id, 'payment_id', v_payment.id,
    'signup_id', v_signup.id, 'spot_confirmed_at', v_signup.spot_confirmed_at, 'already_applied', false
  );
end;
$$;

-- Checkout expired, intent cancelled, or capture failed before the spot was confirmed. Releases the
-- hold; never touches a captured attempt or a paid payment.
create or replace function onzio_private.release_payment_attempt(
  p_club_id uuid,
  p_provider text,
  p_outcome text,
  p_provider_checkout_id text,
  p_provider_payment_intent_id text,
  p_provider_event_id text,
  p_reason text
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_attempt onzio.signup_payment_attempts;
  v_form_id uuid;
  v_previous text;
begin
  if p_outcome is null or p_outcome not in ('cancelled', 'expired', 'duplicate_cancelled') then
    raise exception 'INVALID_OUTCOME' using errcode = '22023';
  end if;
  if p_provider_payment_intent_id is not null then
    select a.* into v_attempt
    from onzio.signup_payment_attempts a
    where a.provider = p_provider and a.provider_payment_intent_id = p_provider_payment_intent_id;
  end if;
  if v_attempt.id is null and p_provider_checkout_id is not null then
    select a.* into v_attempt
    from onzio.signup_payment_attempts a
    where a.provider = p_provider and a.provider_checkout_id = p_provider_checkout_id;
  end if;
  if v_attempt.id is null or v_attempt.club_id <> p_club_id then
    raise exception 'ATTEMPT_NOT_FOUND' using errcode = 'P0002';
  end if;
  select s.form_id into v_form_id
  from onzio.signup_payments p
  join onzio.signups s on s.club_id = p.club_id and s.id = p.signup_id
  where p.club_id = p_club_id and p.id = v_attempt.payment_id;
  perform onzio_private.lock_form(p_club_id, v_form_id);

  select a.* into v_attempt from onzio.signup_payment_attempts a
  where a.club_id = p_club_id and a.id = v_attempt.id for update;
  v_previous := v_attempt.outcome;
  if v_previous not in ('open', 'authorized', 'capturing') then
    return pg_catalog.jsonb_build_object(
      'action', 'none', 'attempt_id', v_attempt.id, 'outcome', v_previous, 'reason', p_reason
    );
  end if;

  update onzio.signup_payment_attempts a
  set outcome = p_outcome,
      provider_payment_intent_id = coalesce(a.provider_payment_intent_id, p_provider_payment_intent_id)
  where a.club_id = p_club_id and a.id = v_attempt.id;

  return pg_catalog.jsonb_build_object(
    'action', 'released', 'attempt_id', v_attempt.id, 'previous_outcome', v_previous,
    'outcome', p_outcome, 'reason', p_reason
  );
end;
$$;

-- Webhook inbox: claim an event once per (provider, event id).
create or replace function onzio_private.record_payment_provider_event(
  p_provider text,
  p_event_id text,
  p_club_id uuid,
  p_environment text,
  p_event_type text,
  p_occurred_at timestamptz,
  p_payload_digest text
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_inserted text;
  v_digest text;
  v_outcome text;
begin
  insert into onzio_private.payment_provider_events (
    provider, event_id, club_id, environment, event_type, occurred_at, payload_digest
  ) values (
    p_provider, p_event_id, p_club_id, p_environment, p_event_type, p_occurred_at, p_payload_digest
  )
  on conflict (provider, event_id) do nothing
  returning outcome into v_inserted;
  if v_inserted is not null then
    return pg_catalog.jsonb_build_object('already_received', false, 'outcome', v_inserted);
  end if;

  select e.payload_digest, e.outcome into v_digest, v_outcome
  from onzio_private.payment_provider_events e
  where e.provider = p_provider and e.event_id = p_event_id;
  if v_digest is distinct from p_payload_digest then
    raise exception 'PAYLOAD_DIGEST_MISMATCH' using errcode = '23505';
  end if;
  return pg_catalog.jsonb_build_object('already_received', true, 'outcome', v_outcome);
end;
$$;

create or replace function onzio_private.finish_payment_provider_event(
  p_provider text,
  p_event_id text,
  p_outcome text,
  p_rejection_code text
) returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_outcome is null or p_outcome not in ('applied', 'ignored', 'rejected') then
    raise exception 'INVALID_OUTCOME' using errcode = '22023';
  end if;
  update onzio_private.payment_provider_events e
  set outcome = p_outcome,
      rejection_code = p_rejection_code,
      applied_at = case when p_outcome = 'applied' then pg_catalog.now() else e.applied_at end
  where e.provider = p_provider and e.event_id = p_event_id;
  if not found then
    raise exception 'EVENT_NOT_FOUND' using errcode = 'P0002';
  end if;
end;
$$;

-- Provider-initiated refunds (charge.refunded carries the cumulative refunded amount).
create or replace function onzio_private.apply_provider_refund_event(
  p_club_id uuid,
  p_provider text,
  p_provider_payment_id text,
  p_amount_refunded_cents integer,
  p_provider_event_id text,
  p_release_spot boolean
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_payment onzio.signup_payments;
  v_signup onzio.signups;
  v_from text;
begin
  select p.* into v_payment
  from onzio.signup_payments p
  where p.provider = p_provider and p.provider_payment_id = p_provider_payment_id;
  if not found or v_payment.club_id <> p_club_id then
    raise exception 'PAYMENT_NOT_FOUND' using errcode = 'P0002';
  end if;
  select s.* into v_signup from onzio.signups s where s.club_id = p_club_id and s.id = v_payment.signup_id;
  perform onzio_private.lock_form(p_club_id, v_signup.form_id);
  select p.* into v_payment from onzio.signup_payments p
  where p.club_id = p_club_id and p.id = v_payment.id for update;

  if p_amount_refunded_cents is null or p_amount_refunded_cents < 1
     or p_amount_refunded_cents > v_payment.amount_cents then
    raise exception 'INVALID_REFUND_AMOUNT' using errcode = '22023';
  end if;
  if v_payment.status not in ('paid', 'refunded') then
    raise exception 'PAYMENT_NOT_PAID' using errcode = '55000';
  end if;
  if v_payment.status = 'refunded' and v_payment.amount_refunded_cents >= p_amount_refunded_cents then
    return pg_catalog.jsonb_build_object(
      'payment_id', v_payment.id, 'status', v_payment.status,
      'amount_refunded_cents', v_payment.amount_refunded_cents, 'already_applied', true
    );
  end if;

  v_from := v_payment.status;
  update onzio.signup_payments p
  set status = 'refunded', amount_refunded_cents = p_amount_refunded_cents
  where p.club_id = p_club_id and p.id = v_payment.id;

  if coalesce(p_release_spot, false) then
    update onzio.signups s set cancelled_at = pg_catalog.now()
    where s.club_id = p_club_id and s.id = v_payment.signup_id and s.cancelled_at is null;
  end if;

  insert into onzio.signup_payment_events (
    club_id, payment_id, from_status, to_status, amount_cents, actor_type, provider_event_id
  ) values (
    p_club_id, v_payment.id, v_from, 'refunded', p_amount_refunded_cents, 'provider', p_provider_event_id
  );

  return pg_catalog.jsonb_build_object(
    'payment_id', v_payment.id, 'status', 'refunded',
    'amount_refunded_cents', p_amount_refunded_cents, 'already_applied', false
  );
end;
$$;

-- 7. Group E: money buttons and cancellation (owners and admins, fresh session) ---------------------

create or replace function onzio_private.mark_signup_payment_paid(
  p_club_id uuid,
  p_signup_id uuid,
  p_method_id uuid,
  p_reason text,
  p_operation_id uuid
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_receipt jsonb;
  v_signup onzio.signups;
  v_payment onzio.signup_payments;
  v_form onzio.forms;
  v_result jsonb;
begin
  perform onzio_private.assert_signups_admin(p_club_id);
  v_receipt := onzio_private.check_signup_receipt(p_club_id, p_operation_id, 'mark_signup_payment_paid');
  if v_receipt is not null then
    return v_receipt;
  end if;

  select s.* into v_signup from onzio.signups s where s.club_id = p_club_id and s.id = p_signup_id;
  if not found then
    raise exception 'SIGNUP_NOT_FOUND' using errcode = 'P0002';
  end if;
  perform onzio_private.lock_form(p_club_id, v_signup.form_id);
  select s.* into v_signup from onzio.signups s where s.club_id = p_club_id and s.id = p_signup_id for update;
  select p.* into v_payment from onzio.signup_payments p
  where p.club_id = p_club_id and p.signup_id = p_signup_id for update;
  if not found then
    raise exception 'PAYMENT_NOT_FOUND' using errcode = 'P0002';
  end if;
  if v_signup.cancelled_at is not null then
    raise exception 'SIGNUP_CANCELLED' using errcode = '55000';
  end if;
  if v_payment.status <> 'unpaid' then
    raise exception 'PAYMENT_NOT_UNPAID' using errcode = '55000';
  end if;
  -- Money is already authorized at the provider: settle that instead of double charging.
  if onzio_private.signup_has_active_hold(p_club_id, p_signup_id) then
    raise exception 'PAYMENT_HOLD_ACTIVE' using errcode = '55000';
  end if;
  if p_method_id is not null and not exists (
    select 1 from onzio.club_payment_methods m where m.club_id = p_club_id and m.id = p_method_id
  ) then
    raise exception 'INVALID_PAYMENT_METHOD' using errcode = '22023';
  end if;
  select f.* into v_form from onzio.forms f where f.club_id = p_club_id and f.id = v_signup.form_id;
  if v_form.capacity is not null and v_signup.spot_confirmed_at is null
     and onzio_private.form_spots_taken(p_club_id, v_form.id) >= v_form.capacity then
    raise exception 'FORM_FULL' using errcode = 'P0001';
  end if;

  update onzio.signup_payments p
  set status = 'paid',
      method_id = p_method_id,
      method_kind = 'manual',
      provider = 'manual',
      confirmed_by = auth.uid(),
      confirmed_at = pg_catalog.now(),
      confirmed_via = 'staff'
  where p.club_id = p_club_id and p.id = v_payment.id
  returning p.* into v_payment;
  update onzio.signups s
  set spot_confirmed_at = coalesce(s.spot_confirmed_at, pg_catalog.now())
  where s.club_id = p_club_id and s.id = p_signup_id
  returning s.* into v_signup;
  insert into onzio.signup_payment_events (
    club_id, payment_id, from_status, to_status, amount_cents, actor_type, actor_user_id, reason
  ) values (
    p_club_id, v_payment.id, 'unpaid', 'paid', v_payment.amount_cents, 'user', auth.uid(), p_reason
  );

  v_result := pg_catalog.jsonb_build_object(
    'signup_id', v_signup.id, 'payment_id', v_payment.id, 'status', v_payment.status,
    'spot_confirmed_at', v_signup.spot_confirmed_at
  );
  perform onzio_private.store_signup_receipt(p_club_id, p_operation_id, 'mark_signup_payment_paid', v_result);
  return v_result;
end;
$$;

create or replace function onzio_private.undo_mark_signup_payment_paid(
  p_club_id uuid,
  p_signup_id uuid,
  p_reason text,
  p_operation_id uuid
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_receipt jsonb;
  v_signup onzio.signups;
  v_payment onzio.signup_payments;
  v_result jsonb;
begin
  perform onzio_private.assert_signups_admin(p_club_id);
  v_receipt := onzio_private.check_signup_receipt(p_club_id, p_operation_id, 'undo_mark_signup_payment_paid');
  if v_receipt is not null then
    return v_receipt;
  end if;

  select s.* into v_signup from onzio.signups s where s.club_id = p_club_id and s.id = p_signup_id;
  if not found then
    raise exception 'SIGNUP_NOT_FOUND' using errcode = 'P0002';
  end if;
  perform onzio_private.lock_form(p_club_id, v_signup.form_id);
  select p.* into v_payment from onzio.signup_payments p
  where p.club_id = p_club_id and p.signup_id = p_signup_id for update;
  if not found then
    raise exception 'PAYMENT_NOT_FOUND' using errcode = 'P0002';
  end if;
  if v_payment.status <> 'paid' then
    raise exception 'PAYMENT_NOT_PAID' using errcode = '55000';
  end if;
  if v_payment.confirmed_via is distinct from 'staff' or v_payment.paid_attempt_id is not null then
    raise exception 'CANNOT_UNDO_PROVIDER_PAYMENT' using errcode = '55000';
  end if;

  update onzio.signup_payments p
  set status = 'unpaid',
      method_id = null,
      method_kind = null,
      provider = null,
      confirmed_by = null,
      confirmed_at = null,
      confirmed_via = null
  where p.club_id = p_club_id and p.id = v_payment.id
  returning p.* into v_payment;
  update onzio.signups s set spot_confirmed_at = null
  where s.club_id = p_club_id and s.id = p_signup_id
  returning s.* into v_signup;
  insert into onzio.signup_payment_events (
    club_id, payment_id, from_status, to_status, amount_cents, actor_type, actor_user_id, reason
  ) values (
    p_club_id, v_payment.id, 'paid', 'unpaid', v_payment.amount_cents, 'user', auth.uid(), p_reason
  );

  v_result := pg_catalog.jsonb_build_object(
    'signup_id', v_signup.id, 'payment_id', v_payment.id, 'status', v_payment.status,
    'spot_confirmed_at', v_signup.spot_confirmed_at
  );
  perform onzio_private.store_signup_receipt(p_club_id, p_operation_id, 'undo_mark_signup_payment_paid', v_result);
  return v_result;
end;
$$;

create or replace function onzio_private.waive_signup_payment(
  p_club_id uuid,
  p_signup_id uuid,
  p_reason text,
  p_operation_id uuid
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_receipt jsonb;
  v_signup onzio.signups;
  v_payment onzio.signup_payments;
  v_form onzio.forms;
  v_result jsonb;
begin
  perform onzio_private.assert_signups_admin(p_club_id);
  v_receipt := onzio_private.check_signup_receipt(p_club_id, p_operation_id, 'waive_signup_payment');
  if v_receipt is not null then
    return v_receipt;
  end if;

  select s.* into v_signup from onzio.signups s where s.club_id = p_club_id and s.id = p_signup_id;
  if not found then
    raise exception 'SIGNUP_NOT_FOUND' using errcode = 'P0002';
  end if;
  perform onzio_private.lock_form(p_club_id, v_signup.form_id);
  select s.* into v_signup from onzio.signups s where s.club_id = p_club_id and s.id = p_signup_id for update;
  select p.* into v_payment from onzio.signup_payments p
  where p.club_id = p_club_id and p.signup_id = p_signup_id for update;
  if not found then
    raise exception 'PAYMENT_NOT_FOUND' using errcode = 'P0002';
  end if;
  if v_signup.cancelled_at is not null then
    raise exception 'SIGNUP_CANCELLED' using errcode = '55000';
  end if;
  if v_payment.status <> 'unpaid' then
    raise exception 'PAYMENT_NOT_UNPAID' using errcode = '55000';
  end if;
  if onzio_private.signup_has_active_hold(p_club_id, p_signup_id) then
    raise exception 'PAYMENT_HOLD_ACTIVE' using errcode = '55000';
  end if;
  select f.* into v_form from onzio.forms f where f.club_id = p_club_id and f.id = v_signup.form_id;
  if v_form.capacity is not null and v_signup.spot_confirmed_at is null
     and onzio_private.form_spots_taken(p_club_id, v_form.id) >= v_form.capacity then
    raise exception 'FORM_FULL' using errcode = 'P0001';
  end if;

  update onzio.signup_payments p
  set status = 'waived',
      confirmed_by = auth.uid(),
      confirmed_at = pg_catalog.now(),
      confirmed_via = 'staff'
  where p.club_id = p_club_id and p.id = v_payment.id
  returning p.* into v_payment;
  update onzio.signups s
  set spot_confirmed_at = coalesce(s.spot_confirmed_at, pg_catalog.now())
  where s.club_id = p_club_id and s.id = p_signup_id
  returning s.* into v_signup;
  insert into onzio.signup_payment_events (
    club_id, payment_id, from_status, to_status, amount_cents, actor_type, actor_user_id, reason
  ) values (
    p_club_id, v_payment.id, 'unpaid', 'waived', v_payment.amount_cents, 'user', auth.uid(), p_reason
  );

  v_result := pg_catalog.jsonb_build_object(
    'signup_id', v_signup.id, 'payment_id', v_payment.id, 'status', v_payment.status,
    'spot_confirmed_at', v_signup.spot_confirmed_at
  );
  perform onzio_private.store_signup_receipt(p_club_id, p_operation_id, 'waive_signup_payment', v_result);
  return v_result;
end;
$$;

create or replace function onzio_private.mark_signup_payment_refunded(
  p_club_id uuid,
  p_signup_id uuid,
  p_amount_refunded_cents integer,
  p_release_spot boolean,
  p_provider_event_id text,
  p_reason text,
  p_operation_id uuid
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_receipt jsonb;
  v_signup onzio.signups;
  v_payment onzio.signup_payments;
  v_from text;
  v_result jsonb;
begin
  perform onzio_private.assert_signups_admin(p_club_id);
  v_receipt := onzio_private.check_signup_receipt(p_club_id, p_operation_id, 'mark_signup_payment_refunded');
  if v_receipt is not null then
    return v_receipt;
  end if;

  select s.* into v_signup from onzio.signups s where s.club_id = p_club_id and s.id = p_signup_id;
  if not found then
    raise exception 'SIGNUP_NOT_FOUND' using errcode = 'P0002';
  end if;
  perform onzio_private.lock_form(p_club_id, v_signup.form_id);
  select s.* into v_signup from onzio.signups s where s.club_id = p_club_id and s.id = p_signup_id for update;
  select p.* into v_payment from onzio.signup_payments p
  where p.club_id = p_club_id and p.signup_id = p_signup_id for update;
  if not found then
    raise exception 'PAYMENT_NOT_FOUND' using errcode = 'P0002';
  end if;
  if v_payment.status not in ('paid', 'refunded') then
    raise exception 'PAYMENT_NOT_PAID' using errcode = '55000';
  end if;
  if p_amount_refunded_cents is null
     or p_amount_refunded_cents < 1
     or p_amount_refunded_cents > v_payment.amount_cents
     or p_amount_refunded_cents < v_payment.amount_refunded_cents then
    raise exception 'INVALID_REFUND_AMOUNT' using errcode = '22023';
  end if;

  v_from := v_payment.status;
  -- confirmed_at stays set: a refunded payment is still a confirmed one.
  update onzio.signup_payments p
  set status = 'refunded', amount_refunded_cents = p_amount_refunded_cents
  where p.club_id = p_club_id and p.id = v_payment.id
  returning p.* into v_payment;

  if coalesce(p_release_spot, true) and v_signup.cancelled_at is null then
    update onzio.signups s
    set cancelled_at = pg_catalog.now(), cancelled_by = auth.uid()
    where s.club_id = p_club_id and s.id = p_signup_id
    returning s.* into v_signup;
  end if;

  insert into onzio.signup_payment_events (
    club_id, payment_id, from_status, to_status, amount_cents, actor_type, actor_user_id, provider_event_id, reason
  ) values (
    p_club_id, v_payment.id, v_from, 'refunded', p_amount_refunded_cents, 'user', auth.uid(),
    p_provider_event_id, p_reason
  );

  v_result := pg_catalog.jsonb_build_object(
    'signup_id', v_signup.id, 'payment_id', v_payment.id, 'status', v_payment.status,
    'amount_refunded_cents', v_payment.amount_refunded_cents, 'cancelled_at', v_signup.cancelled_at
  );
  perform onzio_private.store_signup_receipt(p_club_id, p_operation_id, 'mark_signup_payment_refunded', v_result);
  return v_result;
end;
$$;

create or replace function onzio_private.cancel_signup(p_club_id uuid, p_signup_id uuid, p_operation_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_receipt jsonb;
  v_signup onzio.signups;
  v_result jsonb;
begin
  perform onzio_private.assert_signups_admin(p_club_id);
  v_receipt := onzio_private.check_signup_receipt(p_club_id, p_operation_id, 'cancel_signup');
  if v_receipt is not null then
    return v_receipt;
  end if;

  select s.* into v_signup from onzio.signups s where s.club_id = p_club_id and s.id = p_signup_id;
  if not found then
    raise exception 'SIGNUP_NOT_FOUND' using errcode = 'P0002';
  end if;
  perform onzio_private.lock_form(p_club_id, v_signup.form_id);
  update onzio.signups s
  set cancelled_at = coalesce(s.cancelled_at, pg_catalog.now()),
      cancelled_by = case when s.cancelled_at is null then auth.uid() else s.cancelled_by end
  where s.club_id = p_club_id and s.id = p_signup_id
  returning s.* into v_signup;

  -- has_active_hold tells the server to void an authorization still held at the provider.
  v_result := pg_catalog.jsonb_build_object(
    'signup_id', v_signup.id,
    'cancelled_at', v_signup.cancelled_at,
    'cancelled_by', v_signup.cancelled_by,
    'has_active_hold', onzio_private.signup_has_active_hold(p_club_id, p_signup_id)
  );
  perform onzio_private.store_signup_receipt(p_club_id, p_operation_id, 'cancel_signup', v_result);
  return v_result;
end;
$$;

-- 8. Grants on the security-definer cores: one role each ---------------------------------------------

do $$
declare
  v_fn text;
begin
  foreach v_fn in array array[
    'onzio_private.save_form(uuid, jsonb, uuid)',
    'onzio_private.publish_form(uuid, uuid, bigint, uuid)',
    'onzio_private.close_form(uuid, uuid, bigint, uuid)',
    'onzio_private.archive_form(uuid, uuid, bigint, uuid)',
    'onzio_private.restore_form_snapshot(uuid, uuid, bigint, bigint, uuid)',
    'onzio_private.save_club_payment_method(uuid, jsonb, uuid)',
    'onzio_private.publish_waiver_version(uuid, uuid, text, text, uuid)',
    'onzio_private.create_waiver_request(uuid, uuid, text, text, timestamptz, uuid, uuid)',
    'onzio_private.mark_signup_payment_paid(uuid, uuid, uuid, text, uuid)',
    'onzio_private.undo_mark_signup_payment_paid(uuid, uuid, text, uuid)',
    'onzio_private.waive_signup_payment(uuid, uuid, text, uuid)',
    'onzio_private.mark_signup_payment_refunded(uuid, uuid, integer, boolean, text, text, uuid)',
    'onzio_private.cancel_signup(uuid, uuid, uuid)'
  ] loop
    execute pg_catalog.format('revoke all on function %s from public, anon, authenticated, service_role', v_fn);
    execute pg_catalog.format('grant execute on function %s to authenticated', v_fn);
  end loop;

  foreach v_fn in array array[
    'onzio_private.sign_waiver(uuid, uuid, uuid, text, text, text, uuid, text)',
    'onzio_private.submit_signup(uuid, uuid, uuid, text, jsonb, text, uuid, text, jsonb)',
    'onzio_private.create_payment_attempt(uuid, uuid, text, text, text, text, timestamptz, uuid)',
    'onzio_private.record_payment_attempt_authorized(uuid, text, text, text, timestamptz, text)',
    'onzio_private.mark_payment_attempt_capturing(uuid, uuid)',
    'onzio_private.confirm_payment_attempt_captured(uuid, text, text, text, text)',
    'onzio_private.release_payment_attempt(uuid, text, text, text, text, text, text)',
    'onzio_private.record_payment_provider_event(text, text, uuid, text, text, timestamptz, text)',
    'onzio_private.finish_payment_provider_event(text, text, text, text)',
    'onzio_private.apply_provider_refund_event(uuid, text, text, integer, text, boolean)'
  ] loop
    execute pg_catalog.format('revoke all on function %s from public, anon, authenticated, service_role', v_fn);
    execute pg_catalog.format('grant execute on function %s to service_role', v_fn);
  end loop;
end
$$;

-- 9. API wrappers (security invoker; the caller needs execute on the core too) -----------------------

create or replace function onzio.save_form(p_club_id uuid, p_request jsonb, p_operation_id uuid default null)
returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select onzio_private.save_form(p_club_id, p_request, p_operation_id);
$$;

create or replace function onzio.publish_form(
  p_club_id uuid,
  p_form_id uuid,
  p_expected_revision bigint default null,
  p_operation_id uuid default null
) returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select onzio_private.publish_form(p_club_id, p_form_id, p_expected_revision, p_operation_id);
$$;

create or replace function onzio.close_form(
  p_club_id uuid,
  p_form_id uuid,
  p_expected_revision bigint default null,
  p_operation_id uuid default null
) returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select onzio_private.close_form(p_club_id, p_form_id, p_expected_revision, p_operation_id);
$$;

create or replace function onzio.archive_form(
  p_club_id uuid,
  p_form_id uuid,
  p_expected_revision bigint default null,
  p_operation_id uuid default null
) returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select onzio_private.archive_form(p_club_id, p_form_id, p_expected_revision, p_operation_id);
$$;

create or replace function onzio.restore_form_snapshot(
  p_club_id uuid,
  p_form_id uuid,
  p_target_revision bigint,
  p_expected_revision bigint default null,
  p_operation_id uuid default null
) returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select onzio_private.restore_form_snapshot(
    p_club_id, p_form_id, p_target_revision, p_expected_revision, p_operation_id
  );
$$;

create or replace function onzio.save_club_payment_method(
  p_club_id uuid,
  p_request jsonb,
  p_operation_id uuid default null
) returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select onzio_private.save_club_payment_method(p_club_id, p_request, p_operation_id);
$$;

create or replace function onzio.publish_waiver_version(
  p_club_id uuid,
  p_waiver_id uuid,
  p_title text,
  p_body text,
  p_operation_id uuid default null
) returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select onzio_private.publish_waiver_version(p_club_id, p_waiver_id, p_title, p_body, p_operation_id);
$$;

create or replace function onzio.create_waiver_request(
  p_club_id uuid,
  p_waiver_id uuid,
  p_recipient_email text,
  p_token_hash text,
  p_expires_at timestamptz,
  p_signup_id uuid default null,
  p_operation_id uuid default null
) returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select onzio_private.create_waiver_request(
    p_club_id, p_waiver_id, p_recipient_email, p_token_hash, p_expires_at, p_signup_id, p_operation_id
  );
$$;

create or replace function onzio.sign_waiver(
  p_club_id uuid,
  p_waiver_id uuid,
  p_waiver_version_id uuid,
  p_signer_email text,
  p_typed_name text,
  p_signed_for_name text default null,
  p_signup_id uuid default null,
  p_request_token_hash text default null
) returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select onzio_private.sign_waiver(
    p_club_id, p_waiver_id, p_waiver_version_id, p_signer_email, p_typed_name, p_signed_for_name,
    p_signup_id, p_request_token_hash
  );
$$;

create or replace function onzio.submit_signup(
  p_club_id uuid,
  p_form_id uuid,
  p_submission_id uuid,
  p_participant_type text,
  p_answers jsonb,
  p_contact_email text,
  p_price_option_id uuid,
  p_status_token_hash text,
  p_inline_waivers jsonb default '[]'::jsonb
) returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select onzio_private.submit_signup(
    p_club_id, p_form_id, p_submission_id, p_participant_type, p_answers, p_contact_email,
    p_price_option_id, p_status_token_hash, p_inline_waivers
  );
$$;

create or replace function onzio.create_payment_attempt(
  p_club_id uuid,
  p_signup_id uuid,
  p_provider text,
  p_environment text,
  p_provider_checkout_id text,
  p_capture_mode text,
  p_expires_at timestamptz,
  p_method_id uuid default null
) returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select onzio_private.create_payment_attempt(
    p_club_id, p_signup_id, p_provider, p_environment, p_provider_checkout_id, p_capture_mode,
    p_expires_at, p_method_id
  );
$$;

create or replace function onzio.record_payment_attempt_authorized(
  p_club_id uuid,
  p_provider text,
  p_provider_checkout_id text,
  p_provider_payment_intent_id text,
  p_capture_before timestamptz,
  p_provider_event_id text default null
) returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select onzio_private.record_payment_attempt_authorized(
    p_club_id, p_provider, p_provider_checkout_id, p_provider_payment_intent_id, p_capture_before,
    p_provider_event_id
  );
$$;

create or replace function onzio.mark_payment_attempt_capturing(p_club_id uuid, p_attempt_id uuid)
returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select onzio_private.mark_payment_attempt_capturing(p_club_id, p_attempt_id);
$$;

create or replace function onzio.confirm_payment_attempt_captured(
  p_club_id uuid,
  p_provider text,
  p_provider_payment_intent_id text,
  p_provider_checkout_id text default null,
  p_provider_event_id text default null
) returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select onzio_private.confirm_payment_attempt_captured(
    p_club_id, p_provider, p_provider_payment_intent_id, p_provider_checkout_id, p_provider_event_id
  );
$$;

create or replace function onzio.release_payment_attempt(
  p_club_id uuid,
  p_provider text,
  p_outcome text,
  p_provider_checkout_id text default null,
  p_provider_payment_intent_id text default null,
  p_provider_event_id text default null,
  p_reason text default null
) returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select onzio_private.release_payment_attempt(
    p_club_id, p_provider, p_outcome, p_provider_checkout_id, p_provider_payment_intent_id,
    p_provider_event_id, p_reason
  );
$$;

create or replace function onzio.record_payment_provider_event(
  p_provider text,
  p_event_id text,
  p_club_id uuid,
  p_environment text,
  p_event_type text,
  p_occurred_at timestamptz,
  p_payload_digest text
) returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select onzio_private.record_payment_provider_event(
    p_provider, p_event_id, p_club_id, p_environment, p_event_type, p_occurred_at, p_payload_digest
  );
$$;

create or replace function onzio.finish_payment_provider_event(
  p_provider text,
  p_event_id text,
  p_outcome text,
  p_rejection_code text default null
) returns void
language sql
security invoker
set search_path = ''
as $$
  select onzio_private.finish_payment_provider_event(p_provider, p_event_id, p_outcome, p_rejection_code);
$$;

create or replace function onzio.apply_provider_refund_event(
  p_club_id uuid,
  p_provider text,
  p_provider_payment_id text,
  p_amount_refunded_cents integer,
  p_provider_event_id text,
  p_release_spot boolean default false
) returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select onzio_private.apply_provider_refund_event(
    p_club_id, p_provider, p_provider_payment_id, p_amount_refunded_cents, p_provider_event_id, p_release_spot
  );
$$;

create or replace function onzio.mark_signup_payment_paid(
  p_club_id uuid,
  p_signup_id uuid,
  p_method_id uuid default null,
  p_reason text default null,
  p_operation_id uuid default null
) returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select onzio_private.mark_signup_payment_paid(p_club_id, p_signup_id, p_method_id, p_reason, p_operation_id);
$$;

create or replace function onzio.undo_mark_signup_payment_paid(
  p_club_id uuid,
  p_signup_id uuid,
  p_reason text default null,
  p_operation_id uuid default null
) returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select onzio_private.undo_mark_signup_payment_paid(p_club_id, p_signup_id, p_reason, p_operation_id);
$$;

create or replace function onzio.waive_signup_payment(
  p_club_id uuid,
  p_signup_id uuid,
  p_reason text default null,
  p_operation_id uuid default null
) returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select onzio_private.waive_signup_payment(p_club_id, p_signup_id, p_reason, p_operation_id);
$$;

create or replace function onzio.mark_signup_payment_refunded(
  p_club_id uuid,
  p_signup_id uuid,
  p_amount_refunded_cents integer,
  p_release_spot boolean default true,
  p_provider_event_id text default null,
  p_reason text default null,
  p_operation_id uuid default null
) returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select onzio_private.mark_signup_payment_refunded(
    p_club_id, p_signup_id, p_amount_refunded_cents, p_release_spot, p_provider_event_id, p_reason, p_operation_id
  );
$$;

create or replace function onzio.cancel_signup(p_club_id uuid, p_signup_id uuid, p_operation_id uuid default null)
returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select onzio_private.cancel_signup(p_club_id, p_signup_id, p_operation_id);
$$;

do $$
declare
  v_fn text;
begin
  foreach v_fn in array array[
    'onzio.save_form(uuid, jsonb, uuid)',
    'onzio.publish_form(uuid, uuid, bigint, uuid)',
    'onzio.close_form(uuid, uuid, bigint, uuid)',
    'onzio.archive_form(uuid, uuid, bigint, uuid)',
    'onzio.restore_form_snapshot(uuid, uuid, bigint, bigint, uuid)',
    'onzio.save_club_payment_method(uuid, jsonb, uuid)',
    'onzio.publish_waiver_version(uuid, uuid, text, text, uuid)',
    'onzio.create_waiver_request(uuid, uuid, text, text, timestamptz, uuid, uuid)',
    'onzio.mark_signup_payment_paid(uuid, uuid, uuid, text, uuid)',
    'onzio.undo_mark_signup_payment_paid(uuid, uuid, text, uuid)',
    'onzio.waive_signup_payment(uuid, uuid, text, uuid)',
    'onzio.mark_signup_payment_refunded(uuid, uuid, integer, boolean, text, text, uuid)',
    'onzio.cancel_signup(uuid, uuid, uuid)'
  ] loop
    execute pg_catalog.format('revoke all on function %s from public, anon, authenticated, service_role', v_fn);
    execute pg_catalog.format('grant execute on function %s to authenticated', v_fn);
  end loop;

  foreach v_fn in array array[
    'onzio.sign_waiver(uuid, uuid, uuid, text, text, text, uuid, text)',
    'onzio.submit_signup(uuid, uuid, uuid, text, jsonb, text, uuid, text, jsonb)',
    'onzio.create_payment_attempt(uuid, uuid, text, text, text, text, timestamptz, uuid)',
    'onzio.record_payment_attempt_authorized(uuid, text, text, text, timestamptz, text)',
    'onzio.mark_payment_attempt_capturing(uuid, uuid)',
    'onzio.confirm_payment_attempt_captured(uuid, text, text, text, text)',
    'onzio.release_payment_attempt(uuid, text, text, text, text, text, text)',
    'onzio.record_payment_provider_event(text, text, uuid, text, text, timestamptz, text)',
    'onzio.finish_payment_provider_event(text, text, text, text)',
    'onzio.apply_provider_refund_event(uuid, text, text, integer, text, boolean)'
  ] loop
    execute pg_catalog.format('revoke all on function %s from public, anon, authenticated, service_role', v_fn);
    execute pg_catalog.format('grant execute on function %s to service_role', v_fn);
  end loop;
end
$$;

-- 10. onzio.signup_list ------------------------------------------------------------------------------

-- Security invoker: every underlying read runs as the caller, so the staff-read policies (fresh session,
-- owner or admin of the row's club) apply to every joined table. One row per signup (one payment per
-- signup is enforced by signup_payments_one_per_signup_key). club_id comes from onzio.signups only.
create view onzio.signup_list
with (security_invoker = true) as
select
  s.club_id,
  s.id as signup_id,
  s.form_id,
  f.slug as form_slug,
  f.title as form_title,
  f.kind as form_kind,
  f.capacity as form_capacity,
  f.collect_payment as form_collect_payment,
  s.participant_type,
  s.answers,
  s.contact_email,
  s.contact_email_normalized,
  s.price_option_id,
  s.price_label,
  s.amount_cents,
  s.spot_confirmed_at,
  (s.spot_confirmed_at is not null and s.cancelled_at is null) as spot_confirmed,
  s.cancelled_at,
  s.cancelled_by,
  s.submitted_at,
  p.id as payment_id,
  p.status as payment_status,
  p.method_id as payment_method_id,
  m.label as payment_method_label,
  p.method_kind as payment_method_kind,
  p.provider as payment_provider,
  coalesce(p.amount_refunded_cents, 0) as amount_refunded_cents,
  p.confirmed_at as payment_confirmed_at,
  p.confirmed_via as payment_confirmed_via,
  coalesce(hold.has_active_hold, false) as has_active_hold,
  hold.active_hold_capture_before,
  waiver.waivers_required_count,
  waiver.waivers_signed_count,
  (waiver.waivers_required_count = waiver.waivers_signed_count) as all_waivers_signed,
  waiver.waiver_statuses,
  waiver.has_email_matched_waiver,
  waiver.email_matched_signed_for_names
from onzio.signups s
join onzio.forms f on f.club_id = s.club_id and f.id = s.form_id
left join onzio.signup_payments p on p.club_id = s.club_id and p.signup_id = s.id
left join onzio.club_payment_methods m on m.club_id = p.club_id and m.id = p.method_id
left join lateral (
  select
    true as has_active_hold,
    pg_catalog.min(a.capture_before) as active_hold_capture_before
  from onzio.signup_payment_attempts a
  where a.club_id = p.club_id
    and a.payment_id = p.id
    and a.outcome in ('authorized', 'capturing')
  having pg_catalog.count(*) > 0
) hold on true
cross join lateral (
  select
    pg_catalog.count(*)::integer as waivers_required_count,
    (pg_catalog.count(*) filter (where sig.id is not null))::integer as waivers_signed_count,
    coalesce(
      pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'waiver_id', fw.waiver_id,
          'waiver_title', w.title,
          'signed', sig.id is not null,
          'match_kind', sig.match_kind,
          'signature_id', sig.id,
          'waiver_version_id', sig.waiver_version_id,
          'signed_at', sig.signed_at,
          'typed_name', sig.typed_name,
          'signed_for_name', sig.signed_for_name
        ) order by fw.position, fw.waiver_id
      ),
      '[]'::jsonb
    ) as waiver_statuses,
    coalesce(pg_catalog.bool_or(sig.match_kind = 'email'), false) as has_email_matched_waiver,
    coalesce(
      pg_catalog.array_agg(distinct sig.signed_for_name)
        filter (where sig.match_kind = 'email' and sig.signed_for_name is not null),
      '{}'::text[]
    ) as email_matched_signed_for_names
  from onzio.form_waivers fw
  join onzio.waivers w on w.club_id = fw.club_id and w.id = fw.waiver_id
  left join lateral (
    -- Any signed version counts. A signature made for this signup wins over a standalone signature
    -- (no signup) from the same email; the newest wins within each kind.
    select
      ws.id,
      ws.waiver_version_id,
      ws.signed_at,
      ws.typed_name,
      ws.signed_for_name,
      case when ws.signup_id = s.id then 'direct' else 'email' end as match_kind
    from onzio.waiver_signatures ws
    where ws.club_id = s.club_id
      and ws.waiver_id = fw.waiver_id
      and (
        ws.signup_id = s.id
        or (ws.signup_id is null and ws.signer_email_normalized = s.contact_email_normalized)
      )
    order by (ws.signup_id = s.id) desc nulls last, ws.signed_at desc, ws.id
    limit 1
  ) sig on true
  where fw.club_id = s.club_id and fw.form_id = s.form_id
) waiver;

comment on view onzio.signup_list is
  'SIGNUPS staff list: one row per signup with its form, payment, active hold and waiver statuses. '
  'Security invoker, so the staff-read policies of every joined table apply.';

revoke all on onzio.signup_list from public, anon, authenticated, service_role;
grant select on onzio.signup_list to authenticated, service_role;

notify pgrst, 'reload schema';
