-- SIGNUPS A1: open and close dates on sign-up forms (docs/specs/onzio-assistant.md).
--
-- WHAT IT DOES
--   1. onzio.forms gets opens_at and closes_at, both nullable. A form takes sign-ups while
--      opens_at <= now() < closes_at; a missing date sets no limit. closes_at is when the form is due to
--      close, closed_at when it was really closed.
--   2. onzio_private.form_accepting also checks the dates. onzio_private.submit_signup already calls it under
--      the form's lock, so it refuses with FORM_NOT_OPEN from closes_at on, whether or not close_due_forms
--      has run. Its old body, the programs and tryouts rule, moves to form_links_accepting, which the public
--      form page uses to tell "opens on March 1" from "closed".
--   3. save_form takes opens_at and closes_at. Leaving a key out leaves that date alone. A close date in the
--      past is refused (FORM_CLOSE_DATE_PASSED) unless the save leaves it unchanged. Saving an open form whose
--      close date has passed also marks it closed.
--   4. publish_form refuses a form whose close date has passed (FORM_CLOSE_DATE_PASSED).
--   5. capture_form_snapshot keeps the dates, and restore_form_snapshot puts them back.
--   6. New onzio.close_due_forms (service role only), for a daily cron. It only brings the stored status up to
--      date, with a revision and a snapshot with no actor. Sign-ups have already stopped by then.
--
-- The redefined function bodies are the current ones (20270101120000 for save_form, publish_form and
-- restore_form_snapshot, 20261219120000 for capture_form_snapshot, 20261223120000 for form_accepting) with
-- only those changes. Arguments, return shapes and grants stay the same.
--
-- SAFE WHILE THE PREVIOUS BUILD IS LIVE: it names the columns it reads, never sends the new keys, and no form
-- has a date until the new build sets one. Apply this before deploying the matching build, which reads the
-- new columns.
--
-- ROLLBACK (nothing runs automatically). Putting the older build back needs no SQL: dates already set keep
-- working, but that build cannot show or change them. To remove the feature, put the older build back first,
-- then in one new migration:
--   1. Recreate the five functions from the files named above.
--   2. Drop onzio.close_due_forms, onzio_private.close_due_forms, onzio.form_links_accepting and
--      onzio_private.form_links_accepting.
--   3. Drop the columns opens_at and closes_at (their constraints go with them). This loses every date, and a
--      form past its close date that is still stored as open would take sign-ups again: run close_due_forms
--      first.
--   4. notify pgrst, 'reload schema';

-- Give up rather than queue behind live traffic. A timeout rolls everything back.
do $$ begin perform pg_catalog.set_config('lock_timeout', '5s', true); end $$;

-- 1. Columns ------------------------------------------------------------------------------------------

alter table onzio.forms
  add column opens_at timestamptz
    constraint forms_opens_at_finite_check check (pg_catalog.isfinite(opens_at)),
  add column closes_at timestamptz
    constraint forms_closes_at_finite_check check (pg_catalog.isfinite(closes_at)),
  add constraint forms_opens_before_closes_check check (opens_at < closes_at);

comment on column onzio.forms.opens_at is
  'First moment the form takes sign-ups, or null for no limit. Limits an open form; never opens a draft.';
comment on column onzio.forms.closes_at is
  'First moment the form no longer takes sign-ups, or null for no limit. closed_at is when it was really closed.';

-- 2. Does a form take sign-ups right now ----------------------------------------------------------------

-- The programs and tryouts rule on its own: a form nobody links to accepts; a linked form accepts only while
-- a program or tryout using it does.
create function onzio_private.form_links_accepting(p_club_id uuid, p_form_id uuid) returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select case
    when not exists (
        select 1 from onzio.programs p
        where p.club_id = p_club_id and p.registration_form_id = p_form_id)
      and not exists (
        select 1 from onzio.tryouts t
        where t.club_id = p_club_id and t.registration_form_id = p_form_id)
      then true
    else exists (
        select 1 from onzio.programs p
        where p.club_id = p_club_id and p.registration_form_id = p_form_id
          and p.status = 'active' and not p.sign_ups_closed)
      or exists (
        select 1 from onzio.tryouts t
        where t.club_id = p_club_id and t.registration_form_id = p_form_id
          and not t.hidden and t.status <> 'closed'
          and (t.event_date is null or t.stays_open_after_date
            or t.event_date >= onzio_private.club_today(p_club_id)))
  end
