-- SIGNUPS: every form, waiver and way-to-pay change goes through its RPC, checked and safe to retry.
--
-- WHAT IT DOES
--   1. waivers and club_payment_methods get a revision column, starting at 1, like onzio.forms.
--   2. expected_revision is required to change an existing form, waiver or way to pay. A missing one raises
--      EXPECTED_REVISION_REQUIRED (22023); a stale one raises REVISION_CONFLICT (PT409). Creating one has
--      nothing to check, so a revision sent without an id is refused: the id was probably forgotten.
--   3. New RPC onzio.archive_waiver, replacing the app's direct update.
--   4. A receipt stores a SHA-256 of its request. An operation id reused with other content raises
--      IDEMPOTENCY_CONFLICT (23505) instead of returning the first answer. This covers every sign-ups RPC
--      that takes an operation id, the payment buttons included. One exception: create_waiver_request does
--      not compare the token or its expiry, which the server makes new on every call. The app compares the
--      token itself and answers WAIVER_REQUEST_REPLAYED.
--   5. authenticated loses insert, update and delete on the seven form settings tables, and their write
--      policies go. Reads are unchanged. service_role is unchanged.
--
-- The function bodies below are the current ones (20261219120000, 20261222120000 for cancel_signup and
-- 20261230120000 for lock_form_for_change) with only those changes.
--
-- RECEIPTS FROM BEFORE THIS FILE have no hash, so their content cannot be compared: reusing one of those
-- operation ids raises IDEMPOTENCY_CONFLICT.
--
-- ORDER: apply, then deploy the matching build straight away. Until it is live, the older build cannot
-- archive a waiver, publish a new version of one, or edit a way to pay (each is refused, nothing is lost).
-- Forms, public sign-ups, signing and payments keep working throughout.
--
-- ROLLBACK (nothing runs automatically). Put the older build back first, then in one new migration:
--   1. Recreate the functions from the files named above, the 5-argument
--      onzio_private/onzio.publish_waiver_version and the 3-argument check_signup_receipt and 4-argument
--      store_signup_receipt included, with their grants; drop the newer signatures, archive_waiver,
--      assert_waiver_revision and signup_request_hash.
--   2. Grant insert, update, delete on the seven tables to authenticated and recreate the write policies
--      from section 6 of 20261218120000_signups_expand_schema.sql.
--   3. The revision and request_hash columns can stay: the older code ignores them.
--   4. notify pgrst, 'reload schema';

-- Give up rather than queue behind live traffic. A timeout rolls everything back.
do $$ begin perform pg_catalog.set_config('lock_timeout', '5s', true); end $$;

-- 1. Columns ------------------------------------------------------------------------------------------

alter table onzio.waivers
  add column revision bigint not null default 1
    constraint waivers_revision_check check (revision >= 1);
alter table onzio.club_payment_methods
  add column revision bigint not null default 1
    constraint club_payment_methods_revision_check check (revision >= 1);
alter table onzio_private.signup_action_receipts
  add column request_hash text
    constraint signup_action_receipts_request_hash_check check (request_hash ~ '^[0-9a-f]{64}$');

comment on column onzio_private.signup_action_receipts.request_hash is
  'SHA-256 of the request, as jsonb text. Null only on receipts stored before 20270101120000.';

-- 2. Shared checks ------------------------------------------------------------------------------------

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
  if p_expected_revision is null then
    raise exception 'EXPECTED_REVISION_REQUIRED' using errcode = '22023';
  end if;
  perform onzio_private.lock_form(p_club_id, p_form_id);
  select f.* into v_form
  from onzio.forms f
  where f.club_id = p_club_id and f.id = p_form_id
  for update;
  if not found then
    raise exception 'FORM_NOT_FOUND' using errcode = 'P0002';
  end if;
  if p_expected_revision <> v_form.revision then
    raise exception 'REVISION_CONFLICT'
      using errcode = 'PT409',
        detail = pg_catalog.format('expected revision %s, current revision %s', p_expected_revision, v_form.revision);
  end if;
  return v_form;
end;
$$;

