import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Client } from "pg";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { emptyChickFilAContent } from "@/lib/chick-fil-a-content";
import { starterCinematicContactContent } from "@/lib/cinematic-contact-content";
import { cinematicHomepageStorageRecord, defaultCinematicHomepageContent } from "@/lib/cinematic-homepage-content";
import { starterCinematicInjuryReportContent } from "@/lib/cinematic-injury-report-content";
import { starterCinematicPartnersContent } from "@/lib/cinematic-partners-content";
import { starterCinematicPolicyContent } from "@/lib/cinematic-policies-content";
import { emptyRobinsonContent } from "@/lib/cinematic-robinson-content";
import { EMPTY_CINEMATIC_SHOP_CONTENT } from "@/lib/cinematic-shop-content";
import { emptyTicketPageContent } from "@/lib/cinematic-ticket-pages-content";
import { emptyStadiumContent } from "@/lib/stadium-content";
import { emptyTicketsContent } from "@/lib/tickets-content";
import { CLUB_IDS, USER_IDS } from "../fixtures/entities";
import { assertSafeTestEnvironment } from "../helpers/environment";
import { localPostgresConfig } from "../helpers/local-postgres";

// Operator hard purge (onzio.purge_archived_club): one transaction that
// deletes every row of an archived club and leaves every other club as it
// was. Each test runs in a transaction that is rolled back, and applies the
// migration inside it, so it runs whether or not the local database has it.

const MIGRATION = resolve(
  __dirname,
  "../../supabase/migrations/20261111080000_purge_archived_club.sql",
);
// Rose City (cinematic@2) redefines the function with its 15 tables; it
// must win over the main definition above.
const ROSE_CITY_MIGRATION = resolve(
  __dirname,
  "../../supabase/migrations/20261117020000_cinematic_purge_tables.sql",
);
// TELEMETRY-01 redefines it again with onzio.page_events, and TELEMETRY-02 with the three rollup
// tables first; the latest definition must win over
// both. Only the purge part of that migration is applied here: its tables
// already exist in the local database.
const TELEMETRY_MIGRATION = resolve(
  __dirname,
  "../../supabase/migrations/20261121230000_page_telemetry_rollups.sql",
);
function telemetryPurgeDefinition(): string {
  const sql = readFileSync(TELEMETRY_MIGRATION, "utf8");
  const start = sql.indexOf("create or replace function onzio_private.purge_archived_club");
  if (start < 0) throw new Error("TELEMETRY-02 migration lost its purge definition");
  return sql.slice(start);
}
// SIGNUPS P1 redefines it once more with the sign-up tables first and the
// onzio.purging flag; it is the latest definition and must win over all of the
// above. As with TELEMETRY-02, only its purge part is applied here.
const SIGNUPS_MIGRATION = resolve(
  __dirname,
  "../../supabase/migrations/20261218120000_signups_expand_schema.sql",
);
function signupsPurgeDefinition(): string {
  const sql = readFileSync(SIGNUPS_MIGRATION, "utf8");
  const start = sql.indexOf("create or replace function onzio_private.purge_archived_club");
  if (start < 0) throw new Error("SIGNUPS P1 migration lost its purge definition");
  return sql.slice(start);
}
// SIGNUPS P10-1 moves tryouts, program photos and programs ahead of onzio.forms, which they now
// reference. It is the latest definition; only its purge part is applied here.
const PROGRAMS_LINK_MIGRATION = resolve(
  __dirname,
  "../../supabase/migrations/20261223120000_signups_programs_tryouts_link.sql",
);
function programsLinkPurgeDefinition(): string {
  const sql = readFileSync(PROGRAMS_LINK_MIGRATION, "utf8");
  const start = sql.indexOf("create or replace function onzio_private.purge_archived_club");
  if (start < 0) throw new Error("SIGNUPS P10-1 migration lost its purge definition");
  return sql.slice(start);
}
const OPERATOR = USER_IDS.ownerAal2;
const LEDGERS = ["onzio.audit_events", "onzio.stripe_events", "onzio.club_exports"];
// SIGNUPS P2: private tables whose (club_id, form_id) foreign key cascades from onzio.forms, which the
// purge deletes in its ordered list, so they are empty before it counts the unlisted private tables.
const CASCADES_WITH_FORMS = ["onzio_private.form_snapshots"];

// A JSON value as a jsonb literal. Media identity lives in FK columns, not
// in the stored JSON, so assetId keys are dropped as the save functions do.
function jsonb(value: unknown): string {
  const text = JSON.stringify(value, (key, item) => (key === "assetId" ? undefined : item));
  return `$json$${text}$json$::jsonb`;
}
const HOMEPAGE = cinematicHomepageStorageRecord(defaultCinematicHomepageContent());
const NEWS = {
  category: "sponsor-partner",
  cardHeading: "Partner",
  title: "A partner joins the club",
  subtitle: "",
  coverAlt: "",
  paragraphs: ["The club announces a partner."],
  actionLabel: "",
  actionHref: "",
};

