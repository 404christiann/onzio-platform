-- Sign-ups: minors and waiver email matches, and one live checkout per payment.
--
-- 1. onzio.signup_list matched a standalone waiver signature to every signup with the same email, so a
--    child could show as signed when the parent had signed for a sibling only. Email matches now apply to
--    adult signups only; a minor needs a signature made for that signup.
-- 2. onzio_private.create_payment_attempt refuses a second live checkout for the same payment
--    (PAYMENT_ATTEMPT_ACTIVE), under the form and payment locks it already takes. Replaying the same
--    checkout still returns the stored attempt.
-- 3. onzio_private.confirm_payment_attempt_captured returns the money when the signup was cancelled while
--    its checkout was still open. It was kept, with no spot.
-- 4. onzio_private.cancel_signup is refused while a card is held (PAYMENT_HOLD_ACTIVE), as mark paid and
--    waive already are. The hold was captured anyway, charging the family for a cancelled signup.
--
-- Everything is create or replace: view columns and options, function signatures, return shapes and
-- grants are unchanged, and no table or row is touched.
--
-- ROLLBACK NOTES: from 20261219120000_signups_rpcs_and_views.sql, re-run the statements for
-- onzio.signup_list (as "create or replace view"), onzio_private.create_payment_attempt,
-- onzio_private.confirm_payment_attempt_captured and onzio_private.cancel_signup, then notify pgrst, 'reload schema'. No data changes.

-- 1. Email matches are for adults -------------------------------------------------------------------

create or replace view onzio.signup_list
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
    -- (no signup) from the same email; the newest wins within each kind. A parent can sign for several
    -- children with one email, so a minor is only ever matched by a signature made for this signup.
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
        or (
          s.participant_type = 'adult'
          and ws.signup_id is null
          and ws.signer_email_normalized = s.contact_email_normalized
        )
      )
    order by (ws.signup_id = s.id) desc nulls last, ws.signed_at desc, ws.id
    limit 1
  ) sig on true
  where fw.club_id = s.club_id and fw.form_id = s.form_id
) waiver;

-- 2. One live checkout per payment --------------------------------------------------------------------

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
  -- One live checkout per payment, so a family can never pay two. The caller closes the refused one.
  if exists (
    select 1
    from onzio.signup_payment_attempts a
    where a.club_id = p_club_id and a.payment_id = v_payment.id
      and a.outcome in ('open', 'authorized', 'capturing')
  ) then
    raise exception 'PAYMENT_ATTEMPT_ACTIVE' using errcode = '55000';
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

-- 3. Money for a cancelled signup is returned ---------------------------------------------------------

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
    if v_signup.cancelled_at is not null then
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

-- 4. No cancel while a card is held -------------------------------------------------------------------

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
  perform onzio_private.store_signup_receipt(p_club_id, p_operation_id, 'cancel_signup', v_result);
  return v_result;
end;
$$;

notify pgrst, 'reload schema';