$$;
revoke all on function onzio_private.form_links_accepting(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function onzio_private.form_links_accepting(uuid, uuid) to service_role;

create function onzio.form_links_accepting(p_club_id uuid, p_form_id uuid) returns boolean
language sql
stable
security invoker
set search_path = ''
as $$
  select onzio_private.form_links_accepting(p_club_id, p_form_id)
$$;
revoke all on function onzio.form_links_accepting(uuid, uuid) from public, anon, authenticated;
grant execute on function onzio.form_links_accepting(uuid, uuid) to service_role;

create or replace function onzio_private.form_accepting(p_club_id uuid, p_form_id uuid) returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select not exists (
      select 1 from onzio.forms f
      where f.club_id = p_club_id and f.id = p_form_id
        and (f.opens_at > pg_catalog.now() or f.closes_at <= pg_catalog.now()))
    and onzio_private.form_links_accepting(p_club_id, p_form_id)
$$;

-- 3. Snapshots ----------------------------------------------------------------------------------------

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
      'opens_at', f.opens_at,
      'closes_at', f.closes_at,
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

-- 4. Save, publish and restore ------------------------------------------------------------------------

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
  v_closes_at timestamptz;
  v_past_close boolean := false;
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
      'capacity', 'collect_payment', 'fields', 'prices', 'payment_method_ids', 'waiver_ids',
      'opens_at', 'closes_at'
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
    v_closes_at := (p_request ->> 'closes_at')::timestamptz;
    if v_closes_at <= pg_catalog.now() then
      raise exception 'FORM_CLOSE_DATE_PASSED' using errcode = '55000';
    end if;
    insert into onzio.forms (
      club_id, slug, title, description, kind, participant_mode, capacity, collect_payment, opens_at, closes_at,
      status, revision
    ) values (
      p_club_id,
      p_request ->> 'slug',
      p_request ->> 'title',
      coalesce(p_request ->> 'description', ''),
      coalesce(p_request ->> 'kind', 'registration'),
      coalesce(p_request ->> 'participant_mode', 'both'),
      (p_request ->> 'capacity')::integer,
      coalesce((p_request ->> 'collect_payment')::boolean, false),
      (p_request ->> 'opens_at')::timestamptz,
      v_closes_at,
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
    -- A missing key leaves the date alone: an older build, or an old tab, never sends one.
    v_closes_at := case
      when p_request ? 'closes_at' then (p_request ->> 'closes_at')::timestamptz else v_form.closes_at
    end;
    if v_closes_at is distinct from v_form.closes_at and v_closes_at <= pg_catalog.now() then
      raise exception 'FORM_CLOSE_DATE_PASSED' using errcode = '55000';
    end if;
    -- Past its close date the form counts as closed, whether or not close_due_forms has run. So moving or
    -- clearing a passed date never reopens it.
    v_past_close := v_form.status = 'open' and coalesce(v_form.closes_at <= pg_catalog.now(), false);
    update onzio.forms f
    set slug = coalesce(p_request ->> 'slug', f.slug),
        title = coalesce(p_request ->> 'title', f.title),
        description = case when p_request ? 'description' then coalesce(p_request ->> 'description', '') else f.description end,
        kind = coalesce(p_request ->> 'kind', f.kind),
        participant_mode = coalesce(p_request ->> 'participant_mode', f.participant_mode),
        capacity = case when p_request ? 'capacity' then (p_request ->> 'capacity')::integer else f.capacity end,
        collect_payment = coalesce((p_request ->> 'collect_payment')::boolean, f.collect_payment),
        opens_at = case when p_request ? 'opens_at' then (p_request ->> 'opens_at')::timestamptz else f.opens_at end,
        closes_at = v_closes_at,
        status = case when v_past_close then 'closed' else f.status end,
        closed_at = case when v_past_close then v_form.closes_at else f.closed_at end,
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
  if v_form.closes_at <= pg_catalog.now() then
    raise exception 'FORM_CLOSE_DATE_PASSED' using errcode = '55000';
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
  v_status text;
  v_closes_at timestamptz;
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
  -- The restored version alone decides, so the result is the same before and after close_due_forms: a version
  -- that was open comes back open only while its own close date has not passed. A version from before the
  -- dates existed has none.
  v_status := v_target ->> 'status';
  v_closes_at := (v_target ->> 'closes_at')::timestamptz;
  if v_status = 'open' and v_closes_at <= pg_catalog.now() then
    v_status := 'closed';
  end if;

  update onzio.forms f
  set slug = v_target ->> 'slug',
      title = v_target ->> 'title',
      description = v_target ->> 'description',
      kind = v_target ->> 'kind',
      participant_mode = v_target ->> 'participant_mode',
      capacity = (v_target ->> 'capacity')::integer,
      collect_payment = (v_target ->> 'collect_payment')::boolean,
      opens_at = (v_target ->> 'opens_at')::timestamptz,
      closes_at = v_closes_at,
      status = v_status,
      closed_at = case
        when v_target ->> 'status' = 'closed'
          then coalesce((v_target ->> 'closed_at')::timestamptz, pg_catalog.now())
        when v_status = 'closed' then v_closes_at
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

-- 5. The daily tidy-up --------------------------------------------------------------------------------

-- Marks open forms past their close date as closed. Running it again finds nothing to do.
create function onzio_private.close_due_forms() returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_due record;
  v_form onzio.forms;
  v_closed integer := 0;
  v_clubs uuid[] := '{}';
begin
  -- Always in the same order, so two runs at once wait for each other instead of deadlocking.
  for v_due in
    select f.club_id, f.id
    from onzio.forms f
    where f.status = 'open' and f.closes_at <= pg_catalog.now()
    order by f.club_id, f.id
  loop
    perform onzio_private.lock_form(v_due.club_id, v_due.id);
    -- Look again under the lock: a save, a close or another run may have got there first.
    update onzio.forms f
    set status = 'closed', closed_at = f.closes_at, revision = f.revision + 1
    where f.club_id = v_due.club_id and f.id = v_due.id
      and f.status = 'open' and f.closes_at <= pg_catalog.now()
    returning f.* into v_form;
    continue when not found;

    perform onzio_private.capture_form_snapshot(v_form.club_id, v_form.id, v_form.revision, null, 'close');
    v_closed := v_closed + 1;
    if not v_form.club_id = any (v_clubs) then
      v_clubs := v_clubs || v_form.club_id;
    end if;
  end loop;
  return pg_catalog.jsonb_build_object('closed', v_closed, 'club_ids', pg_catalog.to_jsonb(v_clubs));
end;
$$;
revoke all on function onzio_private.close_due_forms() from public, anon, authenticated, service_role;
grant execute on function onzio_private.close_due_forms() to service_role;

create function onzio.close_due_forms() returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select onzio_private.close_due_forms()
$$;
revoke all on function onzio.close_due_forms() from public, anon, authenticated;
grant execute on function onzio.close_due_forms() to service_role;

notify pgrst, 'reload schema';
