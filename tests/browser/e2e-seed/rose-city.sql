-- E2E-only synthetic tenants for the browser suites. Never run against a hosted project.
--
-- Applied in CI after `supabase db reset` (supabase/seed.sql has already created alpha/bravo/charlie):
--   psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 -f tests/browser/e2e-seed/rose-city.sql
--
-- Creates two conspicuously fake clubs on the slugs the specs' hosts resolve to (*.localhost resolves by slug):
--   rose-city    (cinematic@2) for cinematic-homepage, schedule-click, shop-click, about-contact-policies and
--                admin-classic-crest-icon-sliders
--   diverse-city (academy@1)   for the Diverse City cases in shop-click and cinematic-homepage
-- Every name, email, text and link here is synthetic. No production content is copied.
--
-- Media: the rows below reference published onzio-media objects at fixed paths. SQL cannot write Storage, so the
-- workflow must upload a valid PNG (matching width/height) to each `storage_path` listed in the media_assets insert,
-- bucket onzio-media, content-type image/png. byte_size/checksum here are placeholders; nothing at runtime checks them.
--
-- Idempotent: every insert is `on conflict ... do update/nothing`.

begin;

-- ---------------------------------------------------------------- users
insert into auth.users (
  instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
  raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
  confirmation_token, email_change, email_change_token_new, recovery_token
)
values
  ('00000000-0000-0000-0000-000000000000', 'eeeeeeee-eeee-4eee-8eee-eeeeeeeee001', 'authenticated', 'authenticated',
   'owner@rose-city.e2e.test', crypt('local-e2e-only', gen_salt('bf')), now(),
   '{"provider":"email","providers":["email"]}'::jsonb, '{"fixture":"e2e-rose-city-owner"}'::jsonb, now(), now(), '', '', '', ''),
  ('00000000-0000-0000-0000-000000000000', 'eeeeeeee-eeee-4eee-8eee-eeeeeeeee002', 'authenticated', 'authenticated',
   'owner@diverse-city.e2e.test', crypt('local-e2e-only', gen_salt('bf')), now(),
   '{"provider":"email","providers":["email"]}'::jsonb, '{"fixture":"e2e-diverse-city-owner"}'::jsonb, now(), now(), '', '', '', '')
on conflict (id) do nothing;

-- ---------------------------------------------------------------- clubs
insert into onzio.clubs (
  id, slug, name, kind, lifecycle, public_access, tier, primary_color, secondary_color, store_enabled,
  admin_portal, time_zone, time_zone_set_at
)
values
  ('e2e0c000-0000-4000-8000-000000000001', 'rose-city', 'Rose City E2E Synthetic FC', 'test', 'active', 'live', 'pro',
   '#C8102E', '#141414', true, 'classic', 'America/Los_Angeles', now()),
  ('e2e0d000-0000-4000-8000-000000000001', 'diverse-city', 'Diverse City E2E Synthetic FC', 'test', 'active', 'live', 'pro',
   '#1F4E9C', '#FFFFFF', true, 'classic', 'America/Los_Angeles', now())
on conflict (id) do update set
  slug = excluded.slug, name = excluded.name, kind = excluded.kind, lifecycle = excluded.lifecycle,
  public_access = excluded.public_access, tier = excluded.tier, store_enabled = excluded.store_enabled,
  admin_portal = excluded.admin_portal, time_zone = excluded.time_zone, time_zone_set_at = excluded.time_zone_set_at;

-- Active synthetic subscriptions: public reads derive access from the subscription projection.
insert into onzio.club_subscriptions (
  club_id, stripe_customer_id, stripe_subscription_id, price_id, tier, status, cancel_at_period_end,
  paid_through, grace_ends_at, last_applied_stripe_event_id, last_applied_stripe_event_created_at
)
values
  ('e2e0c000-0000-4000-8000-000000000001', 'cus_e2e_rose_city', 'sub_e2e_rose_city', 'price_test_pro', 'pro', 'active',
   false, now() + interval '30 days', null, null, null),
  ('e2e0d000-0000-4000-8000-000000000001', 'cus_e2e_diverse_city', 'sub_e2e_diverse_city', 'price_test_pro', 'pro', 'active',
   false, now() + interval '30 days', null, null, null)
on conflict (club_id) do update set
  status = excluded.status, tier = excluded.tier, price_id = excluded.price_id,
  paid_through = excluded.paid_through, cancel_at_period_end = excluded.cancel_at_period_end;

