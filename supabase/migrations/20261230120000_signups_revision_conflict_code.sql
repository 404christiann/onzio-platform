-- A stale form revision answers 409 instead of being retried forever.
--
-- lock_form_for_change raised REVISION_CONFLICT with SQLSTATE 40001 (serialization_failure). PostgREST
-- treats 40001 as a transient error and reruns the transaction, but a stale revision never becomes
-- current, so one out-of-date save looped without end, holding a connection and loading the database.
-- PT409 is what every other revision check here raises: PostgREST returns HTTP 409 at once.
--
-- Only the error code changes. Existing grants are kept (create or replace).
-- Rollback: rerun the function from 20261219120000_signups_rpcs_and_views.sql.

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
      using errcode = 'PT409',
        detail = pg_catalog.format('expected revision %s, current revision %s', p_expected_revision, v_form.revision);
  end if;
  return v_form;
end;
$$;