// One row in every club table for the club in purge_test.club_id: archived,
// suspended, domain inactive, no live subscription, a Connect account that
// can't take payments, and a verified export. A new club table must get a
// row here (the first test fails until it does) and a place in the
// function's delete order.
const FIXTURE = `
do $fixture$
declare
  c uuid := current_setting('purge_test.club_id')::uuid;
  owner uuid := 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
  asset uuid := gen_random_uuid();
  season uuid := gen_random_uuid();
  player uuid := gen_random_uuid();
  match uuid := gen_random_uuid();
  form uuid := gen_random_uuid();
  price uuid := gen_random_uuid();
  program uuid := gen_random_uuid();
  doc uuid := gen_random_uuid();
  digest text := repeat('d', 64);
  homepage_asset uuid := gen_random_uuid();
  su_form uuid := gen_random_uuid();
  su_price uuid := gen_random_uuid();
  su_method uuid := gen_random_uuid();
  su_waiver uuid := gen_random_uuid();
  su_version uuid := gen_random_uuid();
  su_signup uuid := gen_random_uuid();
  su_request uuid := gen_random_uuid();
  su_payment uuid := gen_random_uuid();
  su_attempt uuid := gen_random_uuid();
  su_body_digest text := encode(sha256(convert_to('Waiver body', 'UTF8')), 'hex');
  su_key text := replace(c::text, '-', '');
begin
  insert into onzio.clubs (id, slug, name, lifecycle, public_access, tier, archived_at)
  values (c, 'purge-' || left(c::text, 8), 'Purge Target', 'archived', 'suspended', 'starter', now());

  insert into onzio.club_domains (club_id, hostname, environment, active)
  values (c, 'purge-' || left(c::text, 8) || '.example', 'staging', false);
  insert into onzio.club_members (user_id, club_id, role) values (owner, c, 'owner');
  insert into onzio.club_subscriptions (club_id) values (c);
  insert into onzio.media_assets (id, club_id, storage_bucket, storage_path, surface, media_kind, mime_type, byte_size, width, height, checksum_sha256, status, published_at)
  values (asset, c, 'onzio-media', c || '/branding/' || asset || '.png', 'branding', 'graphic', 'image/png', 100, 50, 50, repeat('c', 64), 'published', now());
  insert into onzio.media_cleanup_queue (club_id, storage_bucket, storage_path, reason)
  values (c, 'onzio-upload-staging', c || '/branding/' || gen_random_uuid() || '.png', 'abandoned-staging-object');

  insert into onzio.seasons (id, club_id, label, start_year, end_year) values (season, c, '2026', 2026, 2026);
  insert into onzio.players (id, club_id, number, name, position, age, photo_asset_id) values (player, c, 1, 'Keeper', 'Goalkeeper', 20, asset);
  insert into onzio.staff (club_id, name, role, photo_asset_id) values (c, 'Coach', 'Head coach', asset);
  insert into onzio.matches (id, club_id, season_id, date, time, opponent, opponent_logo_asset_id) values (match, c, season, '2026-05-01', '19:00', 'Rivals', asset);
  insert into onzio.player_photos (club_id, player_id, url, media_asset_id) values (c, player, 'https://example.com/p.png', asset);
  insert into onzio.player_match_stats (club_id, player_id, match_id) values (c, player, match);
  insert into onzio.goalkeeper_match_stats (club_id, player_id, match_id) values (c, player, match);
  insert into onzio.player_season_stats (club_id, player_id, season_id) values (c, player, season);
  insert into onzio.goalkeeper_season_stats (club_id, player_id, season_id) values (c, player, season);
  insert into onzio.player_season_adjustments (club_id, player_id, season_id, goals) values (c, player, season, 1) on conflict do nothing;
  insert into onzio.goalkeeper_season_adjustments (club_id, player_id, season_id, saves) values (c, player, season, 1) on conflict do nothing;
  insert into onzio.league_standings_settings (club_id) values (c);
  insert into onzio.league_standings (club_id, team_name, season_id, logo_asset_id) values (c, 'Purge Target', season, asset);

  insert into onzio.site_branding (club_id, club_logo_asset_id) values (c, asset);
  insert into onzio.site_social_links (club_id, id, label, href, icon) values (c, 'instagram', 'Instagram', 'https://instagram.com/x', 'instagram');
  insert into onzio.site_sponsor_logos (club_id, name, logo_url, media_asset_id, show_on_homepage) values (c, 'Sponsor', 'https://example.com/s.png', asset, true);
  insert into onzio.club_identity (club_id, short_name, initials, founded_year) values (c, 'Purge', 'PT', 2000);
  insert into onzio.club_stripe_connect (club_id, stripe_account_id, environment) values (c, 'acct_purge', 'test');

  insert into onzio.about_page_content (club_id, feature_image_asset_id) values (c, asset);
  insert into onzio.club_logo_page_content (club_id, map_image_asset_id) values (c, asset);
  insert into onzio.behind_the_rose_section (club_id) values (c);
  insert into onzio.homepage_slideshow_settings (club_id) values (c);
  insert into onzio.homepage_slideshow_photos (club_id, url, media_asset_id) values (c, 'https://example.com/h.png', asset);
  insert into onzio.homepage_hero_content (club_id) values (c);
  insert into onzio.homepage_story_section (club_id) values (c);
  insert into onzio.contact_profile (club_id) values (c);
  insert into onzio.contact_page_content (club_id, hero_media_asset_id) values (c, asset);
  insert into onzio.programs_page_content (club_id) values (c);
  insert into onzio.tryouts_page_content (club_id) values (c);
  insert into onzio.shop_kit_section (club_id, surface, kit_variant) values (c, 'shop', 'home');
  insert into onzio.shop_kit_photos (club_id, surface, kit_variant, url, media_asset_id) values (c, 'shop', 'home', 'https://example.com/k.png', asset);
  insert into onzio.shop_carousel_photos (club_id, kit_variant, url, media_asset_id) values (c, 'home', 'https://example.com/c.png', asset);
  insert into onzio.shop_purchase_details (club_id) values (c);

  insert into onzio.registration_forms (id, club_id, slug, title) values (form, c, 'join', 'Join');
  insert into onzio.registration_form_fields (club_id, form_id, field_key, label, field_type) values (c, form, 'name', 'Name', 'name');
  insert into onzio.registration_price_options (id, club_id, form_id, label, amount_cents) values (price, c, form, 'Full', 1000);
  insert into onzio.registrations (club_id, form_id, answers, registrant_email, price_option_id, price_label, amount_cents, waiver_accepted_at, status_token_hash, participant_type)
  values (c, form, '{}'::jsonb, 'parent@example.com', price, 'Full', 1000, now(), repeat('e', 64), 'adult');
  insert into onzio.programs (id, club_id, slug, display_title, hero_media_asset_id) values (program, c, 'youth', 'Youth', asset);
  insert into onzio.program_media (club_id, program_id, media_asset_id) values (c, program, asset);
  insert into onzio.tryouts (club_id, program_id, hero_media_asset_id) values (c, program, asset);

  insert into onzio.presentation_documents (id, club_id, version, schema_version, template_id, template_version, configuration, configuration_digest, created_by)
  values (doc, c, 1, 1, 'clubhouse', 1, '{}'::jsonb, digest, owner);
  insert into onzio.presentation_state (club_id, draft_document_id, published_document_id, updated_by) values (c, doc, doc, owner);
  insert into onzio.presentation_publications (club_id, action, next_document_id, next_configuration_digest, validation_result, created_by)
  values (c, 'publish', doc, digest, '{}'::jsonb, owner);

  insert into onzio.audit_events (club_id, actor_user_id, actor_type, operation, resource_type, resource_id, payload)
  values (c, owner, 'operator', 'archive', 'club', c::text, '{}'::jsonb);
  insert into onzio.stripe_events (id, club_id, environment, event_type, stripe_created_at, outcome, payload_digest)
  values ('evt_' || replace(c::text, '-', ''), c, 'test', 'customer.subscription.deleted', now(), 'applied', repeat('a', 64));
  insert into onzio.club_exports (id, club_id, club_slug, checksum_sha256, object_count, row_count, storage_reference, created_by)
  values ('export_' || c, c, 'purge-' || left(c::text, 8), repeat('b', 64), 1, 60, 'local://purge-test', owner);

  insert into onzio_private.about_editor_receipts (club_id, actor_id, operation_id, request_hash, response) values (c, owner, gen_random_uuid(), repeat('f', 64), '{}'::jsonb);
  insert into onzio_private.about_editor_revisions (club_id, page) values (c, 'logo') on conflict do nothing;
  insert into onzio_private.contact_editor_receipts (club_id, actor_id, operation_id, request_hash, response) values (c, owner, gen_random_uuid(), repeat('f', 64), '{}'::jsonb);
  insert into onzio_private.contact_editor_revisions (club_id) values (c) on conflict do nothing;
  insert into onzio_private.homepage_assignment_epochs (club_id) values (c) on conflict do nothing;
  insert into onzio_private.sign_up_settings_receipts (club_id, actor_id, operation_id, request_hash, response) values (c, owner, gen_random_uuid(), repeat('f', 64), '{}'::jsonb);
  insert into onzio_private.homepage_revisions (club_id) values (c) on conflict do nothing;
  insert into onzio_private.homepage_save_receipts (club_id, actor_id, operation_id, request_hash, response) values (c, owner, gen_random_uuid(), repeat('f', 64), '{}'::jsonb);
  insert into onzio_private.program_directory_receipts (club_id, actor_id, operation_id, request_hash, response) values (c, owner, gen_random_uuid(), repeat('f', 64), '{}'::jsonb);
  insert into onzio_private.program_page_receipts (club_id, actor_id, operation_id, request_hash, response) values (c, owner, gen_random_uuid(), repeat('f', 64), '{}'::jsonb);
  insert into onzio_private.shop_page_receipts (club_id, actor_id, surface, operation_id, request_hash, response) values (c, owner, 'shop', gen_random_uuid(), repeat('f', 64), '{}'::jsonb);
  insert into onzio_private.shop_page_revisions (club_id, surface) values (c, 'shop') on conflict do nothing;
  insert into onzio_private.tryouts_page_revisions (club_id) values (c) on conflict do nothing;
  insert into onzio_private.tryouts_page_save_receipts (club_id, actor_id, operation_id, request_hash, response) values (c, owner, gen_random_uuid(), repeat('f', 64), '{}'::jsonb);
  insert into onzio_private.club_media_limits (club_id, max_assets) values (c, 2000) on conflict do nothing;
  insert into onzio_private.hero_video_replace_counters (club_id, day, used) values (c, current_date, 1) on conflict do nothing;
  insert into onzio_private.hero_video_pending (club_id, video_guid, collection_id, phase, deadline_at)
    values (c, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'collection', 'uploading', now() + interval '2 hours');
  insert into onzio_private.media_upload_reservations (id, club_id, actor_id, surface, kind, staging_path, claimed_size, expires_at)
    select r, c, owner, 'homepage', 'photo', c::text || '/homepage/' || r::text || '.jpg', 1000, now() + interval '5 minutes' from gen_random_uuid() r;
  insert into onzio_private.media_pins (club_id, object_path, reason)
    values (c, c::text || '/branding/' || gen_random_uuid()::text || '.webp', 'fixture');

  -- Rose City (cinematic@2) tables, with each page's starter content. Ticket
  -- page images must be published Homepage graphics.
  insert into onzio.media_assets (id, club_id, storage_bucket, storage_path, surface, media_kind, mime_type, byte_size, width, height, checksum_sha256, status, published_at)
  values (homepage_asset, c, 'onzio-media', c || '/homepage/' || homepage_asset || '.png', 'homepage', 'graphic', 'image/png', 100, 50, 50, repeat('c', 64), 'published', now());
  insert into onzio.homepage_revamp_content (club_id, content, presentation_config) values (c, ${jsonb(HOMEPAGE.content)}, ${jsonb(HOMEPAGE.presentation_config)});
  insert into onzio.cinematic_shop_content (club_id, content) values (c, ${jsonb(EMPTY_CINEMATIC_SHOP_CONTENT)});
  insert into onzio.cinematic_tickets_content (club_id, content) values (c, ${jsonb(emptyTicketsContent())});
  insert into onzio.cinematic_chick_fil_a_content (club_id, content) values (c, ${jsonb(emptyChickFilAContent())});
  insert into onzio.cinematic_stadium_content (club_id, content) values (c, ${jsonb(emptyStadiumContent())});
  insert into onzio.cinematic_robinson_content (club_id, content) values (c, ${jsonb(emptyRobinsonContent())});
  insert into onzio.cinematic_contact_content (club_id, content) values (c, ${jsonb(starterCinematicContactContent())});
  insert into onzio.cinematic_policy_content (club_id, content) values (c, ${jsonb(starterCinematicPolicyContent())});
  insert into onzio.cinematic_news_articles (club_id, slug, content, published_at) values (c, 'purge-news', ${jsonb(NEWS)}, now());
  insert into onzio.cinematic_partners_content (club_id, content) values (c, ${jsonb({ pages: starterCinematicPartnersContent().pages })});
  insert into onzio.cinematic_partners (club_id, id, sort_order, name) values (c, gen_random_uuid(), 0, 'Partner');
  insert into onzio.cinematic_injury_report_content (club_id, content) values (c, ${jsonb(starterCinematicInjuryReportContent().page)});
  insert into onzio.cinematic_injury_entries (club_id, id, sort_order, player_id, injury, timeline) values (c, gen_random_uuid(), 0, player, 'Ankle', '2 weeks');
  insert into onzio.cinematic_ticket_pages (club_id, page, content) values (c, 'season-membership', ${jsonb(emptyTicketPageContent("season-membership"))});
  insert into onzio.cinematic_ticket_page_images (club_id, page, slot, media_asset_id) values (c, 'season-membership', 'ticket', homepage_asset);

  insert into onzio_private.chick_fil_a_save_receipts (club_id, actor_id, operation_id, request_hash, response) values (c, owner, gen_random_uuid(), repeat('f', 64), '{}'::jsonb);
  insert into onzio_private.cinematic_contact_save_receipts (club_id, actor_id, operation_id, request_hash, response) values (c, owner, gen_random_uuid(), repeat('f', 64), '{}'::jsonb);
  insert into onzio_private.cinematic_injury_report_save_receipts (club_id, actor_id, operation_id, request_hash, response) values (c, owner, gen_random_uuid(), repeat('f', 64), '{}'::jsonb);
  insert into onzio_private.cinematic_news_save_receipts (club_id, actor_id, operation_id, request_hash, response) values (c, owner, gen_random_uuid(), repeat('f', 64), '{}'::jsonb);
  insert into onzio_private.cinematic_partners_save_receipts (club_id, actor_id, operation_id, request_hash, response) values (c, owner, gen_random_uuid(), repeat('f', 64), '{}'::jsonb);
  insert into onzio_private.cinematic_policy_save_receipts (club_id, actor_id, operation_id, request_hash, response) values (c, owner, gen_random_uuid(), repeat('f', 64), '{}'::jsonb);
  insert into onzio_private.robinson_save_receipts (club_id, actor_id, operation_id, request_hash, response) values (c, owner, gen_random_uuid(), repeat('f', 64), '{}'::jsonb);
  insert into onzio_private.stadium_save_receipts (club_id, actor_id, operation_id, request_hash, response) values (c, owner, gen_random_uuid(), repeat('f', 64), '{}'::jsonb);
  insert into onzio_private.ticket_page_save_receipts (club_id, page, actor_id, operation_id, request_hash, response) values (c, 'season-membership', owner, gen_random_uuid(), repeat('f', 64), '{}'::jsonb);
  insert into onzio_private.tickets_save_receipts (club_id, actor_id, operation_id, request_hash, response) values (c, owner, gen_random_uuid(), repeat('f', 64), '{}'::jsonb);

  -- TELEMETRY-01 page telemetry.
  insert into onzio.page_events (club_id, local_date, event_type, visitor_hash, visit_id, is_entry, path, source_type, device)
  values (c, current_date, 'view', repeat('e', 64), gen_random_uuid(), true, '/', 'direct', 'mobile');
  insert into onzio_private.page_visitor_salts (club_id, salt_day, salt) values (c, current_date, decode(repeat('ab', 32), 'hex'));
  insert into onzio_private.page_event_rate_windows (club_id, bucket, window_start, hits) values (c, '*', date_trunc('minute', now()), 1);
  insert into onzio_private.page_event_drop_counts (club_id, local_date, reason, dropped) values (c, current_date, 'network', 1);
  insert into onzio_private.club_addons (club_id, addon) values (c, 'telemetry');
  -- TELEMETRY-02 rollups.
  insert into onzio.page_daily_totals (club_id, local_date, views) values (c, current_date, 1);
  insert into onzio.page_daily_breakdowns (club_id, local_date, dimension, value, views) values (c, current_date, 'path', '/', 1);
  insert into onzio.sponsor_daily_rollups (club_id, local_date, sponsor_id, logo_views) values (c, current_date, gen_random_uuid(), 1);
  -- G1.5 grace extensions: append-only, but the club delete's cascade removes them.
  insert into onzio_private.club_grace_extensions (club_id, granted_until, reason, granted_by) values (c, now() + interval '1 day', 'fixture', 'fixture');
  -- G1.5 round 1 operator hold: the club delete's cascade removes it.
  insert into onzio_private.club_operator_holds (club_id, kind, reason, held_by) values (c, 'operator_suspend', 'fixture', 'fixture');
  -- SIGNUPS P1 settings and records, with both circular references
  -- (waivers.current_version_id, signup_payments.paid_attempt_id) set.
  insert into onzio.forms (club_id, id, slug, title) values (c, su_form, 'join', 'Join');
  -- SIGNUPS P10-1: a linked program and tryout must be purged before the form.
  update onzio.programs set registration_form_id = su_form where club_id = c;
  update onzio.tryouts set registration_form_id = su_form where club_id = c;
  -- SIGNUPS P2 Undo snapshot: cascades with onzio.forms (and the club), no purge change.
  insert into onzio_private.form_snapshots (club_id, form_id, revision, snapshot) values (c, su_form, 1, '{}'::jsonb);
  insert into onzio.form_fields (club_id, form_id, field_key, label, field_type) values (c, su_form, 'name', 'Name', 'name');
  insert into onzio.form_prices (club_id, id, form_id, label, amount_cents) values (c, su_price, su_form, 'Full', 1000);
  insert into onzio.club_payment_methods (club_id, id, kind, label, instructions) values (c, su_method, 'manual', 'Cash', 'Pay at the field');
  insert into onzio.form_payment_methods (club_id, form_id, method_id) values (c, su_form, su_method);
  insert into onzio.waivers (club_id, id, title) values (c, su_waiver, 'Waiver');
  insert into onzio.waiver_versions (club_id, id, waiver_id, version_number, body, content_sha256)
    values (c, su_version, su_waiver, 1, 'Waiver body', su_body_digest);
  update onzio.waivers set current_version_id = su_version where club_id = c and id = su_waiver;
  insert into onzio.form_waivers (club_id, form_id, waiver_id) values (c, su_form, su_waiver);
  insert into onzio.signups (club_id, id, form_id, submission_id, participant_type, answers, contact_email, price_option_id, price_label, amount_cents, status_token_hash)
    values (c, su_signup, su_form, gen_random_uuid(), 'adult', '{}'::jsonb, 'parent@example.com', su_price, 'Full', 1000, encode(sha256(convert_to(su_key || ':status', 'UTF8')), 'hex'));
  insert into onzio.waiver_requests (club_id, id, waiver_id, signup_id, recipient_email, token_hash, expires_at)
    values (c, su_request, su_waiver, su_signup, 'parent@example.com', encode(sha256(convert_to(su_key || ':request', 'UTF8')), 'hex'), now() + interval '7 days');
  insert into onzio.waiver_signatures (club_id, waiver_id, waiver_version_id, content_sha256, signer_email, typed_name, signup_id, request_id)
    values (c, su_waiver, su_version, su_body_digest, 'parent@example.com', 'Pat Parent', su_signup, su_request);
  insert into onzio.signup_payments (club_id, id, signup_id, amount_cents, status, method_kind, provider, provider_payment_id, confirmed_at, confirmed_via)
    values (c, su_payment, su_signup, 1000, 'paid', 'provider', 'stripe', 'pi_' || su_key, now(), 'provider_event');
  insert into onzio.signup_payment_attempts (club_id, id, payment_id, provider, environment, provider_checkout_id, expires_at, outcome)
    values (c, su_attempt, su_payment, 'stripe', 'test', 'cs_' || su_key, now() + interval '1 hour', 'captured');
  update onzio.signup_payments set paid_attempt_id = su_attempt where club_id = c and id = su_payment;
  insert into onzio.signup_payment_events (club_id, payment_id, from_status, to_status, amount_cents, actor_type)
    values (c, su_payment, 'unpaid', 'paid', 1000, 'provider');
  insert into onzio_private.payment_provider_events (provider, event_id, club_id, environment, event_type, payload_digest)
    values ('stripe', 'evt_signup_' || su_key, c, 'test', 'checkout.session.completed', repeat('a', 64));
  insert into onzio_private.signup_action_receipts (club_id, operation_id, action, response)
    values (c, gen_random_uuid(), 'submit', '{}'::jsonb);
end
$fixture$;
`;