-- Slug resolution still needs a verified primary domain in ONZIO_ENVIRONMENT (PRIMARY_DOMAIN_REQUIRED otherwise),
-- so each club gets one per environment and works whichever value the workflow exports.
insert into onzio.club_domains (id, club_id, hostname, is_primary, verified_at, environment, active)
values
  ('e2e0c000-0000-4000-8000-0000000000d1', 'e2e0c000-0000-4000-8000-000000000001', 'rose-city-e2e.example.com', true, now(), 'staging', true),
  ('e2e0c000-0000-4000-8000-0000000000d2', 'e2e0c000-0000-4000-8000-000000000001', 'rose-city-e2e.example.com', true, now(), 'production', true),
  ('e2e0d000-0000-4000-8000-0000000000d1', 'e2e0d000-0000-4000-8000-000000000001', 'diverse-city-e2e.example.com', true, now(), 'staging', true),
  ('e2e0d000-0000-4000-8000-0000000000d2', 'e2e0d000-0000-4000-8000-000000000001', 'diverse-city-e2e.example.com', true, now(), 'production', true)
on conflict (id) do nothing;

-- The Rose City owner also owns Diverse City, so one browser state (signed in on both hosts) covers the specs that
-- visit both. The second user is a Diverse-City-only owner for anything that wants one.
insert into onzio.club_members (user_id, club_id, role, status, removed_at)
values
  ('eeeeeeee-eeee-4eee-8eee-eeeeeeeee001', 'e2e0c000-0000-4000-8000-000000000001', 'owner', 'active', null),
  ('eeeeeeee-eeee-4eee-8eee-eeeeeeeee001', 'e2e0d000-0000-4000-8000-000000000001', 'owner', 'active', null),
  ('eeeeeeee-eeee-4eee-8eee-eeeeeeeee002', 'e2e0d000-0000-4000-8000-000000000001', 'owner', 'active', null)
on conflict (user_id, club_id) do update set role = excluded.role, status = excluded.status, removed_at = excluded.removed_at;

-- ---------------------------------------------------------------- presentation (template assignment)
-- cinematic@2: same shape as scripts/rose-city-2027-operator-sql.ts roseCityPresentationDocument (theme/modules/routes
-- are template configuration, not club content), with synthetic metadata.
with config as (
  select jsonb_build_object(
    'schemaVersion', 1,
    'template', jsonb_build_object('id', 'cinematic', 'version', 2),
    'fontPack', 'museomoderno-avenir',
    'theme', jsonb_build_object(
      'surface', jsonb_build_object('canvas', '#F7F7F7', 'elevated', '#FFFFFF', 'subtle', '#F7F7F7', 'inverse', '#141414'),
      'text', jsonb_build_object('primary', '#141414', 'secondary', '#3C3C3C', 'muted', '#B8B8B8', 'inverse', '#F7F7F7'),
      'action', jsonb_build_object('primary', '#E73C2E', 'primaryHover', '#E73C2E', 'primaryText', '#F7F7F7', 'secondary', '#141414'),
      'border', jsonb_build_object('subtle', '#B8B8B8', 'strong', '#3C3C3C'),
      'status', jsonb_build_object('success', '#94C946', 'warning', '#94C946', 'danger', '#CA2F3B')
    ),
    'modules', jsonb_build_object('roster', true, 'schedule', true, 'store', true, 'sponsors', true, 'tryouts', true, 'contact', true, 'affiliations', true),
    'homepage', jsonb_build_object('sections', jsonb_build_array(
      jsonb_build_object('id', 'section-0', 'type', 'cinematic.hero', 'enabled', true, 'emptyBehavior', 'hide', 'config', '{}'::jsonb),
      jsonb_build_object('id', 'section-1', 'type', 'cinematic.matchday', 'enabled', true, 'emptyBehavior', 'hide', 'config', '{}'::jsonb),
      jsonb_build_object('id', 'section-2', 'type', 'cinematic.gallery', 'enabled', true, 'emptyBehavior', 'hide', 'config', '{}'::jsonb)
    )),
    'navigation', jsonb_build_object('groups', jsonb_build_array(jsonb_build_object('id', 'main', 'label', null, 'routes', jsonb_build_array(
      'home', 'club', 'roster', 'club-logo', 'sponsors', 'tryouts', 'store', 'schedule', 'tickets', 'season-membership', 'stadium',
      'stadium-parking', 'stadium-guidelines', 'chick-fil-a', 'know-before-you', 'fan-code', 'foothill-transit', 'media-credentials',
      'injury-report', 'news-page', 'partnership', 'national-anthem', 'contact'
    )))),
    'metadata', jsonb_build_object('recommendationId', null, 'createdBy', 'eeeeeeee-eeee-4eee-8eee-eeeeeeeee001',
      'createdAt', '2026-12-01T00:00:00.000Z', 'sourceArtifact', 'e2e-synthetic-seed')
  ) as value
)
insert into onzio.presentation_documents (id, club_id, version, schema_version, template_id, template_version, configuration, configuration_digest, created_by)
select 'e2e0c000-0000-4000-8000-0000000000a1', 'e2e0c000-0000-4000-8000-000000000001', 1, 1, 'cinematic', 2,
  value, encode(sha256(convert_to(value::text, 'UTF8')), 'hex'), 'eeeeeeee-eeee-4eee-8eee-eeeeeeeee001'
