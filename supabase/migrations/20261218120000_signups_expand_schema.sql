-- SIGNUPS P1 (M1a): expand-only schema for the sign-ups plan. Additive on top of
-- 20261203140000_grace_by_clock_decider.sql. No existing table, column, policy, grant or app route
-- changes; the only replaced object is onzio_private.purge_archived_club (same signature, grants and
-- wrapper), so this migration is safe to apply while the current application code is running.
--
-- Settings tables (mutable; staff edit them under RLS, every change is audited):
-- * onzio.forms, onzio.form_fields, onzio.form_prices
-- * onzio.club_payment_methods (writes: owners and admins only), onzio.form_payment_methods
-- * onzio.waivers, onzio.form_waivers
--
-- Record tables (signed or financial history; append-only or forward-only, staff may only read them,
-- every write goes through security-definer functions added in P2):
-- * onzio.waiver_versions, onzio.waiver_requests, onzio.waiver_signatures
-- * onzio.signups, onzio.signup_payments, onzio.signup_payment_attempts, onzio.signup_payment_events
--
-- Private tables (no API role but the service role):
-- * onzio_private.payment_provider_events   payment provider webhook inbox (separate from stripe_events)
-- * onzio_private.signup_action_receipts    idempotency receipts for sign-up actions
--
-- Helpers and triggers:
-- * onzio_private.is_purging()               true only inside the archived-club purge transaction
-- * append-only / no-delete / frozen-column guards on the record tables (deletes allowed only while
--   is_purging()), digest checks on waiver versions and signatures
-- * onzio_private.purge_archived_club        redefined: the new tables are purged first
--
-- Every onzio table keys rows by (club_id, id) and every reference between them is a composite
-- (club_id, ...) foreign key, so a row can never point at another club's row.
--
-- ROLLBACK NOTES (in this order; nothing here is applied automatically):
--   1. restore onzio_private.purge_archived_club to its definition in
--      20261121230000_page_telemetry_rollups.sql (create or replace with that text);
--   2. drop table onzio_private.signup_action_receipts, onzio_private.payment_provider_events;
--   3. alter table onzio.signup_payments drop constraint signup_payments_club_id_paid_attempt_id_fkey;
--      alter table onzio.waivers drop constraint waivers_club_id_current_version_id_fkey;
--   4. drop table onzio.signup_payment_events, onzio.signup_payment_attempts, onzio.signup_payments,
--        onzio.waiver_signatures, onzio.waiver_requests, onzio.signups, onzio.form_waivers,
--        onzio.waiver_versions, onzio.waivers, onzio.form_payment_methods,
--        onzio.club_payment_methods, onzio.form_prices, onzio.form_fields, onzio.forms;
--   5. drop function onzio_private.signup_records_append_only(), onzio_private.signup_records_no_delete(),
--        onzio_private.signups_frozen_columns(), onzio_private.waiver_version_digest(),
--        onzio_private.waiver_signature_matches_version(), onzio_private.is_purging();
--   6. notify pgrst, 'reload schema';

-- 0. Purge flag -------------------------------------------------------------------------------------

-- Transaction-local flag set only by onzio_private.purge_archived_club. The record-table guards let a
-- delete through only while it is set.
create or replace function onzio_private.is_purging()
returns boolean
language sql
stable
set search_path = ''
as $$
  select coalesce(current_setting('onzio.purging', true) = 'true', false);
$$;

revoke all on function onzio_private.is_purging() from public, anon;
grant execute on function onzio_private.is_purging() to authenticated, service_role;

-- 1. Settings tables --------------------------------------------------------------------------------

create table onzio.forms (
  club_id uuid not null
    constraint forms_club_id_fkey references onzio.clubs(id) on delete restrict,
  id uuid not null default gen_random_uuid(),
  slug text not null
    constraint forms_slug_check check (
      char_length(slug) between 1 and 80
      and slug ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$'
    ),
  title text not null constraint forms_title_check check (char_length(title) between 1 and 160),
  description text not null default ''
    constraint forms_description_check check (char_length(description) <= 5000),
  kind text not null default 'registration'
    constraint forms_kind_check check (kind in ('registration', 'tryout', 'camp', 'team_signup', 'custom')),
  participant_mode text not null default 'both'
    constraint forms_participant_mode_check check (participant_mode in ('minor_only', 'adult_only', 'both')),
  status text not null default 'draft'
    constraint forms_status_check check (status in ('draft', 'open', 'closed')),
  closed_at timestamptz,
  archived_at timestamptz,
  capacity integer constraint forms_capacity_check check (capacity is null or capacity >= 1),
  collect_payment boolean not null default false,
  currency text not null default 'usd' constraint forms_currency_check check (currency = 'usd'),
  revision bigint not null default 1 constraint forms_revision_check check (revision >= 1),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint forms_pkey primary key (club_id, id),
  constraint forms_club_id_slug_key unique (club_id, slug),
  constraint forms_closed_at_check check ((status = 'closed') = (closed_at is not null))
);

