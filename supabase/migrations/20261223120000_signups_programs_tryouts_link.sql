-- Sign-ups: programs and tryouts link to the new sign-up forms (P10-1).
--
-- 1. Stops if any program or tryout still links to an old registration form.
-- 2. onzio.programs.registration_form_id and onzio.tryouts.registration_form_id reference onzio.forms
--    instead of onzio.registration_forms. Same column names, same (club_id, id) key, same on delete
--    restrict, same partial indexes.
-- 3. New onzio_private.form_accepting and its onzio.form_accepting wrapper (service role only): the rule
--    of registration_form_accepting for the new forms. A form nobody links to accepts; a linked form
--    accepts only while a program or tryout using it does.
-- 4. onzio_private.submit_signup raises FORM_NOT_OPEN when form_accepting is false. Copied from
--    20261219120000_signups_rpcs_and_views.sql; nothing else changes.
-- 5. New onzio_private.apply_connect_account_event and its onzio wrapper (service role only): a copy of
--    apply_registration_connect_event under a neutral name. The old one stays until the old
--    registration code is gone.
-- 6. Drops five functions that no app code calls, and the four helpers only they used.
-- 7. onzio_private.purge_archived_club deletes tryouts, program photos and programs before onzio.forms.
--    The new foreign keys would otherwise block the purge of a club with a linked form.
--
-- Safe while the previous app version runs: every function it calls is still here, no row is written,
-- and both columns are empty (step 1), so none of its reads change. It can no longer link an old
-- registration form to a program or tryout; that save is refused by the foreign key.
--
-- ROLLBACK NOTES (deploy the previous app version first):
--   1. update onzio.programs and onzio.tryouts set registration_form_id = null where it is not null
--      (links made to new forms are lost; the forms and their sign-ups stay).
--   2. Drop constraints programs_registration_form_tenant_fkey and tryouts_registration_form_tenant_fkey
--      and add them again as in 20260821002508_link_registration_forms_to_programs_tryouts.sql.
--   3. Re-run onzio_private.submit_signup from 20261219120000_signups_rpcs_and_views.sql and
--      onzio_private.purge_archived_club from 20261218120000_signups_expand_schema.sql.
--   4. Drop onzio.form_accepting, onzio_private.form_accepting, onzio.apply_connect_account_event and
--      onzio_private.apply_connect_account_event.
--   5. Only if they are wanted again: the dropped functions, from
--      20261110180000_programs_tryouts_sign_up_state.sql (is_sign_up_link from
--      20261127120000_link_destination_normalizer.sql).
--   6. notify pgrst, 'reload schema'.

-- 1. Guard ------------------------------------------------------------------------------------------

do $guard$
begin
  if exists (select 1 from onzio.programs where registration_form_id is not null)
     or exists (select 1 from onzio.tryouts where registration_form_id is not null) then
    raise exception 'PROGRAM_OR_TRYOUT_FORM_STILL_LINKED'
      using hint = 'Clear registration_form_id on onzio.programs and onzio.tryouts first.';
  end if;
end
$guard$;

-- 2. Foreign keys -----------------------------------------------------------------------------------

alter table onzio.programs
  drop constraint programs_registration_form_tenant_fkey,
  add constraint programs_registration_form_tenant_fkey
    foreign key (club_id, registration_form_id)
    references onzio.forms(club_id, id)
    on delete restrict;

alter table onzio.tryouts
  drop constraint tryouts_registration_form_tenant_fkey,
  add constraint tryouts_registration_form_tenant_fkey
    foreign key (club_id, registration_form_id)
    references onzio.forms(club_id, id)
    on delete restrict;

-- 3. Does a form take sign-ups right now ------------------------------------------------------------