from config
on conflict (id) do nothing;

-- academy@1: the same document shape supabase/seed.sql gives Alpha (Diverse City's code site).
with config as (
  select jsonb_build_object(
    'schemaVersion', 1,
    'template', jsonb_build_object('id', 'academy', 'version', 1),
    'fontPack', 'montserrat-inter-dmsans',
    'theme', jsonb_build_object(
      'surface', jsonb_build_object('canvas', '#141414', 'elevated', '#FFFFFF', 'subtle', '#F5F5F5', 'inverse', '#FFFFFF'),
      'text', jsonb_build_object('primary', '#FFFFFF', 'secondary', '#E5E5E5', 'muted', '#A3A3A3', 'inverse', '#141414'),
      'action', jsonb_build_object('primary', '#E7001B', 'primaryHover', '#B80016', 'primaryText', '#FFFFFF', 'secondary', '#141414'),
      'border', jsonb_build_object('subtle', '#3A3A3A', 'strong', '#FFFFFF'),
      'status', jsonb_build_object('success', '#16803A', 'warning', '#B7791F', 'danger', '#E7001B'),
      'accent', jsonb_build_object('one', '#E7001B', 'two', '#FFFFFF')
    ),
    'modules', jsonb_build_object(
      'roster', true, 'schedule', true, 'store', true, 'sponsors', true,
      'standings', true, 'programs', true, 'tryouts', true, 'contact', true, 'affiliations', true
    ),
    'homepage', jsonb_build_object('sections', jsonb_build_array(
      jsonb_build_object('id', 'hero-main', 'type', 'academy.hero', 'enabled', true, 'emptyBehavior', 'hide', 'config', '{}'::jsonb),
      jsonb_build_object('id', 'programs-pathway', 'type', 'academy.programs-pathway', 'enabled', true, 'emptyBehavior', 'hide', 'config', '{}'::jsonb)
    )),
    'navigation', jsonb_build_object('groups', jsonb_build_array(jsonb_build_object('id', 'main', 'label', null,
      'routes', jsonb_build_array('home', 'roster', 'schedule', 'club', 'programs', 'store', 'contact', 'tryouts', 'sponsors')))),
    'metadata', jsonb_build_object('recommendationId', null, 'createdBy', 'eeeeeeee-eeee-4eee-8eee-eeeeeeeee001',
      'createdAt', '2026-12-01T00:00:00.000Z', 'sourceArtifact', 'e2e-synthetic-seed')
  ) as value
)
insert into onzio.presentation_documents (id, club_id, version, schema_version, template_id, template_version, configuration, configuration_digest, created_by)
select 'e2e0d000-0000-4000-8000-0000000000a1', 'e2e0d000-0000-4000-8000-000000000001', 1, 1, 'academy', 1,
  value, encode(sha256(convert_to(value::text, 'UTF8')), 'hex'), 'eeeeeeee-eeee-4eee-8eee-eeeeeeeee001'
from config
on conflict (id) do nothing;

insert into onzio.presentation_state (club_id, draft_document_id, published_document_id, updated_by)
values
  ('e2e0c000-0000-4000-8000-000000000001', 'e2e0c000-0000-4000-8000-0000000000a1', 'e2e0c000-0000-4000-8000-0000000000a1', 'eeeeeeee-eeee-4eee-8eee-eeeeeeeee001'),
  ('e2e0d000-0000-4000-8000-000000000001', 'e2e0d000-0000-4000-8000-0000000000a1', 'e2e0d000-0000-4000-8000-0000000000a1', 'eeeeeeee-eeee-4eee-8eee-eeeeeeeee001')
on conflict (club_id) do update set
  draft_document_id = excluded.draft_document_id, published_document_id = excluded.published_document_id, updated_by = excluded.updated_by;

-- ---------------------------------------------------------------- media (objects uploaded by the workflow)
-- storage_path = <club id>/<surface>/<asset id>.png in bucket onzio-media.
insert into onzio.media_assets (
  id, club_id, storage_bucket, storage_path, surface, media_kind, mime_type, byte_size, width, height,
  checksum_sha256, status, created_by, published_at
)
select a.id::uuid, 'e2e0c000-0000-4000-8000-000000000001', 'onzio-media',
  'e2e0c000-0000-4000-8000-000000000001/' || a.surface || '/' || a.id || '.png',
  a.surface, a.kind, 'image/png', 4096, a.width, a.height, repeat('0', 64), 'published',
  'eeeeeeee-eeee-4eee-8eee-eeeeeeeee001', now()
from (values
  ('e2e0c000-0000-4000-8000-000000000101', 'homepage', 'photograph', 1200, 800),  -- slideshow 1
  ('e2e0c000-0000-4000-8000-000000000102', 'homepage', 'photograph', 1200, 800),  -- slideshow 2
  ('e2e0c000-0000-4000-8000-000000000103', 'homepage', 'photograph', 1200, 800),  -- slideshow 3
  ('e2e0c000-0000-4000-8000-000000000104', 'homepage', 'photograph', 1200, 800),  -- slideshow 4
  ('e2e0c000-0000-4000-8000-000000000105', 'homepage', 'photograph', 1200, 800),  -- slideshow 5
  ('e2e0c000-0000-4000-8000-000000000106', 'homepage', 'photograph', 1200, 800),  -- slideshow 6
  ('e2e0c000-0000-4000-8000-000000000107', 'homepage', 'photograph', 1200, 800),  -- slideshow 7
  ('e2e0c000-0000-4000-8000-000000000108', 'homepage', 'graphic', 800, 800),      -- raffle artwork
  ('e2e0c000-0000-4000-8000-000000000109', 'homepage', 'graphic', 1000, 600),     -- ticket and map artwork
  ('e2e0c000-0000-4000-8000-000000000110', 'homepage', 'graphic', 600, 600),      -- championship trophy
  ('e2e0c000-0000-4000-8000-000000000111', 'shop', 'graphic', 1200, 800),         -- shop route map
  ('e2e0c000-0000-4000-8000-000000000112', 'branding', 'graphic', 512, 512),      -- club crest
  ('e2e0c000-0000-4000-8000-000000000113', 'about', 'graphic', 2436, 1493),       -- Club Logo annotated crest artwork
  ('e2e0c000-0000-4000-8000-000000000114', 'about', 'graphic', 991, 1281),        -- Club Logo club map artwork
  ('e2e0c000-0000-4000-8000-000000000115', 'shop', 'photograph', 1000, 1000),     -- homepage shop feature, home kit photo 1
  ('e2e0c000-0000-4000-8000-000000000116', 'shop', 'photograph', 1000, 1000)      -- homepage shop feature, home kit photo 2
) as a(id, surface, kind, width, height)
on conflict (id) do nothing;

-- Diverse City's kit photos (AcademyShopPage and the academy homepage shop feature render nothing without photos).
insert into onzio.media_assets (
  id, club_id, storage_bucket, storage_path, surface, media_kind, mime_type, byte_size, width, height,
  checksum_sha256, status, created_by, published_at
)
select a.id::uuid, 'e2e0d000-0000-4000-8000-000000000001', 'onzio-media',
  'e2e0d000-0000-4000-8000-000000000001/' || a.surface || '/' || a.id || '.png',
  a.surface, a.kind, 'image/png', 4096, a.width, a.height, repeat('0', 64), 'published',
  'eeeeeeee-eeee-4eee-8eee-eeeeeeeee001', now()
from (values
  ('e2e0d000-0000-4000-8000-000000000101', 'shop', 'photograph', 1000, 1000),     -- Shop page, home kit front
  ('e2e0d000-0000-4000-8000-000000000102', 'shop', 'photograph', 1000, 1000),     -- Shop page, home kit back
  ('e2e0d000-0000-4000-8000-000000000103', 'shop', 'photograph', 1000, 1000),     -- homepage shop feature, photo 1
  ('e2e0d000-0000-4000-8000-000000000104', 'shop', 'photograph', 1000, 1000)      -- homepage shop feature, photo 2
) as a(id, surface, kind, width, height)
on conflict (id) do nothing;

insert into onzio.site_branding (club_id, club_logo_path, club_logo_asset_id, footer_tagline)
values ('e2e0c000-0000-4000-8000-000000000001',
  'e2e0c000-0000-4000-8000-000000000001/branding/e2e0c000-0000-4000-8000-000000000112.png',
  'e2e0c000-0000-4000-8000-000000000112', 'Synthetic test city')
on conflict (club_id) do update set
  club_logo_path = excluded.club_logo_path, club_logo_asset_id = excluded.club_logo_asset_id, footer_tagline = excluded.footer_tagline;

-- ---------------------------------------------------------------- homepage (cinematic-homepage-editor)
insert into onzio.homepage_hero_content (
  club_id, eyebrow, headline_line_one, headline_line_two, intro,
  primary_cta_label, primary_cta_href, secondary_cta_label, secondary_cta_href
)
values ('e2e0c000-0000-4000-8000-000000000001', '', '', '', '', 'Shop', '/shop', 'Meet the squad', '/roster')
on conflict (club_id) do update set
  primary_cta_label = excluded.primary_cta_label, primary_cta_href = excluded.primary_cta_href,
  secondary_cta_label = excluded.secondary_cta_label, secondary_cta_href = excluded.secondary_cta_href;

insert into onzio.homepage_slideshow_settings (club_id, season_label)
values ('e2e0c000-0000-4000-8000-000000000001', '')
on conflict (club_id) do nothing;

-- Seven photos: cinematic@2 holds exactly seven and the spec asserts the count.
insert into onzio.homepage_slideshow_photos (id, club_id, url, media_asset_id, alt, sort_order)
select ('e2e0c000-0000-4000-8000-00000000020' || n)::uuid, 'e2e0c000-0000-4000-8000-000000000001',
  'http://127.0.0.1:54321/storage/v1/object/public/onzio-media/e2e0c000-0000-4000-8000-000000000001/homepage/e2e0c000-0000-4000-8000-00000000010' || n || '.png',
  ('e2e0c000-0000-4000-8000-00000000010' || n)::uuid, 'Synthetic match photograph ' || n, n - 1
from generate_series(1, 7) as n
on conflict (id) do nothing;

-- Stored form of lib/cinematic-homepage-content.ts cinematicHomepageStorageRecord: identities live in the FK columns.
insert into onzio.homepage_revamp_content (
  club_id, content, raffle_media_asset_id, ticket_media_asset_id, trophy_media_asset_id, presentation_config
)
values (
  'e2e0c000-0000-4000-8000-000000000001',
  jsonb_build_object(
    'sponsors', jsonb_build_object('heading', 'Powered by synthetic partners'),
    'raffle', jsonb_build_object('alt', 'Synthetic raffle artwork'),
    'ticket', jsonb_build_object('alt', 'Synthetic ticket and stadium map', 'visible', true),
    'footerLogo', jsonb_build_object('alt', ''),
    'match', jsonb_build_object('heading', 'Next home match', 'buttonLabel', 'Buy tickets', 'buttonHref', '/tickets',
      'emptyMessage', 'The next home match will be announced soon.'),
    'prices', jsonb_build_object('heading', 'Ticket prices', 'footnote', 'Synthetic footnote for local tests.', 'rows', jsonb_build_array(
      jsonb_build_object('id', 'general', 'label', 'General seats', 'price', '$5', 'description', 'Synthetic general admission.', 'note', '', 'accent', 'aqua'),
      jsonb_build_object('id', 'students', 'label', 'Students free', 'price', '', 'description', 'Synthetic student offer.', 'note', '*Synthetic note', 'accent', 'none'),
      jsonb_build_object('id', 'family', 'label', 'Family pass', 'price', '$12', 'description', 'Synthetic family offer.', 'note', '', 'accent', 'lime')
    )),
    'championship', jsonb_build_object('league', 'Synthetic Test League', 'year', '2026', 'title', 'Champions',
      'body', 'Synthetic championship copy for local browser tests.', 'trophy', jsonb_build_object('alt', 'Synthetic trophy')),
    'navigation', jsonb_build_object('labels', '{}'::jsonb,
      'destinations', jsonb_build_object('tryouts', '', 'mediaCredentials', '', 'nationalAnthem', ''))
  ),
  'e2e0c000-0000-4000-8000-000000000108',
  'e2e0c000-0000-4000-8000-000000000109',
  'e2e0c000-0000-4000-8000-000000000110',
  jsonb_build_object('heroVideoGuid', '', 'heroVideoLibraryId', '', 'sponsorTreatments', '{}'::jsonb,
    'artworkAlt', jsonb_build_object('headerPartner', '', 'heroPoster', '', 'seatsBackground', '', 'episodePoster', ''))
)
on conflict (club_id) do update set
  content = excluded.content, raffle_media_asset_id = excluded.raffle_media_asset_id,
  ticket_media_asset_id = excluded.ticket_media_asset_id, trophy_media_asset_id = excluded.trophy_media_asset_id,
  presentation_config = excluded.presentation_config;

-- Homepage and Shop partner strips need at least one sponsor; logos are files already under public/.
insert into onzio.site_sponsor_logos (id, club_id, placement, name, logo_url, media_asset_id, sort_order, show_on_homepage, show_in_footer, website_url)
values
  ('e2e0c000-0000-4000-8000-000000000301', 'e2e0c000-0000-4000-8000-000000000001', 'carousel', 'Synthetic Partner One', '/images/logo/fifa_logo_white.png', null, 0, true, false, null),
  ('e2e0c000-0000-4000-8000-000000000302', 'e2e0c000-0000-4000-8000-000000000001', 'carousel', 'Synthetic Partner Two', '/images/logo/fifa_logo_white2.png', null, 1, true, false, null)
on conflict (id) do nothing;

-- ---------------------------------------------------------------- schedule (schedule-click-to-field)
insert into onzio.seasons (id, club_id, label, start_year, end_year, active)
values ('e2e0c000-0000-4000-8000-0000000000b1', 'e2e0c000-0000-4000-8000-000000000001', '2026-27', 2026, 2027, true)
on conflict (id) do update set active = true;

-- Two played (scores set) and two upcoming (no scores) matches: the spec needs > 2 cards, one of each.
insert into onzio.matches (
  id, club_id, season_id, date, time, opponent, opponent_short_name, competition, home, venue, address, city, state,
  rose_city_score, opponent_score
)
values
  ('e2e0c000-0000-4000-8000-0000000000c1', 'e2e0c000-0000-4000-8000-000000000001', 'e2e0c000-0000-4000-8000-0000000000b1',
   '2026-09-12', '19:00:00', 'Synthetic Opponent United', 'SOU', 'Synthetic Test League', true, 'Synthetic Stadium', '100 Test Avenue', 'Testville', 'CA', 2, 1),
  ('e2e0c000-0000-4000-8000-0000000000c2', 'e2e0c000-0000-4000-8000-000000000001', 'e2e0c000-0000-4000-8000-0000000000b1',
   '2026-10-03', '18:30:00', 'Placeholder Athletic', 'PLA', 'Synthetic Test League', false, 'Placeholder Park', '200 Sample Road', 'Sampletown', 'CA', 0, 0),
  ('e2e0c000-0000-4000-8000-0000000000c3', 'e2e0c000-0000-4000-8000-000000000001', 'e2e0c000-0000-4000-8000-0000000000b1',
   '2027-03-13', '19:00:00', 'Fixture City FC', 'FCF', 'Synthetic Test League', true, 'Synthetic Stadium', '100 Test Avenue', 'Testville', 'CA', null, null),
  ('e2e0c000-0000-4000-8000-0000000000c4', 'e2e0c000-0000-4000-8000-000000000001', 'e2e0c000-0000-4000-8000-0000000000b1',
   '2027-04-10', '17:00:00', 'Example Rovers', 'EXR', 'Synthetic Test League', false, 'Example Grounds', '300 Demo Street', 'Demoville', 'CA', null, null)
on conflict (id) do nothing;

-- ---------------------------------------------------------------- shop (shop-click-to-field)
-- Rose City Shop page: Home and Away kits, purchase details with four cards, a published map and a partner heading.
insert into onzio.shop_kit_section (id, club_id, surface, kit_variant, eyebrow, title, description, bullet_points, store_note, cta_label, cta_link)
values
  ('e2e0c000-0000-4000-8000-000000000401', 'e2e0c000-0000-4000-8000-000000000001', 'shop', 'home',
   'SYNTHETIC HOME KIT 2027', 'Synthetic Home Jersey', 'A synthetic home kit description for local browser tests.',
   '["Synthetic badge", "Any name and number", "Synthetic patch"]'::jsonb, 'Sold at the synthetic test store', 'Buy now', 'https://shop.example.com/home-kit'),
  ('e2e0c000-0000-4000-8000-000000000402', 'e2e0c000-0000-4000-8000-000000000001', 'shop', 'away',
   'SYNTHETIC AWAY KIT 2027', 'Synthetic Away Jersey', 'A synthetic away kit description for local browser tests.',
   '["Synthetic away badge", "Any name and number"]'::jsonb, 'Away kit sold at the synthetic test store', 'Buy away kit', 'https://shop.example.com/away-kit'),
  ('e2e0c000-0000-4000-8000-000000000403', 'e2e0c000-0000-4000-8000-000000000001', 'home', 'home',
   'SYNTHETIC HOME KIT 2027', 'Synthetic Home Jersey', 'The homepage shop feature for local browser tests.',
   '["Synthetic badge", "Any name and number"]'::jsonb, 'Sold at the synthetic test store', 'Shop now', '/shop')
on conflict (club_id, surface, kit_variant) do update set
  eyebrow = excluded.eyebrow, title = excluded.title, description = excluded.description, bullet_points = excluded.bullet_points,
  store_note = excluded.store_note, cta_label = excluded.cta_label, cta_link = excluded.cta_link;

-- Homepage shop feature photos: ShopKitSectionContainer (and CinematicHome's jersey) render nothing without one.
-- Stored form of onzio_private.replace_shop_photos: url = the asset's storage_path, identity in media_asset_id.
insert into onzio.shop_kit_photos (id, club_id, surface, kit_variant, url, media_asset_id, sort_order)
values
  ('e2e0c000-0000-4000-8000-000000000411', 'e2e0c000-0000-4000-8000-000000000001', 'home', 'home',
   'e2e0c000-0000-4000-8000-000000000001/shop/e2e0c000-0000-4000-8000-000000000115.png', 'e2e0c000-0000-4000-8000-000000000115', 0),
  ('e2e0c000-0000-4000-8000-000000000412', 'e2e0c000-0000-4000-8000-000000000001', 'home', 'home',
   'e2e0c000-0000-4000-8000-000000000001/shop/e2e0c000-0000-4000-8000-000000000116.png', 'e2e0c000-0000-4000-8000-000000000116', 1)
on conflict (id) do update set
  surface = excluded.surface, kit_variant = excluded.kit_variant, url = excluded.url,
  media_asset_id = excluded.media_asset_id, sort_order = excluded.sort_order;

insert into onzio.shop_purchase_details (club_id, heading, cards, cta_eyebrow, cta_text, cta_label, cta_link)
values ('e2e0c000-0000-4000-8000-000000000001', 'Synthetic jersey information',
  '[{"label":"Step one","title":"Synthetic card one","body":"Synthetic body one."},
    {"label":"Step two","title":"Synthetic card two","body":"Synthetic body two."},
    {"label":"Step three","title":"Synthetic card three","body":"Synthetic body three."},
    {"label":"Step four","title":"Synthetic card four","body":"Synthetic body four."}]'::jsonb,
  'Order online', 'Synthetic order footer text.', 'Order now', 'https://shop.example.com/order')
on conflict (club_id) do update set
  heading = excluded.heading, cards = excluded.cards, cta_eyebrow = excluded.cta_eyebrow,
  cta_text = excluded.cta_text, cta_label = excluded.cta_label, cta_link = excluded.cta_link;

-- Stored form (no mapAssetId: the map identity is map_media_asset_id).
insert into onzio.cinematic_shop_content (club_id, content, map_media_asset_id)
values ('e2e0c000-0000-4000-8000-000000000001', jsonb_build_object(
    'mapAlt', 'Synthetic route map', 'mapVisible', true, 'mapCrop', null,
    'sponsorsHeading', 'Synthetic partners', 'sponsorsVisible', true,
    'homeLabel', 'Home', 'awayLabel', 'Away', 'galleryLabel', 'Kit photos',
    'emptyMessage', 'Shop details will be announced soon.', 'leadScale', 80, 'leadTop', 5),
  'e2e0c000-0000-4000-8000-000000000111')
on conflict (club_id) do update set content = excluded.content, map_media_asset_id = excluded.map_media_asset_id;

-- Diverse City classic Shop: one Home kit with every text field and a real Buy link.
insert into onzio.shop_kit_section (id, club_id, surface, kit_variant, eyebrow, title, description, bullet_points, store_note, cta_label, cta_link)
values
  ('e2e0d000-0000-4000-8000-000000000401', 'e2e0d000-0000-4000-8000-000000000001', 'shop', 'home',
   'SYNTHETIC ACADEMY KIT', 'Synthetic Academy Jersey', 'A synthetic academy kit description for local browser tests.',
   '["Synthetic crest", "Synthetic sizing"]'::jsonb, 'Available from the synthetic test store', 'Buy now', 'https://shop.example.com/academy-kit'),
  ('e2e0d000-0000-4000-8000-000000000402', 'e2e0d000-0000-4000-8000-000000000001', 'home', 'home',
   'SYNTHETIC ACADEMY KIT', 'Synthetic Academy Jersey', 'The academy homepage shop feature for local browser tests.',
   '["Synthetic crest"]'::jsonb, 'Available from the synthetic test store', 'Shop now', '/shop')
on conflict (club_id, surface, kit_variant) do update set
  eyebrow = excluded.eyebrow, title = excluded.title, description = excluded.description, bullet_points = excluded.bullet_points,
  store_note = excluded.store_note, cta_label = excluded.cta_label, cta_link = excluded.cta_link;

-- Two photos per surface (site definition: shopPageShows / homeFeatureShows photos: 2). AcademyShopPage returns null
-- without a photo, which collapses the admin's "Desktop Shop page preview" frame.
insert into onzio.shop_kit_photos (id, club_id, surface, kit_variant, url, media_asset_id, sort_order)
select p.id::uuid, 'e2e0d000-0000-4000-8000-000000000001', p.surface, 'home',
  'e2e0d000-0000-4000-8000-000000000001/shop/' || p.asset || '.png', p.asset::uuid, p.sort_order
from (values
  ('e2e0d000-0000-4000-8000-000000000411', 'shop', 'e2e0d000-0000-4000-8000-000000000101', 0),
  ('e2e0d000-0000-4000-8000-000000000412', 'shop', 'e2e0d000-0000-4000-8000-000000000102', 1),
  ('e2e0d000-0000-4000-8000-000000000413', 'home', 'e2e0d000-0000-4000-8000-000000000103', 0),
  ('e2e0d000-0000-4000-8000-000000000414', 'home', 'e2e0d000-0000-4000-8000-000000000104', 1)
) as p(id, surface, asset, sort_order)
on conflict (id) do update set
  surface = excluded.surface, kit_variant = excluded.kit_variant, url = excluded.url,
  media_asset_id = excluded.media_asset_id, sort_order = excluded.sort_order;

-- ---------------------------------------------------------------- About and Club Logo (about-contact-policies, crest sliders)
-- Contact and Policies need no rows: their editors start from starter content when none is saved.
insert into onzio.about_page_content (
  club_id, hero_title, story_paragraphs, feature_image_url, values_heading, values, closing_text, closing_cta_label, closing_cta_href
)
values ('e2e0c000-0000-4000-8000-000000000001', 'About the synthetic club',
  '["Synthetic story paragraph one for local browser tests.", "Synthetic story paragraph two for local browser tests.", "Synthetic story paragraph three."]'::jsonb,
  '', 'Our values',
  '[{"title":"Synthetic value one","description":"Synthetic value description one."},
    {"title":"Synthetic value two","description":"Synthetic value description two."},
    {"title":"Synthetic value three","description":"Synthetic value description three."}]'::jsonb,
  -- The closing button renders (and is stamped) only with a label and an allowed internal link (isAboutContentDestination).
  'Synthetic closing invitation for local browser tests.', 'Contact the synthetic club', '/contact')