let db: Client;
let club: string;
let slug: string;
let exportId: string;

async function clubTables(): Promise<string[]> {
  const { rows } = await db.query<{ name: string }>(
    `select format('%I.%I', c.table_schema, c.table_name) as name
     from information_schema.columns c
     join information_schema.tables t
       on t.table_schema = c.table_schema and t.table_name = c.table_name
     where c.column_name = 'club_id' and t.table_type = 'BASE TABLE'
       and c.table_schema in ('onzio', 'onzio_private', 'public')
     order by 1`,
  );
  return rows.map((row) => row.name);
}

async function count(table: string, where: string, values: unknown[]): Promise<number> {
  const { rows } = await db.query(`select count(*)::int as n from ${table} where ${where}`, values);
  return rows[0].n;
}

// Every other club's rows, per table, as one digest each.
async function otherClubs(): Promise<Record<string, string>> {
  const digests: Record<string, string> = {};
  for (const table of [...(await clubTables()), "onzio.clubs"]) {
    const column = table === "onzio.clubs" ? "id" : "club_id";
    const { rows } = await db.query(
      `select count(*)::int as n,
              md5(coalesce(string_agg(t::text, '|' order by t::text), '')) as digest
       from ${table} t where ${column} <> $1`,
      [club],
    );
    digests[table] = `${rows[0].n}:${rows[0].digest}`;
  }
  return digests;
}