create function onzio_private.assert_waiver_revision(p_expected_revision bigint, p_current_revision bigint)
returns void
language plpgsql
set search_path = ''
as $$
begin
  if p_expected_revision is null then
    raise exception 'EXPECTED_REVISION_REQUIRED' using errcode = '22023';
  end if;
  if p_expected_revision <> p_current_revision then
    raise exception 'REVISION_CONFLICT'
      using errcode = 'PT409',
        detail = pg_catalog.format('expected revision %s, current revision %s', p_expected_revision, p_current_revision);
  end if;
end;
$$;

-- jsonb sorts its keys, so the same request always gives the same text.
create function onzio_private.signup_request_hash(p_request jsonb)
returns text
language sql
immutable
set search_path = ''
as $$
  select pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(coalesce(p_request, 'null'::jsonb)::text, 'UTF8')), 'hex'
  );
$$;

-- Returns the stored response when this operation id was already used for the same action and request,
-- null when it is new or not given. The advisory lock makes a concurrent replay wait for the first call
-- and then read its receipt.
create function onzio_private.check_signup_receipt(
  p_club_id uuid,
  p_operation_id uuid,
  p_action text,
  p_request jsonb
) returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_action text;
  v_hash text;
  v_response jsonb;
begin
  if p_operation_id is null then
    return null;
  end if;
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('onzio:signup-receipt:' || p_club_id::text || ':' || p_operation_id::text, 0)
  );
  select r.action, r.request_hash, r.response
  into v_action, v_hash, v_response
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
  if v_hash is distinct from onzio_private.signup_request_hash(p_request) then
    raise exception 'IDEMPOTENCY_CONFLICT'
      using errcode = '23505',
        detail = 'the operation id was already used with different content';
  end if;
  return v_response;
end;
$$;

create function onzio_private.store_signup_receipt(
  p_club_id uuid,
  p_operation_id uuid,
  p_action text,
  p_request jsonb,
  p_response jsonb
) returns void
language plpgsql
set search_path = ''
as $$
begin
  if p_operation_id is null then
    return;
  end if;
  insert into onzio_private.signup_action_receipts (club_id, operation_id, action, request_hash, response)
  values (p_club_id, p_operation_id, p_action, onzio_private.signup_request_hash(p_request), p_response);
end;
$$;

-- 3. Forms --------------------------------------------------------------------------------------------