on conflict (club_id) do update set
  hero_title = excluded.hero_title, story_paragraphs = excluded.story_paragraphs, values_heading = excluded.values_heading,
  values = excluded.values, closing_text = excluded.closing_text, closing_cta_label = excluded.closing_cta_label,
  closing_cta_href = excluded.closing_cta_href;

-- Crest sliders read features->0 and drag icon_size toward 128 and icon_scale toward 1.55, so feature 0 starts at 60 / 1.
-- Icon images must load (an icon with alt="" is dropped on error); both files ship under public/images/logo/.
-- Five features (the real tenant has several): the Crest features dialog preview shows only .identity-features (the
-- intro and map are hidden by AboutEditor.module.css data-only) at ~300px wide, and must be taller than its frame.
-- Annotated crest and club map artwork use the stored form save_about_editor writes: a relative public-object URL plus
-- the asset identity (media surface 'about'), sized like real artwork.
insert into onzio.club_logo_page_content (club_id, annotated_image_url, annotated_image_asset_id, features, map_image_url, map_image_asset_id, color_cards)
values ('e2e0c000-0000-4000-8000-000000000001',
  '/storage/v1/object/public/onzio-media/e2e0c000-0000-4000-8000-000000000001/about/e2e0c000-0000-4000-8000-000000000113.png',
  'e2e0c000-0000-4000-8000-000000000113',
  '[{"title":"Synthetic crest","description":"Synthetic crest feature for local browser tests. The shield outline stands for a made-up city and its made-up river.","patch_url":"","icon_url":"/images/logo/fifa_logo_white.png","icon_size":60,"icon_scale":1},
    {"title":"Synthetic star","description":"A second synthetic crest feature. One star for a fictional league title won in a season that never happened.","patch_url":"","icon_url":"/images/logo/fifa_logo_white2.png","icon_size":50,"icon_scale":1},
    {"title":"Synthetic stripes","description":"A third synthetic crest feature. Seven stripes, one for each placeholder neighbourhood around the test stadium.","patch_url":"","icon_url":"/images/logo/fifa_logo_white.png","icon_size":56,"icon_scale":1},
    {"title":"Synthetic bridge","description":"A fourth synthetic crest feature. The arch recalls an invented bridge that fans cross on synthetic match days.","patch_url":"","icon_url":"/images/logo/fifa_logo_white2.png","icon_size":52,"icon_scale":1},
    {"title":"Synthetic year","description":"A fifth synthetic crest feature. The founding year under the shield is fictional and exists only for tests.","patch_url":"","icon_url":"/images/logo/fifa_logo_white.png","icon_size":48,"icon_scale":1}]'::jsonb,
  '/storage/v1/object/public/onzio-media/e2e0c000-0000-4000-8000-000000000001/about/e2e0c000-0000-4000-8000-000000000114.png',
  'e2e0c000-0000-4000-8000-000000000114',
  '[{"label":"Synthetic red","image_url":""},{"label":"Synthetic black","image_url":""},{"label":"Synthetic white","image_url":""}]'::jsonb)
on conflict (club_id) do update set
  annotated_image_url = excluded.annotated_image_url, annotated_image_asset_id = excluded.annotated_image_asset_id,
  features = excluded.features, map_image_url = excluded.map_image_url, map_image_asset_id = excluded.map_image_asset_id,
  color_cards = excluded.color_cards;

commit;
