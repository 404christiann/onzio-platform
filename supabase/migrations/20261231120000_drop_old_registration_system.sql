-- SIGNUPS P10-3: drop the old registration system's tables and functions. Sign-ups (onzio.forms and
-- its tables) replaced them; P10-1 moved every link and P10-2 removed every caller.
--
-- WHAT IT DOES
--   1. Stops with OLD_REGISTRATION_DATA_PRESENT if any of the four old tables holds a row, or if a
--      program or tryout link still points at them. Nothing is deleted to make it pass.
--   2. Recreates onzio_private.purge_archived_club without the four tables. The body is otherwise the
--      one from 20261223120000_signups_programs_tryouts_link.sql, unchanged.
--   3. Drops registrations, registration_price_options, registration_form_fields and
--      registration_forms, with their triggers, policies, indexes and grants, then the 23 functions
--      only they used.
--   No CASCADE anywhere: an object this file does not know about makes it fail, and it rolls back whole.
--
-- KEPT ON PURPOSE: programs/tryouts.registration_form_id (now links to onzio.forms), the
-- programs.registration_* copy columns, tryouts.registration_href, club_stripe_connect and its member
-- read policy (which names the 'registrations' feature, not the table), stripe_events,
-- apply_connect_account_event, form_accepting and onzio_private.sign_up_settings_receipts.
--
-- ORDER: apply only while the live site runs a build that includes P10-2, which calls none of this.
--
-- ROLLBACK (nothing runs automatically)
--   The tables are empty when this runs, so there is no data to restore. To bring the objects back, use
--   the schema dump taken just before applying, or replay their definitions in a new migration from
--   20260820041635 (skip its club_stripe_connect parts, which still exist), 20260820171545,
--   20260820224337, 20260821072452, 20260827001051 and, from 20261110180000, only
--   registration_form_accepting and refuse_sign_up_for_closed_form. Then restore the purge function
--   from 20261223120000. Do not point the site back at a build older than P10-2 without doing that first.

do $guard$
declare
  v_table text;
  v_found boolean;
begin
  -- Give up rather than queue behind live traffic. The locks are held to the end of the migration, so no
  -- row can arrive between this check and the drop. The drops below also lock onzio.clubs, which these
  -- tables reference and every request reads: apply at a quiet time. A timeout rolls everything back.
  perform set_config('lock_timeout', '5s', true);
  lock table onzio.registrations, onzio.registration_price_options, onzio.registration_form_fields,
    onzio.registration_forms in access exclusive mode;

  foreach v_table in array array[
    'onzio.registrations', 'onzio.registration_price_options',
    'onzio.registration_form_fields', 'onzio.registration_forms'
  ] loop
    execute format('select exists (select 1 from %s)', v_table) into v_found;
    if v_found then
      raise exception 'OLD_REGISTRATION_DATA_PRESENT'
        using detail = format('%s still holds rows', v_table),
              hint = 'Export or settle them first. This migration never deletes data.';
    end if;
  end loop;
  if exists (
    select 1 from pg_catalog.pg_constraint
    where contype = 'f'
      and confrelid = 'onzio.registration_forms'::regclass
      and conrelid in ('onzio.programs'::regclass, 'onzio.tryouts'::regclass)
  ) then
    raise exception 'OLD_REGISTRATION_DATA_PRESENT'
      using detail = 'programs or tryouts still link to onzio.registration_forms';
  end if;
end;
$guard$;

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

-- Children before parents. Triggers, policies and indexes go with their table.
drop table onzio.registrations;
drop table onzio.registration_price_options;
drop table onzio.registration_form_fields;
drop table onzio.registration_forms;

-- The public wrappers, then the private functions they called.
drop function onzio.attach_registration_checkout(uuid, uuid, text, timestamptz);
drop function onzio.mark_free_registration_paid(uuid, uuid);
drop function onzio.expire_registration(uuid, uuid);
drop function onzio.registration_form_accepting(uuid, uuid);
drop function onzio.apply_registration_checkout_event(text, text, timestamptz, text, uuid, uuid, text, text, integer, text);
drop function onzio.apply_registration_refund_event(text, text, timestamptz, text, uuid, uuid, text, integer, text);
drop function onzio.apply_registration_connect_event(text, text, timestamptz, text, uuid, text, boolean, boolean, boolean, text);
drop function onzio.create_pending_registration(uuid, uuid, jsonb, text, text, uuid, timestamptz, text, text);
drop function onzio_private.attach_registration_checkout(uuid, uuid, text, timestamptz);
drop function onzio_private.mark_free_registration_paid(uuid, uuid);
drop function onzio_private.expire_registration(uuid, uuid);
drop function onzio_private.registration_form_accepting(uuid, uuid);
drop function onzio_private.apply_registration_checkout_event(text, text, timestamptz, text, uuid, uuid, text, text, integer, text);
drop function onzio_private.apply_registration_refund_event(text, text, timestamptz, text, uuid, uuid, text, integer, text);
drop function onzio_private.apply_registration_connect_event(text, text, timestamptz, text, uuid, text, boolean, boolean, boolean, text);
drop function onzio_private.create_pending_registration(uuid, uuid, jsonb, text, text, uuid, timestamptz, text, text);

-- Trigger functions and policy helpers of the dropped tables.
drop function onzio_private.recheck_open_registration_form();
drop function onzio_private.prepare_registration_form_status();
drop function onzio_private.refuse_sign_up_for_closed_form();
drop function onzio_private.assert_registration_form_publishable(uuid, uuid);
drop function onzio_private.can_read_registration_form(uuid, uuid);
drop function onzio_private.can_mutate_registration_form_definition(uuid, uuid);
drop function onzio_private.can_delete_registration_form(uuid, uuid);

notify pgrst, 'reload schema';