create or replace function onzio_private.save_form(p_club_id uuid, p_request jsonb, p_operation_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_content jsonb := p_request;
  v_receipt jsonb;
  v_form onzio.forms;
  v_form_id uuid;
  v_new boolean;
  v_explicit_methods boolean;
  v_snapshot jsonb;
  v_result jsonb;
begin
  perform onzio_private.assert_signups_editor(p_club_id);
  v_receipt := onzio_private.check_signup_receipt(p_club_id, p_operation_id, 'save_form', v_content);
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
    if p_request ->> 'expected_revision' is not null then
      raise exception 'INVALID_FORM_REQUEST' using errcode = '22023', detail = 'expected_revision without form_id';
    end if;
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
  perform onzio_private.store_signup_receipt(p_club_id, p_operation_id, 'save_form', v_content, v_result);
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
  v_content jsonb := pg_catalog.jsonb_build_object(
    'form_id', p_form_id,
    'expected_revision', p_expected_revision
  );
  v_receipt jsonb;
  v_form onzio.forms;
  v_result jsonb;
begin
  perform onzio_private.assert_signups_editor(p_club_id);
  v_receipt := onzio_private.check_signup_receipt(p_club_id, p_operation_id, 'publish_form', v_content);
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
  perform onzio_private.store_signup_receipt(p_club_id, p_operation_id, 'publish_form', v_content, v_result);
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
  v_content jsonb := pg_catalog.jsonb_build_object(
    'form_id', p_form_id,
    'expected_revision', p_expected_revision
  );
  v_receipt jsonb;
  v_form onzio.forms;
  v_result jsonb;
begin
  perform onzio_private.assert_signups_editor(p_club_id);
  v_receipt := onzio_private.check_signup_receipt(p_club_id, p_operation_id, 'close_form', v_content);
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
  perform onzio_private.store_signup_receipt(p_club_id, p_operation_id, 'close_form', v_content, v_result);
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
  v_content jsonb := pg_catalog.jsonb_build_object(
    'form_id', p_form_id,
    'expected_revision', p_expected_revision
  );
  v_receipt jsonb;
  v_form onzio.forms;
  v_result jsonb;
begin
  perform onzio_private.assert_signups_editor(p_club_id);
  v_receipt := onzio_private.check_signup_receipt(p_club_id, p_operation_id, 'archive_form', v_content);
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
  perform onzio_private.store_signup_receipt(p_club_id, p_operation_id, 'archive_form', v_content, v_result);
  return v_result;
end;
$$;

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
  v_content jsonb := pg_catalog.jsonb_build_object(
    'form_id', p_form_id,
    'target_revision', p_target_revision,
    'expected_revision', p_expected_revision
  );
  v_receipt jsonb;
  v_form onzio.forms;
  v_snapshot jsonb;
  v_target jsonb;
  v_result jsonb;
begin
  perform onzio_private.assert_signups_editor(p_club_id);
  v_receipt := onzio_private.check_signup_receipt(p_club_id, p_operation_id, 'restore_form_snapshot', v_content);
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
  perform onzio_private.store_signup_receipt(p_club_id, p_operation_id, 'restore_form_snapshot', v_content, v_result);
  return v_result;
end;
$$;

-- 4. Ways to pay --------------------------------------------------------------------------------------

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
  v_content jsonb := p_request;
  v_receipt jsonb;
  v_method onzio.club_payment_methods;
  v_id uuid;
  v_expected_revision bigint;
  v_result jsonb;
begin
  perform onzio_private.assert_signups_admin(p_club_id);
  v_receipt := onzio_private.check_signup_receipt(p_club_id, p_operation_id, 'save_club_payment_method', v_content);
  if v_receipt is not null then
    return v_receipt;
  end if;

  perform onzio_private.signup_request_object(
    p_request,
    array['id', 'expected_revision', 'kind', 'provider', 'label', 'instructions', 'link_url', 'enabled', 'position'],
    'INVALID_PAYMENT_METHOD_REQUEST'
  );
  v_id := (p_request ->> 'id')::uuid;

  if v_id is null then
    if p_request ->> 'expected_revision' is not null then
      raise exception 'INVALID_PAYMENT_METHOD_REQUEST' using errcode = '22023', detail = 'expected_revision without id';
    end if;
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
    v_expected_revision := (p_request ->> 'expected_revision')::bigint;
    if v_expected_revision is null then
      raise exception 'EXPECTED_REVISION_REQUIRED' using errcode = '22023';
    end if;
    select m.* into v_method
    from onzio.club_payment_methods m
    where m.club_id = p_club_id and m.id = v_id
    for update;
    if not found then
      raise exception 'PAYMENT_METHOD_NOT_FOUND' using errcode = 'P0002';
    end if;
    if v_expected_revision <> v_method.revision then
      raise exception 'REVISION_CONFLICT'
        using errcode = 'PT409',
          detail = pg_catalog.format('expected revision %s, current revision %s', v_expected_revision, v_method.revision);
    end if;
    update onzio.club_payment_methods m
    set kind = coalesce(p_request ->> 'kind', m.kind),
        provider = case when p_request ? 'provider' then p_request ->> 'provider' else m.provider end,
        label = coalesce(p_request ->> 'label', m.label),
        instructions = case when p_request ? 'instructions' then p_request ->> 'instructions' else m.instructions end,
        link_url = case when p_request ? 'link_url' then p_request ->> 'link_url' else m.link_url end,
        enabled = coalesce((p_request ->> 'enabled')::boolean, m.enabled),
        position = coalesce((p_request ->> 'position')::integer, m.position),
        revision = m.revision + 1
    where m.club_id = p_club_id and m.id = v_id
    returning m.* into v_method;
  end if;

  v_result := pg_catalog.to_jsonb(v_method);
  perform onzio_private.store_signup_receipt(p_club_id, p_operation_id, 'save_club_payment_method', v_content, v_result);
  return v_result;
end;
$$;

-- 5. Waivers ------------------------------------------------------------------------------------------

-- A new argument is a new signature, so the old one is dropped below.
create or replace function onzio_private.publish_waiver_version(
  p_club_id uuid,
  p_waiver_id uuid,
  p_title text,
  p_body text,
  p_operation_id uuid,
  p_expected_revision bigint
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_content jsonb := pg_catalog.jsonb_build_object(
    'waiver_id', p_waiver_id,
    'title', p_title,
    'body', p_body,
    'expected_revision', p_expected_revision
  );
  v_receipt jsonb;
  v_waiver onzio.waivers;
  v_digest text;
  v_version_id uuid;
  v_version_number integer;
  v_result jsonb;
begin
  perform onzio_private.assert_signups_editor(p_club_id);
  v_receipt := onzio_private.check_signup_receipt(p_club_id, p_operation_id, 'publish_waiver_version', v_content);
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
    if p_expected_revision is not null then
      raise exception 'INVALID_WAIVER_REQUEST' using errcode = '22023', detail = 'expected revision without a waiver id';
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
    perform onzio_private.assert_waiver_revision(p_expected_revision, v_waiver.revision);
  end if;

  v_digest := pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_body, 'UTF8')), 'hex');
  select coalesce(pg_catalog.max(v.version_number), 0) + 1 into v_version_number
  from onzio.waiver_versions v
  where v.club_id = p_club_id and v.waiver_id = v_waiver.id;

  insert into onzio.waiver_versions (club_id, waiver_id, version_number, body, content_sha256, published_by)
  values (p_club_id, v_waiver.id, v_version_number, p_body, v_digest, auth.uid())
  returning id into v_version_id;

  -- A new waiver starts at revision 1; every later version moves it on by one.
  update onzio.waivers w
  set current_version_id = v_version_id,
      title = coalesce(p_title, w.title),
      revision = case when p_waiver_id is null then w.revision else w.revision + 1 end
  where w.club_id = p_club_id and w.id = v_waiver.id
  returning w.* into v_waiver;

  v_result := pg_catalog.jsonb_build_object(
    'waiver_id', v_waiver.id,
    'version_id', v_version_id,
    'version_number', v_version_number,
    'content_sha256', v_digest,
    'revision', v_waiver.revision
  );
  perform onzio_private.store_signup_receipt(p_club_id, p_operation_id, 'publish_waiver_version', v_content, v_result);
  return v_result;