create function onzio_private.form_accepting(p_club_id uuid, p_form_id uuid) returns boolean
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
revoke all on function onzio_private.form_accepting(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function onzio_private.form_accepting(uuid, uuid) to service_role;

-- For the public form page, so it says sign-ups are closed before anyone fills the form in.
create function onzio.form_accepting(p_club_id uuid, p_form_id uuid) returns boolean
language sql
stable
security invoker
set search_path = ''
as $$
  select onzio_private.form_accepting(p_club_id, p_form_id)
$$;
revoke all on function onzio.form_accepting(uuid, uuid) from public, anon, authenticated;
grant execute on function onzio.form_accepting(uuid, uuid) to service_role;

-- 4. Submission -------------------------------------------------------------------------------------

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
  -- A form linked to programs or tryouts closes with them.
  if not onzio_private.form_accepting(p_club_id, p_form_id) then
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

-- 5. Stripe account updates under a neutral name ----------------------------------------------------

create function onzio_private.apply_connect_account_event(
  p_event_id text,
  p_event_type text,
  p_stripe_created_at timestamptz,
  p_environment text,
  p_club_id uuid,
  p_stripe_account_id text,
  p_charges_enabled boolean,
  p_details_submitted boolean,
  p_payouts_enabled boolean,
  p_payload_digest text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  claimed_event_id text;
begin
  if coalesce(auth.jwt() ->> 'role', '') <> 'service_role' then
    raise exception 'service role required' using errcode = '42501';
  end if;
  if p_environment not in ('test', 'production')
    or p_event_type <> 'account.updated'
    or p_event_id !~ '^evt_[A-Za-z0-9]+$'
    or p_stripe_account_id !~ '^acct_[A-Za-z0-9]+$'
    or p_payload_digest !~ '^[0-9a-f]{64}$'
  then
    raise exception using errcode = '22023', message = 'INVALID_CONNECT_EVENT';
  end if;
  insert into onzio.stripe_events (
    id, club_id, environment, event_type, stripe_created_at,
    outcome, payload_digest
  ) values (
    p_event_id, p_club_id, p_environment, p_event_type, p_stripe_created_at,
    'received', p_payload_digest
  ) on conflict (id) do nothing
  returning id into claimed_event_id;
  if claimed_event_id is null then
    return jsonb_build_object('action', 'rejected', 'code', 'DUPLICATE_EVENT');
  end if;

  perform 1
  from onzio.club_stripe_connect
  where club_id = p_club_id
    and stripe_account_id = p_stripe_account_id
    and environment = p_environment
  for update;
  if not found then
    update onzio.stripe_events
    set outcome = 'rejected', rejection_code = 'CONNECT_ACCOUNT_MISMATCH'
    where id = p_event_id;
    return jsonb_build_object(
      'action', 'rejected', 'code', 'CONNECT_ACCOUNT_MISMATCH'
    );
  end if;

  update onzio.club_stripe_connect
  set
    charges_enabled = p_charges_enabled,
    details_submitted = p_details_submitted,
    payouts_enabled = p_payouts_enabled,
    updated_at = now()
  where club_id = p_club_id;
  update onzio.stripe_events
  set outcome = 'applied', applied_at = now()
  where id = p_event_id;
  return jsonb_build_object('action', 'applied', 'clubId', p_club_id);
end;
$$;

create function onzio.apply_connect_account_event(
  p_event_id text, p_event_type text, p_stripe_created_at timestamptz,
  p_environment text, p_club_id uuid, p_stripe_account_id text,
  p_charges_enabled boolean, p_details_submitted boolean,
  p_payouts_enabled boolean, p_payload_digest text
)
returns jsonb language sql security invoker
set search_path = ''
as $$
  select onzio_private.apply_connect_account_event(
    p_event_id, p_event_type, p_stripe_created_at, p_environment, p_club_id,
    p_stripe_account_id, p_charges_enabled, p_details_submitted,
    p_payouts_enabled, p_payload_digest
  );
$$;

revoke all on function onzio_private.apply_connect_account_event(
  text, text, timestamptz, text, uuid, text, boolean, boolean, boolean, text
) from public, anon, authenticated, service_role;
grant execute on function onzio_private.apply_connect_account_event(
  text, text, timestamptz, text, uuid, text, boolean, boolean, boolean, text
) to service_role;
revoke all on function onzio.apply_connect_account_event(
  text, text, timestamptz, text, uuid, text, boolean, boolean, boolean, text
) from public, anon, authenticated;
grant execute on function onzio.apply_connect_account_event(
  text, text, timestamptz, text, uuid, text, boolean, boolean, boolean, text
) to service_role;

-- 6. Unused functions -------------------------------------------------------------------------------
-- No cascade: an unknown dependency stops the migration. onzio_private.sign_up_settings_receipts stays;
-- the purge test and older notes name it, and it holds no rows without these functions.

drop function onzio.save_tryout(uuid, jsonb);
drop function onzio.save_program_sign_up(uuid, jsonb);
drop function onzio.copy_program(uuid, jsonb);
drop function onzio.copy_tryout(uuid, jsonb);
drop function onzio.delete_tryout(uuid, jsonb);
drop function onzio_private.assert_form_free(uuid, uuid, uuid, uuid);
drop function onzio_private.sign_up_settings_begin(uuid, jsonb, text[]);
drop function onzio_private.sign_up_settings_finish(uuid, uuid, text, jsonb);
drop function onzio_private.is_sign_up_link(text);

-- 7. Archived-club hard purge: copied from 20261218120000_signups_expand_schema.sql unchanged except
-- that onzio.tryouts, onzio.program_media and onzio.programs come before onzio.forms. Keep this section
-- last: tests/database/purge-archived-club.test.ts applies it from here to the end.

create or replace function onzio_private.purge_archived_club(
  p_club_id uuid,
  p_export_id text,
  p_confirmation text,
  p_actor_id uuid
) returns jsonb
language plpgsql
security definer
set search_path = ''
set lock_timeout = '5s'
as $$
declare
  -- Children before parents: every foreign key into a table here from
  -- another club table comes from a table listed earlier.
  v_order constant text[] := array[
    -- SIGNUPS P1 record and settings tables, children before parents. The circular
    -- references are cleared before this list runs.
    'onzio.signup_payment_events',
    'onzio.signup_payment_attempts',
    'onzio.signup_payments',
    'onzio.waiver_signatures',
    'onzio.waiver_requests',
    'onzio.signups',
    'onzio.form_waivers',
    'onzio.waiver_versions',
    'onzio.waivers',
    'onzio.form_payment_methods',
    'onzio.club_payment_methods',
    'onzio.form_prices',
    'onzio.form_fields',
    -- Programs and tryouts reference onzio.forms, so they go before it.
    'onzio.tryouts',
    'onzio.program_media',
    'onzio.programs',
    'onzio.forms',
    'onzio_private.payment_provider_events',
    'onzio_private.signup_action_receipts',
    -- TELEMETRY-02 rollups hold no visitor data and nothing references them.
    'onzio.page_daily_totals',
    'onzio.page_daily_breakdowns',
    'onzio.sponsor_daily_rollups',
    -- TELEMETRY-01 raw page events. Nothing references them.
    'onzio.page_events',
    -- Cinematic (cinematic@2) template tables, children before their parents. Nothing else references them.
    'onzio.cinematic_injury_entries',
    'onzio.cinematic_injury_report_content',
    'onzio.cinematic_partners',
    'onzio.cinematic_partners_content',
    'onzio.cinematic_ticket_page_images',
    'onzio.cinematic_ticket_pages',
    'onzio.cinematic_chick_fil_a_content',
    'onzio.cinematic_contact_content',
    'onzio.cinematic_news_articles',
    'onzio.cinematic_policy_content',
    'onzio.cinematic_robinson_content',
    'onzio.cinematic_shop_content',
    'onzio.cinematic_stadium_content',
    'onzio.cinematic_tickets_content',
    'onzio.homepage_revamp_content',
    'onzio.player_match_stats',
    'onzio.goalkeeper_match_stats',
    'onzio.player_season_adjustments',
    'onzio.goalkeeper_season_adjustments',
    'onzio.player_season_stats',
    'onzio.goalkeeper_season_stats',
    'onzio.player_photos',
    'onzio.registrations',
    'onzio.registration_price_options',
    'onzio.registration_form_fields',
    'onzio.registration_forms',
    'onzio.club_stripe_connect',
    'onzio.matches',
    'onzio.league_standings',
    'onzio.league_standings_settings',
    'onzio.players',
    'onzio.staff',
    'onzio.seasons',
    'onzio.homepage_slideshow_photos',
    'onzio.homepage_slideshow_settings',
    'onzio.homepage_hero_content',
    'onzio.homepage_story_section',
    'onzio.behind_the_rose_section',
    'onzio.about_page_content',
    'onzio.club_logo_page_content',
    'onzio.contact_profile',
    'onzio.contact_page_content',
    'onzio.programs_page_content',
    'onzio.tryouts_page_content',
    'onzio.shop_kit_photos',
    'onzio.shop_carousel_photos',
    'onzio.shop_kit_section',
    'onzio.shop_purchase_details',
    'onzio.site_sponsor_logos',
    'onzio.site_social_links',
    'onzio.site_branding',
    'onzio.club_identity',
    'onzio.presentation_state',
    'onzio.presentation_publications',
    'onzio.presentation_documents',
    'onzio.media_cleanup_queue',
    'onzio.media_assets',
    'onzio.club_subscriptions',
    'onzio.club_members',
    'onzio.club_domains'
  ];
  -- Ledgers that outlive the club: the club delete nulls the first two;
  -- club_exports has no foreign key.
  v_ledgers constant text[] := array[
    'onzio.audit_events',
    'onzio.stripe_events',
    'onzio.club_exports'
  ];

  v_club record;
  v_export record;
  v_tables text[];
  v_tbl text;
  v_n bigint;
  v_deleted jsonb := '{}'::jsonb;
  v_before jsonb := '{}'::jsonb;
  v_after jsonb := '{}'::jsonb;
  v_audit_id bigint;
begin
  if p_club_id is null or p_export_id is null or p_confirmation is null
     or p_actor_id is null then
    raise exception 'INVALID_OPERATOR_INPUT';
  end if;

  select c.id, c.slug, c.lifecycle
  into v_club
  from onzio.clubs c
  where c.id = p_club_id
  for update;

  if not found then
    if exists (
      select 1 from onzio.club_exports e
      where e.id = p_export_id
        and e.club_id = p_club_id
        and e.club_slug = p_confirmation
        and e.status = 'purged'
    ) then
      return jsonb_build_object(
        'status', 'already_purged',
        'club_id', p_club_id,
        'club_slug', p_confirmation
      );
    end if;
    raise exception 'CLUB_NOT_FOUND';
  end if;

  if p_confirmation <> v_club.slug then
    raise exception 'CONFIRMATION_MISMATCH';
  end if;
  if v_club.lifecycle <> 'archived' then
    raise exception 'CLUB_NOT_ARCHIVED';
  end if;

  -- Every table that holds club rows, in a fixed order for the locks.
  select array_agg(format('%I.%I', c.table_schema, c.table_name)
                   order by c.table_schema, c.table_name)
  into v_tables
  from information_schema.columns c
  join information_schema.tables t
    on t.table_schema = c.table_schema and t.table_name = c.table_name
  where c.column_name = 'club_id'
    and t.table_type = 'BASE TABLE'
    and c.table_schema in ('onzio', 'onzio_private', 'public');

  execute 'lock table onzio.clubs, ' || array_to_string(v_tables, ', ')
    || ' in share row exclusive mode';

  -- Checks on other tables run after the locks, so nothing they read can
  -- change before the deletes.
  if exists (
    select 1 from onzio.club_domains d where d.club_id = p_club_id and d.active
  ) then
    raise exception 'PURGE_BLOCKED' using detail = 'a domain is still active';
  end if;
  if exists (
    select 1 from onzio.club_subscriptions s
    where s.club_id = p_club_id
      and s.stripe_subscription_id is not null
      and coalesce(s.status, '') not in ('canceled', 'incomplete_expired')
  ) then
    raise exception 'PURGE_BLOCKED'
      using detail = 'cancel the Stripe subscription first';
  end if;
  if exists (
    select 1 from onzio.club_stripe_connect sc
    where sc.club_id = p_club_id and sc.charges_enabled
  ) then
    raise exception 'PURGE_BLOCKED'
      using detail = 'the Stripe Connect account can still take payments';
  end if;

  select e.id, e.checksum_sha256
  into v_export
  from onzio.club_exports e
  where e.id = p_export_id
    and e.club_id = p_club_id
    and e.club_slug = v_club.slug
    and e.status = 'verified'
  for update;
  if not found then
    raise exception 'EXPORT_REQUIRED';
  end if;

  select count(*) into v_n from onzio.clubs where id <> p_club_id;
  v_before := jsonb_build_object('onzio.clubs', v_n);
  foreach v_tbl in array v_tables loop
    execute format('select count(*) from %s where club_id <> $1', v_tbl)
      into v_n using p_club_id;
    v_before := v_before || jsonb_build_object(v_tbl, v_n);
  end loop;

  -- Sign-up records refuse deletes outside the purge. Transaction-local:
  -- it ends with this transaction, commit or rollback.
  perform set_config('onzio.purging', 'true', true);

  -- Break the two circular references before their targets are deleted.
  update onzio.signup_payments
  set paid_attempt_id = null
  where club_id = p_club_id and paid_attempt_id is not null;
  update onzio.waivers
  set current_version_id = null
  where club_id = p_club_id and current_version_id is not null;

  -- Presentation history refuses deletes by design. Lifted for this
  -- transaction only; the lock above keeps other sessions out meanwhile,
  -- and a rollback restores the triggers with everything else.
  alter table onzio.presentation_documents
    disable trigger presentation_documents_immutable;
  alter table onzio.presentation_publications
    disable trigger presentation_publications_immutable;

  foreach v_tbl in array v_order loop
    execute format('delete from %s where club_id = $1', v_tbl::regclass)
      using p_club_id;
    get diagnostics v_n = row_count;
    v_deleted := v_deleted || jsonb_build_object(v_tbl, v_n);
  end loop;

  alter table onzio.presentation_documents
    enable trigger presentation_documents_immutable;
  alter table onzio.presentation_publications
    enable trigger presentation_publications_immutable;

  -- Fail closed on a club table this function does not know about. The
  -- onzio_private tables cascade with the club; count them for the record.
  foreach v_tbl in array v_tables loop
    continue when v_tbl = any (v_order) or v_tbl = any (v_ledgers);
    execute format('select count(*) from %s where club_id = $1', v_tbl)
      into v_n using p_club_id;
    if v_tbl like 'onzio_private.%' then
      v_deleted := v_deleted || jsonb_build_object(v_tbl, v_n);
    elsif v_n > 0 then
      raise exception 'PURGE_UNKNOWN_CLUB_TABLE'
        using detail = format('%s still holds %s rows for the club', v_tbl, v_n);
    end if;
  end loop;

  delete from onzio.clubs where id = p_club_id and lifecycle = 'archived';
  get diagnostics v_n = row_count;
  if v_n <> 1 then
    raise exception 'PURGE_INCOMPLETE' using detail = 'club row not deleted';
  end if;
  v_deleted := v_deleted || jsonb_build_object('onzio.clubs', v_n);

  select count(*) into v_n from onzio.clubs where id <> p_club_id;
  v_after := jsonb_build_object('onzio.clubs', v_n);
  foreach v_tbl in array v_tables loop
    execute format('select count(*) from %s where club_id = $1', v_tbl)
      into v_n using p_club_id;
    if v_n > 0 and v_tbl <> 'onzio.club_exports' then
      raise exception 'PURGE_INCOMPLETE'
        using detail = format('%s still holds %s rows for the club', v_tbl, v_n);
    end if;
    execute format('select count(*) from %s where club_id <> $1', v_tbl)
      into v_n using p_club_id;
    v_after := v_after || jsonb_build_object(v_tbl, v_n);
  end loop;
  if v_after <> v_before then
    raise exception 'PURGE_OTHER_CLUB_CHANGED'
      using detail = format('before %s after %s', v_before, v_after);
  end if;

  update onzio.club_exports
  set status = 'purged', purged_at = now()
  where id = v_export.id;

  insert into onzio.audit_events (
    club_id, actor_user_id, actor_type, operation, resource_type, resource_id,
    payload
  ) values (
    null, p_actor_id, 'operator', 'hard_purge', 'purged_club',
    p_club_id::text,
    jsonb_build_object(
      'club_slug', v_club.slug,
      'export_id', v_export.id,
      'export_checksum', v_export.checksum_sha256,
      'storage', 'pending',
      'rows_deleted', v_deleted
    )
  ) returning id into v_audit_id;

  return jsonb_build_object(
    'status', 'purged',
    'club_id', p_club_id,
    'club_slug', v_club.slug,
    'audit_event_id', v_audit_id,
    'rows_deleted', v_deleted
  );
end;
$$;

revoke all on function onzio_private.purge_archived_club(uuid, text, text, uuid)
  from public, anon, authenticated, service_role;
grant execute on function onzio_private.purge_archived_club(uuid, text, text, uuid)
  to service_role;

notify pgrst, 'reload schema';
