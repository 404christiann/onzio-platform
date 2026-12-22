-- Sign-ups list: a minor is never counted as signed by an email match.
--
-- One parent email can cover several children. onzio.signup_list matched a standalone waiver signature to
-- every signup with the same email, so a child could show as signed when the parent had signed for a
-- sibling only. Email matches now apply to adult signups only; a minor needs a signature made for that
-- signup. Columns, column order, options (security_invoker) and grants are unchanged: create or replace
-- keeps the grants, and no table, row or function is touched.
--
-- ROLLBACK NOTES: re-run the "create view onzio.signup_list" statement from
-- 20261219120000_signups_rpcs_and_views.sql as "create or replace view", then
-- notify pgrst, 'reload schema'. No data changes either way.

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

notify pgrst, 'reload schema';