end;
$$;

-- Archive, never delete: versions, requests and signatures reference the waiver.
create function onzio_private.archive_waiver(
  p_club_id uuid,
  p_waiver_id uuid,
  p_expected_revision bigint,
  p_operation_id uuid
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_content jsonb := pg_catalog.jsonb_build_object(
    'waiver_id', p_waiver_id,
    'expected_revision', p_expected_revision
  );
  v_receipt jsonb;
  v_waiver onzio.waivers;
  v_result jsonb;
begin
  perform onzio_private.assert_signups_editor(p_club_id);
  v_receipt := onzio_private.check_signup_receipt(p_club_id, p_operation_id, 'archive_waiver', v_content);
  if v_receipt is not null then
    return v_receipt;
  end if;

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
  perform onzio_private.assert_waiver_revision(p_expected_revision, v_waiver.revision);

  update onzio.waivers w
  set archived_at = pg_catalog.now(), revision = w.revision + 1
  where w.club_id = p_club_id and w.id = p_waiver_id
  returning w.* into v_waiver;

  v_result := pg_catalog.jsonb_build_object(
    'waiver_id', v_waiver.id, 'revision', v_waiver.revision, 'archived_at', v_waiver.archived_at
  );
  perform onzio_private.store_signup_receipt(p_club_id, p_operation_id, 'archive_waiver', v_content, v_result);
  return v_result;
end;
$$;

-- The token and its expiry are left out of the hash: the server makes new ones on every call, so a retry
-- of the same request would never match.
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
  v_content jsonb := pg_catalog.jsonb_build_object(
    'waiver_id', p_waiver_id,
    'recipient_email', p_recipient_email,
    'signup_id', p_signup_id
  );
  v_receipt jsonb;
  v_request onzio.waiver_requests;
  v_result jsonb;
begin
  perform onzio_private.assert_signups_editor(p_club_id);
  v_receipt := onzio_private.check_signup_receipt(p_club_id, p_operation_id, 'create_waiver_request', v_content);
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
  perform onzio_private.store_signup_receipt(p_club_id, p_operation_id, 'create_waiver_request', v_content, v_result);
  return v_result;
end;
$$;

-- 6. Payment buttons and cancel: only the receipt calls change ----------------------------------------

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
  v_content jsonb := pg_catalog.jsonb_build_object(
    'signup_id', p_signup_id,
    'method_id', p_method_id,
    'reason', p_reason
  );
  v_receipt jsonb;
  v_signup onzio.signups;
  v_payment onzio.signup_payments;
  v_form onzio.forms;
  v_result jsonb;
begin
  perform onzio_private.assert_signups_admin(p_club_id);
  v_receipt := onzio_private.check_signup_receipt(p_club_id, p_operation_id, 'mark_signup_payment_paid', v_content);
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
  perform onzio_private.store_signup_receipt(p_club_id, p_operation_id, 'mark_signup_payment_paid', v_content, v_result);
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
  v_content jsonb := pg_catalog.jsonb_build_object(
    'signup_id', p_signup_id,
    'reason', p_reason
  );
  v_receipt jsonb;
  v_signup onzio.signups;
  v_payment onzio.signup_payments;
  v_result jsonb;
begin
  perform onzio_private.assert_signups_admin(p_club_id);
  v_receipt := onzio_private.check_signup_receipt(p_club_id, p_operation_id, 'undo_mark_signup_payment_paid', v_content);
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
  perform onzio_private.store_signup_receipt(p_club_id, p_operation_id, 'undo_mark_signup_payment_paid', v_content, v_result);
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
  v_content jsonb := pg_catalog.jsonb_build_object(
    'signup_id', p_signup_id,
    'reason', p_reason
  );
  v_receipt jsonb;
  v_signup onzio.signups;
  v_payment onzio.signup_payments;
  v_form onzio.forms;
  v_result jsonb;
begin
  perform onzio_private.assert_signups_admin(p_club_id);
  v_receipt := onzio_private.check_signup_receipt(p_club_id, p_operation_id, 'waive_signup_payment', v_content);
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
  perform onzio_private.store_signup_receipt(p_club_id, p_operation_id, 'waive_signup_payment', v_content, v_result);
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
  v_content jsonb := pg_catalog.jsonb_build_object(
    'signup_id', p_signup_id,
    'amount_refunded_cents', p_amount_refunded_cents,
    'release_spot', p_release_spot,
    'provider_event_id', p_provider_event_id,
    'reason', p_reason
  );
  v_receipt jsonb;
  v_signup onzio.signups;
  v_payment onzio.signup_payments;
  v_from text;
  v_result jsonb;
begin
  perform onzio_private.assert_signups_admin(p_club_id);
  v_receipt := onzio_private.check_signup_receipt(p_club_id, p_operation_id, 'mark_signup_payment_refunded', v_content);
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
  perform onzio_private.store_signup_receipt(p_club_id, p_operation_id, 'mark_signup_payment_refunded', v_content, v_result);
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
  v_content jsonb := pg_catalog.jsonb_build_object(
    'signup_id', p_signup_id
  );
  v_receipt jsonb;
  v_signup onzio.signups;
  v_result jsonb;
begin
  perform onzio_private.assert_signups_admin(p_club_id);
  v_receipt := onzio_private.check_signup_receipt(p_club_id, p_operation_id, 'cancel_signup', v_content);
  if v_receipt is not null then
    return v_receipt;
  end if;

  select s.* into v_signup from onzio.signups s where s.club_id = p_club_id and s.id = p_signup_id;
  if not found then
    raise exception 'SIGNUP_NOT_FOUND' using errcode = 'P0002';
  end if;
  perform onzio_private.lock_form(p_club_id, v_signup.form_id);
  -- A held card is about to be captured: it would be charged for a cancelled signup.
  if onzio_private.signup_has_active_hold(p_club_id, p_signup_id) then
    raise exception 'PAYMENT_HOLD_ACTIVE' using errcode = '55000';
  end if;
  update onzio.signups s
  set cancelled_at = coalesce(s.cancelled_at, pg_catalog.now()),
      cancelled_by = case when s.cancelled_at is null then auth.uid() else s.cancelled_by end
  where s.club_id = p_club_id and s.id = p_signup_id
  returning s.* into v_signup;

  -- has_active_hold is always false here; it stays for callers that read it.
  v_result := pg_catalog.jsonb_build_object(
    'signup_id', v_signup.id,
    'cancelled_at', v_signup.cancelled_at,
    'cancelled_by', v_signup.cancelled_by,
    'has_active_hold', onzio_private.signup_has_active_hold(p_club_id, p_signup_id)
  );
  perform onzio_private.store_signup_receipt(p_club_id, p_operation_id, 'cancel_signup', v_content, v_result);
  return v_result;
end;
$$;

-- 7. Old signatures and API wrappers ------------------------------------------------------------------

drop function onzio.publish_waiver_version(uuid, uuid, text, text, uuid);
drop function onzio_private.publish_waiver_version(uuid, uuid, text, text, uuid);
drop function onzio_private.check_signup_receipt(uuid, uuid, text);
drop function onzio_private.store_signup_receipt(uuid, uuid, text, jsonb);

-- p_expected_revision defaults to null so that leaving it out is answered with EXPECTED_REVISION_REQUIRED
-- (or creates the waiver) rather than a missing-function error.
create function onzio.publish_waiver_version(
  p_club_id uuid,
  p_waiver_id uuid,
  p_title text,
  p_body text,
  p_operation_id uuid default null,
  p_expected_revision bigint default null
) returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select onzio_private.publish_waiver_version(
    p_club_id, p_waiver_id, p_title, p_body, p_operation_id, p_expected_revision
  );
$$;

create function onzio.archive_waiver(
  p_club_id uuid,
  p_waiver_id uuid,
  p_expected_revision bigint default null,
  p_operation_id uuid default null
) returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select onzio_private.archive_waiver(p_club_id, p_waiver_id, p_expected_revision, p_operation_id);
$$;

do $$
declare
  v_fn text;
begin
  -- Called only from the security-definer functions above.
  foreach v_fn in array array[
    'onzio_private.assert_waiver_revision(bigint, bigint)',
    'onzio_private.signup_request_hash(jsonb)',
    'onzio_private.check_signup_receipt(uuid, uuid, text, jsonb)',
    'onzio_private.store_signup_receipt(uuid, uuid, text, jsonb, jsonb)'
  ] loop
    execute pg_catalog.format('revoke all on function %s from public, anon, authenticated, service_role', v_fn);
  end loop;
  foreach v_fn in array array[
    'onzio_private.publish_waiver_version(uuid, uuid, text, text, uuid, bigint)',
    'onzio_private.archive_waiver(uuid, uuid, bigint, uuid)',
    'onzio.publish_waiver_version(uuid, uuid, text, text, uuid, bigint)',
    'onzio.archive_waiver(uuid, uuid, bigint, uuid)'
  ] loop
    execute pg_catalog.format('revoke all on function %s from public, anon, authenticated, service_role', v_fn);
    execute pg_catalog.format('grant execute on function %s to authenticated', v_fn);
  end loop;
end
$$;

-- 8. No direct writes to the form settings tables -----------------------------------------------------

do $$
declare
  v_table text;
  v_policy record;
begin
  foreach v_table in array array[
    'forms', 'form_fields', 'form_prices', 'form_payment_methods', 'form_waivers', 'waivers',
    'club_payment_methods'
  ] loop
    execute pg_catalog.format('revoke insert, update, delete on table onzio.%I from authenticated', v_table);
    for v_policy in
      select p.policyname from pg_catalog.pg_policies p
      where p.schemaname = 'onzio' and p.tablename = v_table and p.cmd <> 'SELECT'
    loop
      execute pg_catalog.format('drop policy %I on onzio.%I', v_policy.policyname, v_table);
    end loop;
  end loop;
end
$$;

notify pgrst, 'reload schema';