// As the server's service role. On a refusal the transaction is aborted;
// callers roll back to a savepoint, which also undoes the role.
async function purge(confirmation = slug, exportReference = exportId) {
  await db.query("set local role service_role");
  const { rows } = await db.query(
    "select onzio.purge_archived_club($1, $2, $3, $4) as result",
    [club, exportReference, confirmation, OPERATOR],
  );
  await db.query("reset role");
  return rows[0].result;
}

async function refuses(message: string, detail?: string) {
  await db.query("savepoint expected_failure");
  try {
    const error = await purge().then(
      () => null,
      (caught: { message: string; detail?: string }) => caught,
    );
    expect(error?.message).toBe(message);
    if (detail) expect(error?.detail).toContain(detail);
  } finally {
    await db.query("rollback to savepoint expected_failure");
  }
  expect(await count("onzio.clubs", "id = $1", [club])).toBe(1);
}

async function triggersEnabled(): Promise<string[]> {
  const { rows } = await db.query(
    `select tgname from pg_trigger
     where tgname in ('presentation_documents_immutable', 'presentation_publications_immutable')
       and tgenabled = 'O' order by 1`,
  );
  return rows.map((row) => row.tgname);
}

beforeEach(async () => {
  assertSafeTestEnvironment();
  db = new Client(localPostgresConfig());
  await db.connect();
  await db.query("begin");
  await db.query(readFileSync(MIGRATION, "utf8"));
  await db.query(readFileSync(ROSE_CITY_MIGRATION, "utf8"));
  await db.query(telemetryPurgeDefinition());
  await db.query(signupsPurgeDefinition());
  await db.query(programsLinkPurgeDefinition());
  club = randomUUID();
  slug = `purge-${club.slice(0, 8)}`;
  exportId = `export_${club}`;
  await db.query("select set_config('purge_test.club_id', $1, true)", [club]);
  await db.query(FIXTURE);
});