create table onzio.form_fields (
  club_id uuid not null
    constraint form_fields_club_id_fkey references onzio.clubs(id) on delete restrict,
  id uuid not null default gen_random_uuid(),
  form_id uuid not null,
  field_key text not null
    constraint form_fields_field_key_check check (
      char_length(field_key) between 1 and 80
      and field_key ~ '^[a-z][a-z0-9_]*$'
    ),
  label text not null constraint form_fields_label_check check (char_length(label) between 1 and 160),
  field_type text not null
    constraint form_fields_field_type_check check (
      field_type in ('name', 'email', 'phone', 'date', 'number', 'short_text', 'dropdown', 'checkbox')
    ),
  options jsonb not null default '[]'::jsonb
    constraint form_fields_options_check check (jsonb_typeof(options) = 'array'),
  required boolean not null default false,
  is_core boolean not null default false,
  participant_scope text not null default 'all'
    constraint form_fields_participant_scope_check check (participant_scope in ('all', 'minor', 'adult')),
  position integer not null default 0 constraint form_fields_position_check check (position >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint form_fields_pkey primary key (club_id, id),
  constraint form_fields_club_id_form_id_field_key_key unique (club_id, form_id, field_key),
  constraint form_fields_club_id_form_id_fkey foreign key (club_id, form_id)
    references onzio.forms(club_id, id) on delete cascade,
  constraint form_fields_options_shape_check check (
    (field_type = 'dropdown' and jsonb_array_length(options) > 0)
    or (field_type <> 'dropdown' and options = '[]'::jsonb)
  )
);

create index form_fields_form_position_idx on onzio.form_fields (club_id, form_id, position);

-- No $0 price: a free form has no price rows (collect_payment = false).
create table onzio.form_prices (
  club_id uuid not null
    constraint form_prices_club_id_fkey references onzio.clubs(id) on delete restrict,
  id uuid not null default gen_random_uuid(),
  form_id uuid not null,
  label text not null constraint form_prices_label_check check (char_length(label) between 1 and 160),
  amount_cents integer not null
    constraint form_prices_amount_cents_check check (amount_cents between 1 and 100000000),
  active boolean not null default true,
  position integer not null default 0 constraint form_prices_position_check check (position >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint form_prices_pkey primary key (club_id, id),
  constraint form_prices_club_id_form_id_fkey foreign key (club_id, form_id)
    references onzio.forms(club_id, id) on delete cascade
);

create index form_prices_form_position_idx on onzio.form_prices (club_id, form_id, position);

create table onzio.club_payment_methods (
  club_id uuid not null
    constraint club_payment_methods_club_id_fkey references onzio.clubs(id) on delete restrict,
  id uuid not null default gen_random_uuid(),
  kind text not null constraint club_payment_methods_kind_check check (kind in ('provider', 'manual')),
  provider text
    constraint club_payment_methods_provider_check check (provider in ('stripe', 'square', 'paypal')),
  label text not null
    constraint club_payment_methods_label_check check (char_length(label) between 1 and 160),
  instructions text
    constraint club_payment_methods_instructions_check check (char_length(instructions) <= 2000),
  link_url text
    constraint club_payment_methods_link_url_check check (
      link_url is null or (link_url ~ '^https://' and char_length(link_url) <= 2048)
    ),
  enabled boolean not null default true,
  position integer not null default 0
    constraint club_payment_methods_position_check check (position >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint club_payment_methods_pkey primary key (club_id, id),
  constraint club_payment_methods_kind_provider_check check ((kind = 'provider') = (provider is not null))
);

create unique index club_payment_methods_provider_key
  on onzio.club_payment_methods (club_id, provider)
  where kind = 'provider';

create table onzio.form_payment_methods (
  club_id uuid not null
    constraint form_payment_methods_club_id_fkey references onzio.clubs(id) on delete restrict,
  form_id uuid not null,
  method_id uuid not null,
  constraint form_payment_methods_pkey primary key (club_id, form_id, method_id),
  constraint form_payment_methods_club_id_form_id_fkey foreign key (club_id, form_id)
    references onzio.forms(club_id, id) on delete cascade,
  constraint form_payment_methods_club_id_method_id_fkey foreign key (club_id, method_id)
    references onzio.club_payment_methods(club_id, id) on delete cascade
);

create index form_payment_methods_method_idx on onzio.form_payment_methods (club_id, method_id);

-- current_version_id gets its foreign key once onzio.waiver_versions exists (below).
create table onzio.waivers (
  club_id uuid not null
    constraint waivers_club_id_fkey references onzio.clubs(id) on delete restrict,
  id uuid not null default gen_random_uuid(),
  title text not null constraint waivers_title_check check (char_length(title) between 1 and 160),
  current_version_id uuid,
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint waivers_pkey primary key (club_id, id)
);

create table onzio.form_waivers (
  club_id uuid not null
    constraint form_waivers_club_id_fkey references onzio.clubs(id) on delete restrict,
  form_id uuid not null,
  waiver_id uuid not null,
  position integer not null default 0 constraint form_waivers_position_check check (position >= 0),
  constraint form_waivers_pkey primary key (club_id, form_id, waiver_id),
  constraint form_waivers_club_id_form_id_fkey foreign key (club_id, form_id)
    references onzio.forms(club_id, id) on delete cascade,
  constraint form_waivers_club_id_waiver_id_fkey foreign key (club_id, waiver_id)
    references onzio.waivers(club_id, id) on delete cascade
);

create index form_waivers_waiver_idx on onzio.form_waivers (club_id, waiver_id);

-- 2. Record tables ----------------------------------------------------------------------------------

create table onzio.waiver_versions (
  club_id uuid not null
    constraint waiver_versions_club_id_fkey references onzio.clubs(id) on delete restrict,
  id uuid not null default gen_random_uuid(),
  waiver_id uuid not null,
  version_number integer not null constraint waiver_versions_version_number_check check (version_number >= 1),
  body text not null constraint waiver_versions_body_check check (char_length(body) between 1 and 50000),
  content_sha256 text not null
    constraint waiver_versions_content_sha256_check check (content_sha256 ~ '^[0-9a-f]{64}$'),
  published_by uuid,
  published_at timestamptz not null default now(),
  constraint waiver_versions_pkey primary key (club_id, id),
  constraint waiver_versions_club_id_waiver_id_version_number_key unique (club_id, waiver_id, version_number),
  constraint waiver_versions_club_id_waiver_id_fkey foreign key (club_id, waiver_id)
    references onzio.waivers(club_id, id) on delete restrict
);

alter table onzio.waivers
  add constraint waivers_club_id_current_version_id_fkey foreign key (club_id, current_version_id)
    references onzio.waiver_versions(club_id, id)
    deferrable initially deferred;

create index waivers_current_version_idx on onzio.waivers (club_id, current_version_id)
  where current_version_id is not null;

create table onzio.signups (
  club_id uuid not null
    constraint signups_club_id_fkey references onzio.clubs(id) on delete restrict,
  id uuid not null default gen_random_uuid(),
  form_id uuid not null,
  submission_id uuid not null,
  participant_type text not null
    constraint signups_participant_type_check check (participant_type in ('minor', 'adult')),
  answers jsonb not null constraint signups_answers_check check (jsonb_typeof(answers) = 'object'),
  contact_email text not null
    constraint signups_contact_email_check check (char_length(contact_email) between 3 and 320),
  contact_email_normalized text generated always as (lower(btrim(contact_email))) stored,
  price_option_id uuid,
  price_label text constraint signups_price_label_check check (char_length(price_label) between 1 and 160),
  amount_cents integer
    constraint signups_amount_cents_check check (amount_cents is null or amount_cents >= 1),
  status_token_hash text not null
    constraint signups_status_token_hash_check check (status_token_hash ~ '^[0-9a-f]{64}$'),
  spot_confirmed_at timestamptz,
  cancelled_at timestamptz,
  cancelled_by uuid,
  submitted_at timestamptz not null default now(),
  constraint signups_pkey primary key (club_id, id),
  constraint signups_status_token_hash_key unique (status_token_hash),
  constraint signups_club_id_submission_id_key unique (club_id, submission_id),
  constraint signups_club_id_form_id_fkey foreign key (club_id, form_id)
    references onzio.forms(club_id, id) on delete restrict,
  constraint signups_club_id_price_option_id_fkey foreign key (club_id, price_option_id)
    references onzio.form_prices(club_id, id) on delete restrict,
  constraint signups_price_check check (
    (price_option_id is null) = (amount_cents is null)
    and (price_option_id is null) = (price_label is null)
  ),
  constraint signups_cancelled_by_check check (cancelled_by is null or cancelled_at is not null)
);

create index signups_list_idx on onzio.signups (club_id, form_id, submitted_at desc);
create index signups_spots_idx on onzio.signups (club_id, form_id)
  where spot_confirmed_at is not null and cancelled_at is null;
create index signups_contact_email_idx on onzio.signups (club_id, contact_email_normalized);
create index signups_price_option_idx on onzio.signups (club_id, price_option_id)
  where price_option_id is not null;

-- signup_id is null for a standalone link sent to an email address only.
create table onzio.waiver_requests (
  club_id uuid not null
    constraint waiver_requests_club_id_fkey references onzio.clubs(id) on delete restrict,
  id uuid not null default gen_random_uuid(),
  waiver_id uuid not null,
  signup_id uuid,
  recipient_email text not null
    constraint waiver_requests_recipient_email_check check (char_length(recipient_email) between 3 and 320),
  recipient_email_normalized text generated always as (lower(btrim(recipient_email))) stored,
  token_hash text not null
    constraint waiver_requests_token_hash_check check (token_hash ~ '^[0-9a-f]{64}$'),
  sent_by uuid,
  sent_at timestamptz not null default now(),
  expires_at timestamptz not null,
  last_reminded_at timestamptz,
  reminder_count integer not null default 0
    constraint waiver_requests_reminder_count_check check (reminder_count >= 0),
  revoked_at timestamptz,
  constraint waiver_requests_pkey primary key (club_id, id),
  constraint waiver_requests_token_hash_key unique (token_hash),
  constraint waiver_requests_club_id_waiver_id_fkey foreign key (club_id, waiver_id)
    references onzio.waivers(club_id, id) on delete restrict,
  constraint waiver_requests_club_id_signup_id_fkey foreign key (club_id, signup_id)
    references onzio.signups(club_id, id) on delete restrict,
  constraint waiver_requests_expires_at_check check (expires_at > sent_at)
);

create index waiver_requests_waiver_idx on onzio.waiver_requests (club_id, waiver_id, recipient_email_normalized);
create index waiver_requests_signup_idx on onzio.waiver_requests (club_id, signup_id)
  where signup_id is not null;

create table onzio.waiver_signatures (
  club_id uuid not null
    constraint waiver_signatures_club_id_fkey references onzio.clubs(id) on delete restrict,
  id uuid not null default gen_random_uuid(),
  waiver_id uuid not null,
  waiver_version_id uuid not null,
  content_sha256 text not null
    constraint waiver_signatures_content_sha256_check check (content_sha256 ~ '^[0-9a-f]{64}$'),
  signer_email text not null
    constraint waiver_signatures_signer_email_check check (char_length(signer_email) between 3 and 320),
  signer_email_normalized text generated always as (lower(btrim(signer_email))) stored,
  typed_name text not null
    constraint waiver_signatures_typed_name_check check (char_length(btrim(typed_name)) between 2 and 160),
  signed_for_name text
    constraint waiver_signatures_signed_for_name_check check (char_length(signed_for_name) <= 160),
  signup_id uuid,
  request_id uuid,
  signed_at timestamptz not null default now(),
  constraint waiver_signatures_pkey primary key (club_id, id),
  constraint waiver_signatures_club_id_waiver_id_fkey foreign key (club_id, waiver_id)
    references onzio.waivers(club_id, id) on delete restrict,
  constraint waiver_signatures_club_id_waiver_version_id_fkey foreign key (club_id, waiver_version_id)
    references onzio.waiver_versions(club_id, id) on delete restrict,
  constraint waiver_signatures_club_id_signup_id_fkey foreign key (club_id, signup_id)
    references onzio.signups(club_id, id) on delete restrict,
  constraint waiver_signatures_club_id_request_id_fkey foreign key (club_id, request_id)
    references onzio.waiver_requests(club_id, id) on delete restrict
);

create index waiver_signatures_signer_idx
  on onzio.waiver_signatures (club_id, waiver_id, signer_email_normalized);
create index waiver_signatures_version_idx on onzio.waiver_signatures (club_id, waiver_version_id);
create index waiver_signatures_signup_idx on onzio.waiver_signatures (club_id, signup_id)
  where signup_id is not null;
create index waiver_signatures_request_idx on onzio.waiver_signatures (club_id, request_id)
  where request_id is not null;

-- One signup has many payment rows (deposit, balance, staff-waived, ...). paid_attempt_id gets its
-- foreign key once onzio.signup_payment_attempts exists (below).
create table onzio.signup_payments (
  club_id uuid not null
    constraint signup_payments_club_id_fkey references onzio.clubs(id) on delete restrict,
  id uuid not null default gen_random_uuid(),
  signup_id uuid not null,
  amount_cents integer not null constraint signup_payments_amount_cents_check check (amount_cents >= 1),
  currency text not null default 'usd' constraint signup_payments_currency_check check (currency = 'usd'),
  status text not null default 'unpaid'
    constraint signup_payments_status_check check (status in ('unpaid', 'paid', 'refunded', 'waived')),
  method_id uuid,
  method_kind text
    constraint signup_payments_method_kind_check check (method_kind in ('provider', 'manual')),
  provider text
    constraint signup_payments_provider_check check (provider in ('stripe', 'square', 'paypal', 'manual')),
  provider_payment_id text,
  paid_attempt_id uuid,
  amount_refunded_cents integer not null default 0,
  confirmed_by uuid,
  confirmed_at timestamptz,
  confirmed_via text
    constraint signup_payments_confirmed_via_check check (confirmed_via in ('provider_event', 'staff')),
  created_at timestamptz not null default now(),
  constraint signup_payments_pkey primary key (club_id, id),
  constraint signup_payments_club_id_signup_id_fkey foreign key (club_id, signup_id)
    references onzio.signups(club_id, id) on delete restrict,
  constraint signup_payments_club_id_method_id_fkey foreign key (club_id, method_id)
    references onzio.club_payment_methods(club_id, id) on delete restrict,
  constraint signup_payments_amount_refunded_cents_check
    check (amount_refunded_cents between 0 and amount_cents),
  constraint signup_payments_confirmed_check
    check ((status in ('paid', 'refunded', 'waived')) = (confirmed_at is not null))
);

create unique index signup_payments_provider_payment_key
  on onzio.signup_payments (provider, provider_payment_id)
  where provider_payment_id is not null;
create index signup_payments_signup_idx on onzio.signup_payments (club_id, signup_id);
create index signup_payments_method_idx on onzio.signup_payments (club_id, method_id)
  where method_id is not null;

create table onzio.signup_payment_attempts (
  club_id uuid not null
    constraint signup_payment_attempts_club_id_fkey references onzio.clubs(id) on delete restrict,
  id uuid not null default gen_random_uuid(),
  payment_id uuid not null,
  provider text not null
    constraint signup_payment_attempts_provider_check check (provider in ('stripe', 'square', 'paypal')),
  environment text not null
    constraint signup_payment_attempts_environment_check check (environment in ('test', 'production')),
  provider_checkout_id text not null
    constraint signup_payment_attempts_provider_checkout_id_check
      check (char_length(provider_checkout_id) between 1 and 255),
  provider_payment_intent_id text
    constraint signup_payment_attempts_provider_payment_intent_id_check
      check (char_length(provider_payment_intent_id) between 1 and 255),
  capture_mode text not null default 'automatic'
    constraint signup_payment_attempts_capture_mode_check check (capture_mode in ('automatic', 'manual')),
  capture_before timestamptz,
  expires_at timestamptz not null,
  outcome text not null default 'open'
    constraint signup_payment_attempts_outcome_check check (
      outcome in (
        'open', 'authorized', 'capturing', 'captured', 'cancelled', 'expired',
        'duplicate_cancelled', 'duplicate_paid'
      )
    ),
  created_at timestamptz not null default now(),
  constraint signup_payment_attempts_pkey primary key (club_id, id),
  constraint signup_payment_attempts_provider_provider_checkout_id_key unique (provider, provider_checkout_id),
  constraint signup_payment_attempts_club_id_payment_id_fkey foreign key (club_id, payment_id)
    references onzio.signup_payments(club_id, id) on delete restrict
);

create unique index signup_payment_attempts_payment_intent_key
  on onzio.signup_payment_attempts (provider, provider_payment_intent_id)
  where provider_payment_intent_id is not null;
create index signup_payment_attempts_payment_idx on onzio.signup_payment_attempts (club_id, payment_id);
-- Spot holds: attempts whose money is authorized or being captured.
create index signup_payment_attempts_holds_idx on onzio.signup_payment_attempts (club_id, payment_id)
  where outcome in ('authorized', 'capturing');

alter table onzio.signup_payments
  add constraint signup_payments_club_id_paid_attempt_id_fkey foreign key (club_id, paid_attempt_id)
    references onzio.signup_payment_attempts(club_id, id)
    deferrable initially deferred;

create index signup_payments_paid_attempt_idx on onzio.signup_payments (club_id, paid_attempt_id)
  where paid_attempt_id is not null;

create table onzio.signup_payment_events (
  club_id uuid not null
    constraint signup_payment_events_club_id_fkey references onzio.clubs(id) on delete restrict,
  id bigint generated always as identity,
  payment_id uuid not null,
  from_status text
    constraint signup_payment_events_from_status_check
      check (from_status in ('unpaid', 'paid', 'refunded', 'waived')),
  to_status text not null
    constraint signup_payment_events_to_status_check
      check (to_status in ('unpaid', 'paid', 'refunded', 'waived')),
  amount_cents integer,
  actor_type text not null
    constraint signup_payment_events_actor_type_check check (actor_type in ('user', 'provider', 'system')),
  actor_user_id uuid,
  provider_event_id text,
  reason text constraint signup_payment_events_reason_check check (reason is null or char_length(reason) <= 500),
  created_at timestamptz not null default now(),
  constraint signup_payment_events_pkey primary key (club_id, id),
  constraint signup_payment_events_club_id_payment_id_fkey foreign key (club_id, payment_id)
    references onzio.signup_payments(club_id, id) on delete restrict
);

create index signup_payment_events_payment_idx
  on onzio.signup_payment_events (club_id, payment_id, created_at);

-- 3. Private tables ---------------------------------------------------------------------------------

create table onzio_private.payment_provider_events (
  provider text not null
    constraint payment_provider_events_provider_check check (provider in ('stripe', 'square', 'paypal')),
  event_id text not null
    constraint payment_provider_events_event_id_check check (char_length(event_id) between 1 and 255),
  club_id uuid
    constraint payment_provider_events_club_id_fkey references onzio.clubs(id) on delete restrict,
  environment text not null
    constraint payment_provider_events_environment_check check (environment in ('test', 'production')),
  event_type text not null,
  occurred_at timestamptz,
  payload_digest text not null
    constraint payment_provider_events_payload_digest_check check (payload_digest ~ '^[0-9a-f]{64}$'),
  outcome text not null default 'received'
    constraint payment_provider_events_outcome_check
      check (outcome in ('received', 'applied', 'ignored', 'rejected')),
  rejection_code text,
  applied_at timestamptz,
  received_at timestamptz not null default now(),
  constraint payment_provider_events_pkey primary key (provider, event_id)
);

create index payment_provider_events_club_idx
  on onzio_private.payment_provider_events (club_id, received_at desc)
  where club_id is not null;

create table onzio_private.signup_action_receipts (
  club_id uuid not null
    constraint signup_action_receipts_club_id_fkey references onzio.clubs(id) on delete restrict,
  operation_id uuid not null,
  action text not null
    constraint signup_action_receipts_action_check check (char_length(action) between 1 and 80),
  response jsonb not null,
  created_at timestamptz not null default now(),
  constraint signup_action_receipts_pkey primary key (club_id, operation_id)
);

comment on table onzio_private.payment_provider_events is
  'SIGNUPS payment provider webhook inbox, one row per (provider, event id). Holds a payload digest, '
  'never the payload. Separate from onzio.stripe_events. Service role and security-definer functions only.';
comment on table onzio_private.signup_action_receipts is
  'SIGNUPS idempotency receipts: the stored response of each sign-up action, keyed by club and operation id.';

-- 4. Record-table guards ----------------------------------------------------------------------------

-- waiver_versions, waiver_signatures, signup_payment_events: never updated; deleted only by the
-- archived-club purge.
create or replace function onzio_private.signup_records_append_only()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' and onzio_private.is_purging() then
    return old;
  end if;
  raise exception 'SIGNUP_RECORD_APPEND_ONLY'
    using errcode = '55000',
      detail = format('%s rows are never updated or deleted', tg_table_name);
end;
$$;

-- signups, signup_payments, signup_payment_attempts: deleted only by the archived-club purge.
create or replace function onzio_private.signup_records_no_delete()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' and onzio_private.is_purging() then
    return old;
  end if;
  raise exception 'SIGNUP_RECORD_NO_DELETE'
    using errcode = '55000',
      detail = format('%s rows are never deleted', tg_table_name);
end;
$$;

-- A signup's identity, answers and price snapshot never change after insert. Only the lifecycle
-- columns (spot_confirmed_at, cancelled_at, cancelled_by) move.
create or replace function onzio_private.signups_frozen_columns()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if (
    new.club_id, new.id, new.form_id, new.submission_id, new.participant_type, new.answers,
    new.contact_email, new.price_option_id, new.price_label, new.amount_cents,
    new.status_token_hash, new.submitted_at
  ) is distinct from (
    old.club_id, old.id, old.form_id, old.submission_id, old.participant_type, old.answers,
    old.contact_email, old.price_option_id, old.price_label, old.amount_cents,
    old.status_token_hash, old.submitted_at
  ) then
    raise exception 'SIGNUP_FROZEN_COLUMN'
      using errcode = '55000',
        detail = 'a signup''s identity, answers and price snapshot never change';
  end if;
  return new;
end;
$$;

-- The stored digest must be the SHA-256 of the body as UTF-8.
create or replace function onzio_private.waiver_version_digest()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.content_sha256 is distinct from encode(sha256(convert_to(new.body, 'UTF8')), 'hex') then
    raise exception 'WAIVER_VERSION_DIGEST_MISMATCH'
      using errcode = '23514',
        detail = 'content_sha256 must be the SHA-256 of the waiver body';
  end if;
  return new;
end;
$$;

-- A signature names the version it signed: that version must belong to the signed waiver, carry the
-- same digest, and a request it answers must be for the same waiver.
create or replace function onzio_private.waiver_signature_matches_version()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_waiver_id uuid;
  v_digest text;
begin
  select version.waiver_id, version.content_sha256
  into v_waiver_id, v_digest
  from onzio.waiver_versions version
  where version.club_id = new.club_id
    and version.id = new.waiver_version_id;

  if not found then
    raise exception 'WAIVER_SIGNATURE_VERSION_NOT_FOUND' using errcode = '23503';
  end if;
  if v_waiver_id is distinct from new.waiver_id then
    raise exception 'WAIVER_SIGNATURE_VERSION_MISMATCH'
      using errcode = '23514',
        detail = 'the signed version belongs to another waiver';
  end if;
  if v_digest is distinct from new.content_sha256 then
    raise exception 'WAIVER_SIGNATURE_DIGEST_MISMATCH'
      using errcode = '23514',
        detail = 'content_sha256 must equal the signed version''s digest';
  end if;
  if new.request_id is not null and not exists (
    select 1
    from onzio.waiver_requests request
    where request.club_id = new.club_id
      and request.id = new.request_id
      and request.waiver_id = new.waiver_id
  ) then
    raise exception 'WAIVER_SIGNATURE_REQUEST_MISMATCH'
      using errcode = '23514',
        detail = 'the answered request is for another waiver';
  end if;
  return new;
end;
$$;

revoke all on function onzio_private.signup_records_append_only() from public, anon, authenticated;
revoke all on function onzio_private.signup_records_no_delete() from public, anon, authenticated;
revoke all on function onzio_private.signups_frozen_columns() from public, anon, authenticated;
revoke all on function onzio_private.waiver_version_digest() from public, anon, authenticated;
revoke all on function onzio_private.waiver_signature_matches_version() from public, anon, authenticated;

create trigger waiver_versions_append_only
  before update or delete on onzio.waiver_versions
  for each row execute function onzio_private.signup_records_append_only();
create trigger waiver_versions_no_truncate
  before truncate on onzio.waiver_versions
  for each statement execute function onzio_private.signup_records_append_only();
create trigger waiver_versions_digest
  before insert on onzio.waiver_versions
  for each row execute function onzio_private.waiver_version_digest();

create trigger waiver_signatures_append_only
  before update or delete on onzio.waiver_signatures
  for each row execute function onzio_private.signup_records_append_only();
create trigger waiver_signatures_no_truncate
  before truncate on onzio.waiver_signatures
  for each statement execute function onzio_private.signup_records_append_only();
create trigger waiver_signatures_matches_version
  before insert on onzio.waiver_signatures
  for each row execute function onzio_private.waiver_signature_matches_version();

create trigger signup_payment_events_append_only
  before update or delete on onzio.signup_payment_events
  for each row execute function onzio_private.signup_records_append_only();
create trigger signup_payment_events_no_truncate
  before truncate on onzio.signup_payment_events
  for each statement execute function onzio_private.signup_records_append_only();

create trigger signups_frozen_columns
  before update on onzio.signups
  for each row execute function onzio_private.signups_frozen_columns();
create trigger signups_no_delete
  before delete on onzio.signups
  for each row execute function onzio_private.signup_records_no_delete();
create trigger signups_no_truncate
  before truncate on onzio.signups
  for each statement execute function onzio_private.signup_records_no_delete();

create trigger signup_payments_no_delete
  before delete on onzio.signup_payments
  for each row execute function onzio_private.signup_records_no_delete();
create trigger signup_payments_no_truncate
  before truncate on onzio.signup_payments
  for each statement execute function onzio_private.signup_records_no_delete();

create trigger signup_payment_attempts_no_delete
  before delete on onzio.signup_payment_attempts
  for each row execute function onzio_private.signup_records_no_delete();
create trigger signup_payment_attempts_no_truncate
  before truncate on onzio.signup_payment_attempts
  for each statement execute function onzio_private.signup_records_no_delete();

-- 5. Settings-table updated_at and audit triggers -----------------------------------------------------

-- audit_content_mutation records the operation, table, row id and the changed field names only; no
-- field values, so no personal data reaches onzio.audit_events.
create trigger set_forms_updated_at
  before update on onzio.forms
  for each row execute function onzio_private.set_updated_at();
create trigger set_form_fields_updated_at
  before update on onzio.form_fields
  for each row execute function onzio_private.set_updated_at();
create trigger set_form_prices_updated_at
  before update on onzio.form_prices
  for each row execute function onzio_private.set_updated_at();
create trigger set_club_payment_methods_updated_at
  before update on onzio.club_payment_methods
  for each row execute function onzio_private.set_updated_at();
create trigger set_waivers_updated_at
  before update on onzio.waivers
  for each row execute function onzio_private.set_updated_at();

create trigger audit_forms
  after insert or update or delete on onzio.forms
  for each row execute function onzio_private.audit_content_mutation();
create trigger audit_form_fields
  after insert or update or delete on onzio.form_fields
  for each row execute function onzio_private.audit_content_mutation();
create trigger audit_form_prices
  after insert or update or delete on onzio.form_prices
  for each row execute function onzio_private.audit_content_mutation();
create trigger audit_club_payment_methods
  after insert or update or delete on onzio.club_payment_methods
  for each row execute function onzio_private.audit_content_mutation();
create trigger audit_form_payment_methods
  after insert or update or delete on onzio.form_payment_methods
  for each row execute function onzio_private.audit_content_mutation();
create trigger audit_waivers
  after insert or update or delete on onzio.waivers
  for each row execute function onzio_private.audit_content_mutation();
create trigger audit_form_waivers
  after insert or update or delete on onzio.form_waivers
  for each row execute function onzio_private.audit_content_mutation();

-- 6. Grants and row-level security ------------------------------------------------------------------

alter table onzio.forms enable row level security;
alter table onzio.form_fields enable row level security;
alter table onzio.form_prices enable row level security;
alter table onzio.club_payment_methods enable row level security;
alter table onzio.form_payment_methods enable row level security;
alter table onzio.waivers enable row level security;
alter table onzio.form_waivers enable row level security;
alter table onzio.waiver_versions enable row level security;
alter table onzio.waiver_requests enable row level security;
alter table onzio.waiver_signatures enable row level security;
alter table onzio.signups enable row level security;
alter table onzio.signup_payments enable row level security;
alter table onzio.signup_payment_attempts enable row level security;
alter table onzio.signup_payment_events enable row level security;
alter table onzio_private.payment_provider_events enable row level security;
alter table onzio_private.signup_action_receipts enable row level security;

-- Settings tables: club staff read and edit under RLS; the service role keeps full access.
revoke all on table onzio.forms, onzio.form_fields, onzio.form_prices, onzio.club_payment_methods,
  onzio.form_payment_methods, onzio.waivers, onzio.form_waivers
  from public, anon, authenticated;
grant select, insert, update, delete on table onzio.forms, onzio.form_fields, onzio.form_prices,
  onzio.club_payment_methods, onzio.form_payment_methods, onzio.waivers, onzio.form_waivers
  to authenticated;
grant all on table onzio.forms, onzio.form_fields, onzio.form_prices, onzio.club_payment_methods,
  onzio.form_payment_methods, onzio.waivers, onzio.form_waivers
  to service_role;

-- Record tables: club staff read only. No API role writes them; the P2 security-definer functions do.
revoke all on table onzio.waiver_versions, onzio.waiver_requests, onzio.waiver_signatures,
  onzio.signups, onzio.signup_payments, onzio.signup_payment_attempts, onzio.signup_payment_events
  from public, anon, authenticated, service_role;
grant select on table onzio.waiver_versions, onzio.waiver_requests, onzio.waiver_signatures,
  onzio.signups, onzio.signup_payments, onzio.signup_payment_attempts, onzio.signup_payment_events
  to authenticated, service_role;

-- Private tables: no browser role.
revoke all on table onzio_private.payment_provider_events, onzio_private.signup_action_receipts
  from public, anon, authenticated, service_role;
grant select, insert, update on table onzio_private.payment_provider_events to service_role;
grant select, insert on table onzio_private.signup_action_receipts to service_role;

do $$
declare
  v_table text;
begin
  -- Read: an active owner or admin of the club with a fresh session (as onzio.page_events), so staff
  -- keep read access to their sign-ups while editing is closed.
  foreach v_table in array array[
    'forms', 'form_fields', 'form_prices', 'club_payment_methods', 'form_payment_methods', 'waivers',
    'form_waivers', 'waiver_versions', 'waiver_requests', 'waiver_signatures', 'signups',
    'signup_payments', 'signup_payment_attempts', 'signup_payment_events'
  ] loop
    execute format(
      'create policy %I on onzio.%I for select to authenticated using ('
        'onzio_private.is_club_session_fresh() '
        'and onzio_private.has_club_role(club_id, array[''owner'', ''admin'']))',
      v_table || '_staff_read',
      v_table
    );
  end loop;

  -- Write (settings tables except club_payment_methods): the club content-edit decision.
  foreach v_table in array array[
    'forms', 'form_fields', 'form_prices', 'form_payment_methods', 'waivers', 'form_waivers'
  ] loop
    execute format(
      'create policy %I on onzio.%I for insert to authenticated '
        'with check (onzio_private.can_mutate_feature(club_id, ''signups''))',
      v_table || '_staff_insert', v_table
    );
    execute format(
      'create policy %I on onzio.%I for update to authenticated '
        'using (onzio_private.can_mutate_feature(club_id, ''signups'')) '
        'with check (onzio_private.can_mutate_feature(club_id, ''signups''))',
      v_table || '_staff_update', v_table
    );
    execute format(
      'create policy %I on onzio.%I for delete to authenticated '
        'using (onzio_private.can_mutate_feature(club_id, ''signups''))',
      v_table || '_staff_delete', v_table
    );
  end loop;
end
$$;

-- Payment methods decide where money goes: the content-edit decision AND an explicit owner/admin
-- role check (can_mutate_feature ignores its feature argument and checks membership only).
create policy club_payment_methods_admin_insert
on onzio.club_payment_methods
for insert
to authenticated
with check (
  onzio_private.can_mutate_feature(club_id, 'signups')
  and onzio_private.has_club_role(club_id, array['owner', 'admin'])
);

create policy club_payment_methods_admin_update
on onzio.club_payment_methods
for update
to authenticated
using (
  onzio_private.can_mutate_feature(club_id, 'signups')
  and onzio_private.has_club_role(club_id, array['owner', 'admin'])
)
with check (
  onzio_private.can_mutate_feature(club_id, 'signups')
  and onzio_private.has_club_role(club_id, array['owner', 'admin'])
);

create policy club_payment_methods_admin_delete
on onzio.club_payment_methods
for delete
to authenticated
using (
  onzio_private.can_mutate_feature(club_id, 'signups')
  and onzio_private.has_club_role(club_id, array['owner', 'admin'])
);

-- 7. Archived-club hard purge: copied from 20261121230000_page_telemetry_rollups.sql unchanged except
-- that it sets the transaction-local onzio.purging flag (so the sign-up record guards let its deletes
-- through), clears the two circular references (waivers.current_version_id and
-- signup_payments.paid_attempt_id), and the sign-up tables come first in v_order, children before
-- parents, followed by the two private sign-up tables (their club foreign keys restrict, so they do
-- not cascade with the club). Same signature, security definer, search_path, lock_timeout and grants.
-- Keep this section last: tests/database/purge-archived-club.test.ts applies it from here to the end.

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
    'onzio.tryouts',
    'onzio.program_media',
    'onzio.programs',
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