afterEach(async () => {
  if (db) {
    await db.query("rollback");
    await db.end();
  }
});

describe("hard purge of an archived club", () => {
  it("deletes the club from every club table and leaves other clubs unchanged", async () => {
    const tables = await clubTables();
    for (const table of tables) {
      expect(await count(table, "club_id = $1", [club]), `${table} has a fixture row`).toBeGreaterThan(0);
    }
    const before = await otherClubs();

    const result = await purge();

    expect(result.status).toBe("purged");
    expect(result.club_slug).toBe(slug);
    for (const table of tables.filter((name) => !LEDGERS.includes(name))) {
      if (CASCADES_WITH_FORMS.includes(table)) {
        // Gone with onzio.forms (an earlier step), so the later count of unlisted private tables reads 0.
        expect(result.rows_deleted[table], `${table} counted`).toBe(0);
      } else {
        expect(result.rows_deleted[table], `${table} counted`).toBeGreaterThan(0);
      }
      expect(await count(table, "club_id = $1", [club]), `${table} emptied`).toBe(0);
    }
    expect(result.rows_deleted["onzio.clubs"]).toBe(1);
    expect(await count("onzio.clubs", "id = $1", [club])).toBe(0);

    // Ledgers outlive the club: history kept with club_id null, export purged.
    expect(await count("onzio.audit_events", "club_id = $1", [club])).toBe(0);
    expect(await count("onzio.audit_events", "club_id is null and resource_id = $1 and operation = 'archive'", [club])).toBe(1);
    expect(await count("onzio.stripe_events", "club_id is null and id = $1", [`evt_${club.replaceAll("-", "")}`])).toBe(1);
    const { rows: exports } = await db.query(
      "select status, purged_at is not null as stamped from onzio.club_exports where id = $1",
      [exportId],
    );
    expect(exports).toEqual([{ status: "purged", stamped: true }]);

    const { rows: audit } = await db.query(
      `select id, club_id, actor_user_id, actor_type, resource_type, resource_id, payload
       from onzio.audit_events where operation = 'hard_purge' and resource_id = $1`,
      [club],
    );
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      id: String(result.audit_event_id),
      club_id: null,
      actor_user_id: OPERATOR,
      actor_type: "operator",
      resource_type: "purged_club",
      payload: {
        club_slug: slug,
        export_id: exportId,
        export_checksum: "b".repeat(64),
        // purgeClub records the Storage outcome in its own event after commit.
        storage: "pending",
        rows_deleted: result.rows_deleted,
      },
    });

    expect(await otherClubs()).toEqual(before);
    expect(await triggersEnabled()).toEqual([
      "presentation_documents_immutable",
      "presentation_publications_immutable",
    ]);
  });

  it("purges the club's rollup rows and leaves other clubs' rollup rows unchanged", async () => {
    const other = CLUB_IDS.alpha;
    const sponsor = randomUUID();
    await db.query(
      "insert into onzio.page_daily_totals (club_id, local_date, views, visitors) values ($1, current_date, 7, 3)",
      [other],
    );
    await db.query(
      "insert into onzio.page_daily_breakdowns (club_id, local_date, dimension, value, views) values ($1, current_date, 'source', 'direct', 7)",
      [other],
    );
    await db.query(
      "insert into onzio.sponsor_daily_rollups (club_id, local_date, sponsor_id, logo_views, clicks) values ($1, current_date, $2, 5, 1)",
      [other, sponsor],
    );
    const tables = ["onzio.page_daily_totals", "onzio.page_daily_breakdowns", "onzio.sponsor_daily_rollups"];
    const snapshot = async (id: string) =>
      Object.fromEntries(
        await Promise.all(
          tables.map(async (table) => [
            table,
            (await db.query(`select coalesce(string_agg(t::text, '|' order by t::text), '') as d from ${table} t where club_id = $1`, [id])).rows[0].d,
          ]),
        ),
      );
    for (const table of tables) expect(await count(table, "club_id = $1", [club])).toBe(1);
    const alphaBefore = await snapshot(other);

    const result = await purge();

    for (const table of tables) {
      expect(result.rows_deleted[table], `${table} counted`).toBe(1);
      expect(await count(table, "club_id = $1", [club])).toBe(0);
    }
    expect(await snapshot(other)).toEqual(alphaBefore);
  });

  it("retries as already purged with the same export and slug, and nothing else", async () => {
    await purge();
    await expect(purge()).resolves.toEqual({ status: "already_purged", club_id: club, club_slug: slug });
    await db.query("savepoint wrong_slug");
    await expect(purge("someone-else")).rejects.toThrow("CLUB_NOT_FOUND");
    await db.query("rollback to savepoint wrong_slug");
    await expect(purge(slug, "export_other")).rejects.toThrow("CLUB_NOT_FOUND");
  });

  it("refuses a club that is not archived", async () => {
    await db.query("update onzio.clubs set lifecycle = 'active', archived_at = null where id = $1", [club]);
    await refuses("CLUB_NOT_ARCHIVED");
  });

  it("refuses a confirmation that is not the club's slug", async () => {
    await db.query("savepoint expected_failure");
    await expect(purge("alpha")).rejects.toThrow("CONFIRMATION_MISMATCH");
    await db.query("rollback to savepoint expected_failure");
    expect(await count("onzio.clubs", "id = $1", [club])).toBe(1);
  });

  it("refuses without a verified export for this club", async () => {
    await db.query("update onzio.club_exports set club_id = $2 where id = $1", [exportId, CLUB_IDS.alpha]);
    await refuses("EXPORT_REQUIRED");
  });

  it("refuses while a domain is active", async () => {
    await db.query("update onzio.club_domains set active = true where club_id = $1", [club]);
    await refuses("PURGE_BLOCKED", "domain");
  });

  it("refuses while a Stripe subscription is live", async () => {
    await db.query(
      "update onzio.club_subscriptions set stripe_subscription_id = 'sub_purge', stripe_customer_id = 'cus_purge', price_id = 'price_purge', status = 'active' where club_id = $1",
      [club],
    );
    await refuses("PURGE_BLOCKED", "subscription");
  });

  it("refuses while the Stripe Connect account can take payments", async () => {
    await db.query("update onzio.club_stripe_connect set charges_enabled = true where club_id = $1", [club]);
    await refuses("PURGE_BLOCKED", "Connect");
  });

  it("refuses, and keeps everything, when a club table it doesn't know holds the club's rows", async () => {
    await db.query("create table public.purge_test_unknown (club_id uuid not null)");
    await db.query("insert into public.purge_test_unknown values ($1)", [club]);
    await refuses("PURGE_UNKNOWN_CLUB_TABLE", "public.purge_test_unknown");
    expect(await count("onzio.players", "club_id = $1", [club])).toBe(1);
    expect(await count("onzio.presentation_documents", "club_id = $1", [club])).toBe(1);
    expect(await triggersEnabled()).toHaveLength(2);
  });

  it("refuses when a delete changes another club's rows", async () => {
    await db.query(`
      create function public.purge_test_leak() returns trigger language plpgsql as $$
      begin
        insert into onzio.site_social_links (club_id, id, label, href, icon)
        values ('${CLUB_IDS.alpha}', 'purge-leak', 'Leak', 'https://example.com', 'link');
        return old;
      end $$;
      create trigger purge_test_leak after delete on onzio.staff
        for each row execute function public.purge_test_leak();
    `);
    await refuses("PURGE_OTHER_CLUB_CHANGED");
    expect(await count("onzio.site_social_links", "club_id = $1 and id = 'purge-leak'", [CLUB_IDS.alpha])).toBe(0);
  });

  it("can't be called by browser roles", async () => {
    for (const role of ["anon", "authenticated"]) {
      await db.query("savepoint browser_role");
      await db.query(`set local role ${role}`);
      await expect(
        db.query("select onzio.purge_archived_club($1, $2, $3, $4)", [club, exportId, slug, OPERATOR]),
      ).rejects.toThrow("permission denied");
      await db.query("rollback to savepoint browser_role");
    }
    expect(await count("onzio.clubs", "id = $1", [club])).toBe(1);
  });
});
