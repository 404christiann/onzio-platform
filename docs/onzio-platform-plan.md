# Onzio Platform — Secure Multi-Tenant Architecture

The [club site architecture decision](site-architecture.md), accepted on
2026-10-20, supersedes this plan's reusable template-family and semantic-theme
choices. Other platform invariants remain. The new model is not implemented by
this documentation change; migration follows its reviewed package ledger.

## Summary

Onzio will be a multi-tenant club website platform serving an expected 5–10 clubs in the first 12 months.

The platform uses:

- one shared Next.js codebase and Vercel deployment
- a dedicated Supabase Pro production project
- a separate Supabase Free staging project with synthetic data
- the existing Stripe account with tenant-aware metadata and webhooks
- passwordless email-code authentication for club owners and admins
- mandatory TOTP/AAL2 for operators only
- operator-only club provisioning and owner transfer; owners may manage admins
- immediate club-content publishing, with operator-managed draft/publish
  versions for presentation configuration only
- private preview access until a subscription becomes active
- a twenty-day public-site grace period measured from paid-through time
- indefinite archival for returning clubs
- Supabase Storage without Supabase Image Transformations
- normalized immutable images served directly without runtime optimization

Rose City is the first production tenant. Its existing Stripe subscription was
migrated in place.

## Locked Decisions

- **Production database:** dedicated Supabase Pro project, separate from Rose City
- **Staging database:** separate Supabase Free project
- **Hosting:** one Vercel project and deployment serving every tenant domain
- **Billing:** existing Stripe account, one subscription per club
- **Club sign-ups:** tier-free native forms and waivers for every club
  once its `signups_v2` flag is on; direct
  Stripe Connect charges on club-owned accounts with no Onzio application fee
- **Rose City:** full tenant migration, including data, storage, admins, domain, and billing
- **Authentication:** passwordless email codes for owners/admins; operator TOTP
- **Authentication email:** Supabase Auth through Resend SMTP from one
  Onzio-owned authentication subdomain
- **Membership:** operators provision clubs and transfer ownership; owners manage admins
- **Publishing:** club-content saves become publicly visible immediately;
  presentation configuration uses operator-only draft/publish versions
- **Billing self-service:** owners use Stripe Customer Portal
- **Pre-payment behavior:** authenticated preview only
- **Payment lapse:** twenty-day public grace measured from paid-through time
- **Offboarding:** archive indefinitely; hard purge is a separate operator procedure
- **Media:** public assets may remain cached after archival
- **Image processing:** never use Supabase runtime Image Transformations
- **Video:** tenant video is delivered through Bunny.net Stream, a
  third-party video CDN; never transcoded in-house on Vercel or Supabase
- **Non-goals:** no self-service signup, AWS, club-content drafts, dual-write
  migration, or immediate hard deletion

## Core Architecture

### Tenant model

Create the following core tables in the `onzio` schema:

#### `clubs`

- `id uuid primary key`
- `slug text unique not null`
- `name text not null`
- `lifecycle onboarding|active|archived`
- `public_access preview|live|grace|suspended`
- `kind customer|demo|test`; only `customer` requires paid access
- `stripe_price_id` as operator-approved per-club Checkout intent
- dormant `tier starter|pro` rollback metadata, never authorization
- safe public branding/runtime fields
- created and updated timestamps

Lifecycle behavior:

- `onboarding`: authenticated preview only
- `active`: public access depends on subscription state
- `archived`: domains detached, public rendering disabled, sessions rejected, and writes blocked

Normal offboarding updates lifecycle to `archived`; it never deletes tenant rows.

#### `club_domains`

- normalized unique hostname
- `club_id`
- `is_primary`
- `verified_at`
- environment (`staging|production`)
- active/inactive state

A club may have multiple aliases but exactly one active primary domain per environment.

#### `club_members`

- composite primary key `(user_id, club_id)`
- role `owner|admin`
- status `active|removed`
- timestamps

Owners can manage content and billing and may add or remove admin memberships
through the governed tenant-bound server route. Admins can manage content only;
ownership transfer remains operator-only.

#### `club_subscriptions`

- primary key `club_id`
- unique Stripe customer and subscription IDs
- Stripe-reported price ID (billing fact)
- dormant tier rollback metadata
- status
- cancellation state
- paid-through timestamp
- last applied Stripe event ID and timestamp
- timestamps

#### `stripe_events`

Immutable webhook event ledger used for idempotency and replay protection.

#### `media_assets`

- `id`
- `club_id`
- storage path
- surface
- media kind
- MIME type
- byte size
- dimensions
- checksum
- creator
- timestamps

Content records reference media assets rather than treating arbitrary URLs as authoritative.

#### Homepage content singletons

Editable homepage content is tenant-scoped and immediately published in v1.
The first section uses `homepage_hero_content` keyed by `club_id` for
headline, intro, and CTA copy. It follows the same public-read and fresh
club-session admin-mutation rules as slideshow and other homepage tables.

The homepage editor redesign adds one atomic, explicitly requested Save homepage
transaction for all changed applicable sections. No autosave or separate publish
step is introduced. User-scoped invoker RPCs `load_homepage` and `save_homepage`
retain content RLS. Private revision tracking notices legacy writers; actor-scoped
operation UUIDs, request hashes and receipts support response-loss reconciliation.
Content/design version conflicts return 409 without automatic transaction retry.
All related writers acquire the same advisory lock before row locks at the
current small tenant scale. Upload preparation stays outside this transaction;
only validated tenant-owned normalized asset references enter it. Storage cleanup
must occur separately after confirmed content changes, through the existing
reference-safe boundary.

The approved editor recovery design keeps unsaved browser drafts locally, scoped
to origin, user and club; it does not add server drafts or change publication
semantics. Persistent browser recovery is a later implementation package.
Detailed contracts and acceptance status: `docs/homepage-editor-redesign-plan.md`.

#### `audit_events`

Append-only records containing:

- actor
- club
- operation
- resource type and ID
- timestamp
- request metadata

Audit payloads must never include passwords, tokens, Stripe secrets, service-role keys, or complete sensitive records.

### Relational tenant integrity

Adding `club_id` to each table is not sufficient. Every relationship between tenant-owned records must include the tenant:

```sql
unique (club_id, id)

foreign key (club_id, related_id)
  references onzio.related_table (club_id, id)
```

This applies to:

- players and player photos
- players, matches, and match statistics
- players, seasons, and season statistics
- goalkeeper statistics
- shop, sponsor, standings, branding, and homepage relationships
- every future tenant-owned association

A record claiming to belong to one club must never reference another club’s record.

Singletons use `club_id` as their primary or unique key. Surface-specific records use composite uniqueness such as `(club_id, surface)`.

### Database schemas and functions

- Exposed application tables live in `onzio`.
- Authorization and entitlement helpers live in unexposed `onzio_private`.
- Storage continues to use Supabase’s `storage` schema.

Every security-definer function must:

- use `set search_path = ''`
- fully qualify every relation
- revoke default execution from `public`
- grant execution only to the roles that require it
- never live in an exposed schema

Generate Supabase TypeScript types from migrations. CI fails when generated types drift from the committed schema.

## Row-Level Security

Enable RLS on every exposed table in the migration that creates it.

Do not apply a blanket policy to all content. Define policies per table,
operation, role, lifecycle, and club access state.

### Tier-free content authorization

`PLAT-102` resolves `PF-002` by deleting
`onzio_private.club_has_feature`. Existing policies retain their feature
parameter as a future re-tiering seam, but the wrappers deliberately ignore it:

```sql
can_read_feature(club_id, feature)   -> can_read_club(club_id)
can_mutate_feature(club_id, feature) -> can_mutate_content(club_id)
```

`ADMIN_TABLE_FEATURES` remains a table-to-domain validation map, not a pricing
gate. Presentation `moduleRegistry.entitlement` values are descriptive legacy
metadata only. `clubs.tier` and `club_subscriptions.tier` remain dormant for
rollback and drive no runtime or RLS decision. New content domains must still
be registered at the server mutation boundary and protected by tenant,
membership, lifecycle, and runtime-access checks.

### Public reads

Anonymous users may read only:

- explicitly public content tables
- rows belonging to a publicly accessible club
- rows belonging to a live or grace-accessible club

Anonymous users may never read:

- club memberships
- subscriptions or Stripe event records
- audit records
- staging uploads
- operational or migration records
- onboarding, suspended, or archived tenant content

Published club content is intentionally public and may be enumerated across
live clubs. Private or draft club content is outside v1. Operator-managed
presentation drafts are a separate protected configuration boundary described
in `docs/phase-9/presentation-system-plan.md`; anonymous reads may resolve only
the current published presentation document.

### Authenticated reads and writes

Content mutations require:

- an authenticated user
- a club session within the 30-day application/RLS freshness window
- active membership for the row’s club
- onboarding access, or an active club lifecycle
- live or grace projected access for customer clubs; demo and test clubs do not
  bill

Owners receive billing access. Admins do not.

No authenticated policy permits writes to `club_members`, `stripe_events`, or operator-only lifecycle actions.

RLS remains authoritative even though the application routes mutations through Server Actions or route handlers. Direct Supabase API requests must be constrained by the same tenant, lifecycle, role, session-freshness, and customer paid-access rules.

Database triggers write audit events for successful mutations, including direct API mutations.

## Tenant Resolution and Request Boundaries

### Host normalization

Tenant resolution:

- lowercases the hostname
- removes a valid local-development port
- removes a trailing dot
- supports verified punycode hostnames
- rejects schemes, paths, credentials, whitespace, malformed labels, and invalid ports
- resolves only verified active records in `club_domains`

Never trust inbound `x-onzio-*`, `Host`, or `Origin` values as tenant authority without normalization and domain lookup.

### Routing

Middleware/proxy resolves the verified domain and rewrites internally to a tenant-specific pathname:

```text
/_clubs/{slug}/{requested_path}
```

The internal tenant path ensures HTML, RSC, metadata, and route caches cannot collide across hosts.

Unknown, unverified, suspended, and archived hosts fail closed.

Authentication, Checkout, Portal, and callback URLs derive from the verified primary domain—not directly from a request-provided origin.

### Club context

The internal contract is:

```ts
type ClubContext = {
  id: string;
  slug: string;
  name: string;
  primaryDomain: string;
  lifecycle: "onboarding" | "active" | "archived";
  publicAccess: "preview" | "live" | "grace" | "suspended";
  kind: "customer" | "demo" | "test";
  stripePriceId: string | null;
  tier: "starter" | "pro";
  role: "owner" | "admin" | null;
};
```

Admin mutation payloads never contain an authoritative `club_id`. The server derives tenant identity from the verified host and session.

## Authentication and Authorization

- Use Supabase passwordless email-code authentication for club accounts.
- Disable self-service signup; sign-in uses `shouldCreateUser: false` and maps
  unknown addresses to the governed explicit support message.
- Bound club sessions to 30 days from the earliest valid JWT `amr` timestamp in
  both application authorization and RLS.
- Require verified TOTP/AAL2 for operator actions, and reject operator TOTP
  assertions older than two hours.
- Provision owners through operator tooling; owners may add or remove `admin`
  memberships through the tenant-bound server route.
- Re-check membership, tenant lifecycle, role, and session age on every
  protected server action.
- Derive the user’s role for the current club only; do not reuse a role from another membership.
- Removed memberships lose access immediately.
- Archived clubs reject existing admin sessions and writes.

Operator TOTP recovery is the approval-gated break-glass procedure in
`docs/phase-12/OPERATOR-TOTP-RECOVERY.md`: manually verify operator identity,
revoke active sessions, replace only the authorized factor, prove fresh AAL2,
and write an append-only audit event. There is no self-service operator
recovery, signup, or owner-transfer UI in v1.

### Transactional authentication email

Supabase Auth sends email codes, invitations, secure email-change, and other
authentication messages through Resend SMTP. The built-in Supabase email
provider is development-only and must not be used for production delivery.

The shared production sender is:

```text
Onzio Accounts <no-reply@auth.onziofutbol.com>
```

`auth.onziofutbol.com` is an Onzio-owned sending subdomain, not a club website
domain. Christian confirmed that he owns `onziofutbol.com` and does not own
`onzio.com`. Configure SPF, DKIM, and DMARC for the owned subdomain without
changing a club's DNS or mail service. Production and staging use separate
scoped Resend credentials and distinct sender addresses on the same verified
subdomain. Secrets live only in the corresponding Supabase Auth SMTP
configuration and never in client code, Git, logs, or chat transcripts.

Every club keeps its own verified website domain. Club sign-in is a six-digit
code flow with the code first in the subject and no magic-link button. The
shared sender does not weaken tenant resolution or permit a caller-provided
redirect.

Initial templates are concise, security-only, and Onzio-branded. They do not
contain marketing content, user-supplied HTML, or an unverified club identity.
Users may belong to multiple clubs, so tenant-specific sender domains or
template branding are not inferred from Auth user metadata. If per-club email
branding becomes a product requirement, implement it later through a
server-controlled Supabase Send Email Auth Hook using verified tenant data.

Keep authentication and marketing delivery separate. Do not use the Auth
sending subdomain for newsletters, match alerts, promotions, or fan email.

Custom SMTP begins at Supabase's default 30-email-per-hour project limit.
Retain the per-user email-code cooldown and return a friendly retry
message for HTTP 429 responses. Do not raise the project-wide limit until
delivery, bounce, complaint, abuse, and onboarding-burst evidence justifies it;
add CAPTCHA before materially increasing the public recovery allowance.

The detailed rollout, verification, cost, approval, and rollback gates are in
`docs/phase-8/resend-smtp-rollout.md`.

## Server Mutation Boundary

Admin pages use validated Server Actions or route handlers.

For every mutation:

1. Resolve the verified tenant.
2. Authenticate the user.
3. Require a fresh club session, or fresh operator TOTP/AAL2 for an operator
   action.
4. Verify active membership and required role.
5. Verify club lifecycle.
6. Verify the club's runtime content access.
7. Validate the payload with Zod.
8. Execute using the user-scoped Supabase session.
9. Return structured success or error state.

Security-critical validation is duplicated with database constraints because a signed-in user can call Supabase directly.

Validate:

- URL protocols
- colors
- structured JSON
- text and array sizes
- media references
- cross-record tenant consistency

Escape tenant-controlled values in generated HTML and metadata.

The service-role client is allowed only in:

- operator provisioning/recovery
- Stripe webhook processing
- Sign-ups submission, status, payment, and Connect projection boundaries
- migration tooling
- media finalization

It must be marked server-only and must not become the general query client.

## Stripe Billing

Stripe is the billing source of truth; Supabase stores a local projection for fast authorization and rendering.

### Checkout and Portal

- Checkout creates only the first subscription.
- Existing subscribers are sent to Customer Portal.
- Owners may update payment methods and view invoices.
- Admins cannot access billing.
- Checkout reads only the resolved customer club's `clubs.stripe_price_id`.
- Portal cancellation and subscription changes are disabled.
- Client-provided Price IDs and legacy tiers are never accepted.

Attach the following metadata to Customers, Checkout Sessions, and Subscriptions:

```text
onzio_club_id
onzio_environment
```

### Configuration validation and verification

- `ONZIO_ENVIRONMENT`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, and
  `STRIPE_PORTAL_CONFIGURATION_ID` are unconditionally required. Every Stripe
  route validates the full set up front through the shared
  `getStripeRuntimeConfig()` and surfaces a fault-specific error code, so a
  bad deploy fails fast and loud on the first Stripe request, not weeks later
  on the one route that needs the missing piece.
- No route may read a required Stripe variable outside the shared runtime
  config. A variable only one route validates can go live unset — checkout
  and the webhook succeed, and the gap surfaces as a customer-facing error
  (production, August 2026: `STRIPE_PORTAL_CONFIGURATION_ID` was set in
  Preview but never mirrored to Production).
- After any Stripe environment-variable change in any Vercel environment, and
  after any Stripe Billing Portal configuration change, run
  `npm run stripe:verify-portal-config` with that environment's variables
  exported. It is read-only: it confirms against the live Stripe API that the
  configured Portal configuration exists, is active, matches the environment's
  mode, and carries the approved capabilities — faults an env-var presence
  check cannot catch.

### Webhook processing

- Verify Stripe signatures against the raw request body.
- Subscribe only to required event types.
- Record each event ID before applying state.
- Reject duplicate and stale events.
- Reject events for another environment.
- Record the canonical Stripe-reported Price even when it differs from intent;
  reconciliation reports the divergence without rejecting the webhook.
- Verify the Stripe customer and subscription belong to the resolved club.
- Retrieve canonical Stripe state for create, update, and invoice events.
- Ignore deletion of an obsolete subscription after a replacement exists.
- Update subscription state, runtime access, and event ledger transactionally.

One club may not have multiple active subscriptions.

### Access behavior

- No subscription: private preview only
- `active`: public site live; `trialing` is unsupported and rejected
- first `past_due`: store `grace_ends_at = paid_through + 20 days`
- after paid-through and before grace ends: public grace, with content editing
  still available to active club members
- terminal status after grace: public suspended
- archived club: suspended regardless of billing

The daily lifecycle cron emits idempotent day-7/day-17 warning audits, keeps
reconciliation independently flag-controlled, and moves only overdue customer
clubs to suspended after day 20. Demo and test clubs never require a
subscription. A heartbeat reports clean/failure runs and detects silence.

### Rose City subscription

Rose City’s existing Stripe customer and subscription remain intact. Rose City
is `kind = 'demo'`, so billing does not gate its content. Its existing Price is
recorded as a Stripe fact without becoming a global Checkout allowlist.

During migration:

1. Create Rose City as an Onzio club.
2. Attach its Onzio club/environment metadata to the existing Stripe objects.
3. Reconcile the subscription into `club_subscriptions`.
4. Verify the platform webhook reflects the same subscription ID.
5. Disable the legacy webhook only after platform verification.

No refund or new Checkout is required.

## Native Club Registrations and Direct Payments

> **Historical.** Sign-ups (`onzio.forms`, `lib/signups/`) replaced this system,
> and SIGNUPS P10-2 removed its code, its public `/register` pages and its expiry
> cron. The old tables and database functions stay until a later migration. The
> direct-charge and Connect account rules below still apply to Sign-ups,
> except that a form with a spot limit takes cards only.

Native registration intake supersedes the earlier external-link-only boundary
and is available to every club without a tier gate. Forms are tenant-owned and may run
independently, with typed core/custom fields, one or more USD price options,
an admin-editable required waiver, and an explicit participant mode:
`minor_only`, `adult_only`, or `both`. A `both` form begins with a required
minor/adult choice and renders only the matching core/scoped fields. The
resolved `minor|adult` participant type is stored on each registration so
notifications and exports remain correct if the draft definition later
changes. One waiver acceptance applies to either branch, and a combined CSV
keeps both branch columns with non-applicable values blank.

Programs and tryouts may opt into one native form through a nullable
`registration_form_id`. The relationship is tenant-safe at the database
boundary through composite `(club_id, registration_form_id)` foreign keys.
Public queries resolve only linked forms whose status is `open`; that native
form opens in `RegistrationCtaButton` and takes CTA precedence. A missing
reference, or one whose form is draft or closed, preserves the existing
program external CTA and tryout external-link/mailto behavior exactly. This is
an explicit per-entry opt-in: adding the capability does not change any club's
site, and form status never gets inferred from the program or tryout status.

The registration security model is:

- anonymous visitors may read only open definitions for publicly accessible
  clubs
- submitted answers, contact details, payment references, and delivery state
  have no anonymous access
- owners and admins with a fresh passwordless AAL1 club session may manage
  their own club's definitions, manage its Connect account, and read its
  registrant records; no club-facing MFA step-up is required
- all submission/payment-state writes are server-mediated and terminate in
  database constraints or service-role-only private functions
- tenant identity, price, amount, fields, waiver, connected account, lifecycle,
  and form status are resolved from server/database state, never trusted from
  the browser
- status polling uses a random opaque token whose SHA-256 hash is stored; the
  response exposes only `pending|paid|refunded|expired`

Each club connects a club-owned Stripe account. Registration Checkout Sessions
are direct charges created on that connected account with dynamic `price_data`,
USD currency, dynamic payment methods, and no `application_fee_amount`,
destination, or transfer. Onzio subscription billing remains a separate Stripe
integration and ledger concern.

The Connect webhook has its own route and signing secret. It retrieves canonical
connected-account objects, verifies account/club/environment/session/form/
registration/amount metadata, and atomically projects
`checkout.session.completed`, `charge.refunded`, and `account.updated` through
the existing immutable `stripe_events` ledger. Browser redirects never mark a
paid registration. A pending row exists before Checkout; $0 registrations are
completed server-side without Stripe. Query-time expiration excludes pending
rows after 24 hours even if the cleanup cron has not run.

The current review implementation is deliberately limited to local Supabase and
Stripe test mode. When a Resend API key and verified sender are configured, the
registrant receives confirmation at the submitted address and active club owners
receive a separate notification at addresses resolved live from club membership
and Supabase Auth. Email acceptance or failure is recorded independently and
never changes paid registration state. Enabling production Connect accounts,
deployment, or club-specific CTA placement requires separate review and approval.

That separate live-mode review happened 2026-08-26/27 and its plan was
executed: the three deliberate test-mode-only gates were lifted, a
backward-compatible migration re-scoped the registration RPCs to
`test`/`production`, a live Connect webhook was registered, and the code was
deployed via the narrow cherry-pick branch `hotfix/registration-live-mode-prod`
(see `HANDOFF.md` (onzio-ops)). However, the first live "Connect to Stripe" click then
failed on a prerequisite outside this repo entirely: Stripe's one-time
**platform Connect profile questionnaire**
(<https://dashboard.stripe.com/connect/settings/profile>), which live
`accounts.create()` requires and test mode never enforces. As of 2026-08-26
that questionnaire is **pending Christian's completion** — it is NOT yet
confirmed done, and live Connect onboarding remains blocked (no code change
needed) until it is. Track and update its status in
`docs/stripe-live-go-live-checklist.md` ("Platform state record"), which now
also carries the permanent first-time-live Stripe checklist this gap
motivated.

## Secure Media Pipeline

### Storage strategy

Use:

- private `onzio-upload-staging` bucket for temporary raw uploads
- public `onzio-media` bucket for validated normalized assets

Paths use:

```text
{club_id}/{surface}/{asset_uuid}.{extension}
```

Never overwrite a published object in place. Replacements receive a new UUID path. Update the content reference first, then remove the old object. Queue cleanup if deletion fails.

Published objects use immutable cache headers because the URL changes with the asset.

Previously public assets may remain accessible through old URLs or third-party caches after archival. They are not treated as confidential.

### Upload flow

1. A fresh club-admin session requests upload authorization.
2. Server verifies membership, lifecycle, runtime content access, surface,
   type, and claimed size.
3. Browser uploads directly to the private staging bucket with a short-lived signed authorization.
4. A Node handler downloads the object.
5. Inspect the actual file signature; do not trust browser MIME or extension.
6. Process the asset with Sharp.
7. Write the normalized result to `onzio-media`.
8. Create `media_assets` and update the content reference transactionally.
9. Delete the staging object.
10. Remove abandoned staging objects older than 24 hours.

Finalization must be idempotent and safe to retry.

### Photograph rules

- input: JPEG, PNG, or WebP
- maximum raw size: 15 MB
- maximum decoded dimensions: 6000×6000
- strip EXIF and metadata
- correct orientation
- resize to a maximum 2400px long edge without upscaling
- store as WebP at quality 82

### Logo and graphic rules

- input: PNG or WebP
- maximum raw size: 5 MB
- maximum decoded dimensions: 6000×6000 and 36 MP, the same ceiling as photos and the `media_assets` check
- resize to fit a 2400px long edge without upscaling
- decode with `failOn: "error"`
- preserve transparency
- strip metadata
- keep optimized PNG when WebP would be larger
- reject SVG, GIF, executables, corrupt files, signature mismatches, and decompression-bomb dimensions

### Image delivery

Do not carry Rose City’s custom Supabase image loader into Onzio.

No platform page may request:

```text
/storage/v1/render/image/
```

Serve every normalized photograph and graphic directly from its immutable
source URL. Set Next image delivery to `unoptimized: true` globally so a
runtime optimizer quota or service outage cannot remove imagery from the site.
The exact Supabase origin allowlist remains enforced.

Every critical public and admin image surface must replace origin failures with
an intentional, layout-preserving fallback:

- player and staff photography uses initials
- shop, About, slideshow, and trophy photography uses a branded unavailable
  panel
- logos and crests use a neutral mark or monogram
- purely decorative images may hide without collapsing surrounding layout

Normal-health monitoring treats any unexpected fallback as a failure. Separate
source-failure tests require those fallbacks and prohibit broken-image chrome.

Initial Next image configuration:

```ts
unoptimized: true
deviceSizes: [640, 828, 1080, 1440, 1920]
imageSizes: [32, 48, 64, 96, 128, 256, 384]
qualities: [70, 80]
minimumCacheTTL: 2678400
```

Restrict `remotePatterns` to the exact Onzio Supabase host and:

```text
/storage/v1/object/public/onzio-media/**
```

Monitor:

- Supabase storage and cached egress
- asset count and bytes per club
- failed processing
- abandoned staging objects
- unexpected public fallbacks and failed image requests

If direct-delivery bandwidth or page weight becomes expensive, generate
responsive variants during upload. Do not return to Supabase runtime
transformations or make a runtime optimizer a rendering dependency.

## Video Pipeline

Accepted 2026-07-31 (`DCFC-D105`) as part of the Diverse City FC epic. Video
is a distinct capability from the photograph/graphic pipeline above and does
not reuse it.

### Decision

- Tenant video (hero background clips, story/reel sections, and similar) is
  delivered through a third-party video CDN, **Bunny.net Stream**, not
  transcoded or streamed in-house.
- Onzio never runs video encoding inside Vercel serverless functions.
  Encoding video is CPU/memory/time-intensive in a way that does not fit the
  serverless request/response model — the same class of constraint that
  previously required moving Sharp/libvips-dependent work out of
  request-serving code paths for images, except heavier. Vercel and Supabase
  Storage bandwidth pricing is also uncompetitive against a purpose-built
  video CDN once video is a real workload (Supabase Storage egress is
  $0.09/GB uncached; Vercel Blob transfer is $0.05/GB; Bunny.net Stream
  bandwidth is $0.01/GB with free standard H.264 encoding), so self-hosting
  raw video files through the existing image-style pipeline is rejected on
  both engineering-fit and cost grounds, not preference alone.
- This does **not** extend or replace the existing `behind_the_rose_section`
  YouTube-embed pattern (`lib/homepage-content.ts`'s
  `normalizeYouTubeEmbedUrl()`), which remains valid for tenants that prefer
  a standard YouTube player embed for a documentary-style content section.
  Bunny.net Stream is for tenants that need a true full-bleed, autoplaying,
  branded background video, which an iframe embed cannot do cleanly.
- Rose City's existing homepage hero video is a hardcoded,
  `club.slug === "rose-city"` legacy special case in `components/Hero.tsx`
  (a raw Supabase Storage URL baked into the component), not a reusable
  capability. This pipeline does not retrofit Rose City; migrating Rose
  City's hero onto the new capability is a separate, explicitly
  future decision, not authorized by this amendment.

### Upload and delivery flow (high level; exact limits are Phase 2 detail)

1. A fresh club-admin session requests upload authorization for a video field,
   using the same membership/lifecycle/runtime-access/surface checks as the
   photograph flow.
2. The browser or server uploads the source file to Bunny.net Stream via its
   API (not through Supabase Storage staging).
3. Bunny.net Stream performs standard H.264 encoding (free tier) and
   generates a poster/thumbnail.
4. Onzio stores the returned video identifier/playback URL and poster
   reference on the owning content row (e.g. a `video_asset_ref`-style
   column), not in `onzio.media_assets` — Bunny-hosted video is a distinct
   reference type from Supabase-hosted `media_assets` rows and must not be
   conflated with the image pipeline's tenant-safe composite foreign keys.
5. Public pages request video directly from Bunny.net's delivery URL;
   Vercel/Next.js never proxies or transforms video.
6. Replacing a club's video re-runs the same flow and updates the reference;
   old Bunny.net assets are deleted analogous to the image pipeline's
   replacement-then-cleanup order (update the reference first, then remove
   the old asset).

### Explicitly deferred to `DCFC-201`/`DCFC-202`

- Accepted file formats, maximum file size, maximum duration, and dimension
  limits (the video-equivalent of the photograph pipeline's 15MB/6000px
  rules).
- Whether poster images are club-uploaded or Bunny-auto-extracted by
  default.
- Whether Bunny.net API credentials are a single Onzio-wide account (billing
  consolidated at the operator level) or provisioned per-tenant — default
  to a single Onzio-wide account unless a concrete reason emerges to
  isolate per tenant, consistent with the platform's one-shared-deployment
  posture elsewhere.
- Monitoring: whether video delivery failures get the same deliberate
  layout-preserving fallback treatment already required for images.

## Provisioning, Archival, and Purge

### Provisioning

Operator tooling creates atomically:

- club
- verified primary domain
- owner membership
- onboarding lifecycle
- preview access

An existing Auth user may be added to another club without duplicating the user.

Slug, domain, membership, or Auth failure rolls back the entire operation.

### Archival

Archival:

- detaches public routing
- rejects sessions and writes
- preserves database records and media
- stops or cancels billing according to the offboarding workflow
- records an audit event

Reactivation restores the same club identity and content but requires valid billing before public launch.

### Hard purge

Hard purge is not available through normal application routes.

It requires:

- an export
- explicit operator invocation
- exact typed club confirmation
- ordered deletion
- a final audit record outside the purged tenant data

## Delivery Phases

### Phase 0 — Red contract baseline

The tests-only harness in this repository defines the platform contract before implementation.

Current required gates:

- TypeScript test harness passes
- contract suites fail for missing modules
- architecture suites fail for missing platform configuration
- database suites fail for missing local migrations/schema
- no skipped, todo, or focused tests
- no application implementation exists yet

### Phase 1 — Bootstrap and threat model

- Copy Rose City source without `.git`, dependencies, or build artifacts.
- Preserve the red contract suite.
- Inventory all tables, relationships, reads, writes, storage paths, routes, and public/private fields.
- Read-only introspect the current Rose City production schema.
- Create an access matrix for anonymous, admin, owner, operator, webhook, media processor, and migration actors.
- Initialize local Supabase and environment documentation.
- Verify the Rose City baseline still builds and its existing tests pass alongside the intentional red platform contracts.

### Phase 2 — Database security foundation

- Create `onzio` and `onzio_private`.
- Create core, content, billing, audit, and media schema.
- Add explicit grants and RLS.
- Add composite tenant constraints.
- Add storage buckets and policies.
- Add audit triggers.
- Seed Alpha and Bravo tenants with owners, admins, tiers, lifecycle states, and media fixtures.
- Generate TypeScript types.

Gate:

- schema and database contract tests become green
- cross-club RLS/storage tests become green
- application contracts remain red

### Phase 3 — Atomic tenant conversion

- Add hostname normalization and domain resolution.
- Add tenant-specific internal routing.
- Add `ClubContext`.
- Add feature/lifecycle helpers.
- Convert all reads to explicit tenant scope.
- Convert all admin writes to validated server mutation boundaries.
- Convert storage references to media assets.
- Switch Supabase clients to `onzio` only after all reads and writes are tenant-aware.

Gate:

- tenant, cache, authorization, and feature contracts become green
- two local clubs show isolated content

### Phase 4 — Secure media pipeline

- Implement staging uploads and signed authorizations.
- Implement validation and Sharp normalization.
- Implement `media_assets`.
- Replace Supabase transformation URLs.
- Configure direct delivery of normalized immutable images.
- Add retry, replacement, and cleanup behavior.
- Add usage monitoring.

Gate:

- media contracts become green
- static scan finds no Supabase transformation URL
- every image bypasses runtime optimization
- large photographs remain bounded by upload normalization
- source failures render deliberate fallbacks without broken-image chrome

### Phase 5 — Authentication and operator workflows

- Add passwordless club email-code sign-in.
- Add mandatory operator TOTP/AAL2.
- Add role and lifecycle enforcement.
- Add operator provisioning.
- Add archive/reactivate/purge tooling.
- Document and rehearse the manual operator TOTP break-glass recovery and audit
  evidence path; do not expose self-service operator recovery.

Gate:

- auth, membership, provisioning, and archival contracts become green

### Phase 6 — Stripe billing

> Historical delivery record. `PLAT-102` supersedes the tier mapping and
> seven-day lifecycle design while retaining the secure webhook foundation.

- Add allowlisted tier mapping.
- Add first-subscription Checkout.
- Add Customer Portal.
- Add idempotent tenant-aware webhook.
- Add subscription/runtime projection.
- Add preview, live, grace, and suspended behavior.

Gate:

- Stripe and subscription contracts become green
- duplicate, stale, foreign, mismatched, and obsolete events are rejected

### Registration feature track — native forms and club payments

- Add tenant-scoped form, field, price, Connect, and submission records.
- Add Standard Account Links onboarding and direct connected-account Checkout
  in Stripe test mode with zero platform fee.
- Add separate Connect webhook projection, passive refund state, real recipient
  email outcomes, expiration cleanup, admin management/CSV, and public modal/status
  polling.
- Keep Rose City and Diverse City wiring outside the generic feature change.

Gate:

- local database, contract, architecture, unit, and build checks are green
- no production/live key, hosted Supabase, deployment, domain, or tenant-specific
  mutation is performed
- manual review approves the generic workflow before club-specific wiring

### Phase 7 — Staging gate

Deploy a protected Vercel staging environment against:

- Supabase Free staging project
- Stripe test mode
- synthetic clubs only

Exercise:

- domains and cache isolation
- club email-code sign-in and operator TOTP
- role enforcement
- uploads and image processing
- Checkout and Portal
- webhook retry/order behavior
- per-club Price intent and customer/demo/test behavior
- suspension
- archive/reactivation
- rollback

Production migrations cannot run until staging passes.

### Phase 8 — Rose City migration

Before migration, tell the Rose City admin to stop all website updates and record the freeze time.

Then:

1. Back up/export database rows, Auth mapping, and storage inventory.
2. Import existing media through an offline processor without Supabase Image Transformations.
3. Normalize large photographs and preserve suitable transparent graphics.
4. Generate versioned paths and media asset records.
5. Transform and import tenant-scoped data.
6. Validate relationships, counts, checksums, and representative renders.
7. Validate Rose City privately on the platform.
8. Reconcile the existing Stripe subscription.
9. Switch the domain and webhook.
10. Run public, admin, media, and billing smoke tests.

Keep the legacy deployment and database unchanged and read-only through the rollback window.

If acceptance fails, restore domain routing while admin writes remain frozen.

### Phase 8 closeout — production authentication email

- Verify `auth.onziofutbol.com` in Resend with isolated SPF, DKIM, and DMARC
  records.
- Create separate least-privilege staging and production SMTP credentials.
- Configure and verify staging Supabase Auth SMTP first.
- Configure production Supabase Auth SMTP only after staging invitation,
  recovery, callback, password, and MFA acceptance passes.
- Verify Rose City owner recovery from an address outside the Supabase
  organization team.
- Keep the initial Supabase custom-SMTP rate limit at 30 emails per hour and
  verify friendly cooldown/rate-limit behavior.
- Record delivery evidence without recording links, tokens, SMTP credentials,
  or full message bodies.

Gate:

- Auth email reaches non-team recipients through Resend
- invitation and recovery links return to the verified tenant domain
- expired, reused, forged, and cross-tenant redirects fail closed
- club sign-in succeeds by code without a password; operator actions still
  require fresh TOTP/AAL2
- bounce/complaint visibility and an SMTP rollback procedure are verified

### Phase 9 — Versioned presentation system

Implement the approved presentation architecture in
`docs/phase-9/presentation-system-plan.md`.

- Make `onzio-platform` the source of truth for the shared presentation
  package, schema, registries, readiness evaluator, and operator builder.
- Extract Rose City with visual parity as neutral template `cinematic@1`.
- Extract the approved Deportivo visual system as neutral template
  `heritage@1`.
- Store immutable presentation documents with draft and published pointers
  while keeping club content in normalized tables.
- Use semantic theme tokens and curated font packs.
- Allow operators to compose registered sections and navigation.
- Keep Stripe entitlement, enabled modules, section placement, and content
  readiness distinct.
- Enforce provenance and prohibit placeholders/sample content in production.

Gate:

- both templates pass approved desktop/mobile visual parity
- draft, preview, publish, rollback, template switching, RLS, and tenant
  isolation pass
- New tenants render entirely through published presentation-template
  resolution, with no tenant-identity branches. `clubhouse@1` (Lions) is the
  worked precedent: it resolves via
  `club.presentationTemplateKey === "clubhouse@1"`, never a club slug.
- Rose City continues rendering and operating correctly, but **retains six
  documented legacy `club.slug === "rose-city"` branches** that predate the
  presentation system and have not been extracted. This is the honest
  achieved scope of Phase 9, corrected on 2026-08-01 — the gate previously
  claimed Rose City had no tenant-specific presentation special cases, which
  was not true. The remaining branches are enumerated with a per-branch
  extractability assessment in `docs/platform-findings.md` (`PF-001`).
  Extracting them is deliberately deferred: one is blocked on unbuilt video
  infrastructure (`PF-005`), one is a clean template extraction, and three
  require new normalized content domains. A seventh occurrence — the dead
  `ShopHero` branch in `app/(public)/shop/page.tsx`, unreachable because
  `SHOW_SHOP_HERO` is the constant `false` — was removed on 2026-08-01
  rather than documented, since it rendered for no club at all.

  This gate does **not** license adding new slug branches. Rose City's are
  a documented legacy debt with a named register entry; new tenants,
  including Diverse City, must define a neutral reusable template or
  registered template capability instead.

### Phase 10 — Prospect automation

- Normalize intake and record explicit provenance.
- Recommend a template with reasons and allow operator override.
- Generate a self-contained, pinned, Pro-first sales artifact.
- Begin with the Starter/Pro selector expanded and keep both query states
  shareable.
- Use only operator-approved placeholders and label them as sample.
- Produce a desktop/mobile validation and review package.
- Never publish an artifact or import production data without explicit
  operator approval.
- Reject sample, unresolved, or placeholder-backed production imports.

Gate:

- generated artifacts remain sample-only and isolated from production
- Starter and Pro pass in both directions on desktop and mobile
- provenance and publication approval are machine-enforced

### Phase 11 — New club rollout

- Provision through audited operator tooling.
- Keep each tenant in authenticated preview.
- Verify owner email-code access and operator TOTP boundaries.
- Verify content, media, and the approved published presentation.
- Confirm subscription state and customer editing entitlements.
- Verify owner/admin email-code delivery through Resend.
- Attach and verify domains.
- Launch publicly only after all gates pass.

## Verification and Acceptance

### Required security scenarios

- Alpha cannot read private Bravo data.
- Alpha cannot insert, update, delete, upload, or reference Bravo records.
- Composite foreign keys reject cross-club relationships.
- Forged club IDs, hosts, origins, headers, paths, and return URLs fail closed.
- Anonymous users see only content for clubs whose projected public access is
  live or within the approved public grace window.
- Preview, suspended, and archived clubs do not render publicly.
- AAL1 club sessions may access only their tenant-scoped authorized admin
  surfaces; stale sessions and nonmembers fail closed.
- Removed users lose access.
- Auth email uses the Onzio authentication subdomain rather than a club or
  marketing sending domain.
- Email-code delivery reaches approved non-team recipients.
- Reused, expired, forged, and caller-supplied codes/redirects fail closed.
- Auth-email rate limits produce a safe retry response without revealing
  whether an arbitrary address exists.
- Admins cannot access billing.
- Active club members can mutate tenant-scoped content without tier gates;
  customer clubs may edit while projected access is live or grace, and lose
  mutation access only when suspended.
- Direct Supabase requests remain constrained by RLS and database constraints.
- Audit records are immutable and contain no secrets.

### Required Stripe scenarios

- valid first Checkout
- existing customer Portal flow
- client-supplied Price or tier input is rejected
- configured per-club Price intent is used for first Checkout
- cancel at period end
- `past_due` retry period
- twenty-day grace after paid access ends
- terminal suspension
- duplicate webhook
- stale/out-of-order webhook
- environment mismatch
- customer mismatch
- arbitrary canonical webhook Price is retained as Stripe fact while the
  configured club Price intent remains unchanged
- obsolete subscription deletion
- transaction rollback
- Rose City subscription reconciliation without changing its subscription ID

### Required media scenarios

- valid JPEG, PNG, and WebP
- transparent graphics
- portrait, landscape, square, and small images
- exact size/dimension boundaries
- MIME spoofing
- SVG/script input
- corrupt/truncated media
- oversized upload
- decompression-bomb dimensions
- cross-club path
- missing entitlement
- archived club upload
- failed database finalization
- idempotent retry
- replacement cleanup failure
- abandoned staging cleanup
- no Supabase Image Transformation URLs
- no request depends on `/_next/image`
- desktop and mobile browser checks cover every public image surface and
  require direct URLs with positive `naturalWidth`
- unexpected fallbacks fail normal-health checks
- simulated local and Supabase source failures render deliberate fallbacks
  without broken-image chrome

### Required migration scenarios

- source/destination row-count reconciliation
- tenant relationship integrity
- storage object count and checksum reconciliation
- representative visual comparison
- idempotent import
- missing media failure
- duplicate record failure
- corrupt media failure
- relationship mismatch failure
- rollback readiness

### CI

CI ultimately runs:

```text
supabase start
supabase db reset
npm test
npx tsc --noEmit
npm run lint
npm run build
```

The platform is accepted when:

- every contract, database, architecture, and legacy regression test is green
- two synthetic clubs remain isolated end to end
- staging passes all security and billing flows
- Rose City serves successfully from Onzio with its data, media, admins, domain, and existing subscription intact


## cinematic@2 Tickets owner — 2026-10-13

The Tickets destination uses tenant-scoped cinematic_tickets_content with seven composite tenant/media foreign keys and its own revision/actor receipt transaction. Homepage owns shared prices and match wording; Schedule owns actual fixtures. Tickets owns page copy, graphics and the optional external HTTPS purchase URL. Existing feature/session/lifecycle authorization and reference-safe retirement apply. Schema/API/local verification are documented in docs/rose-city-tickets-2027-implementation.md. Registration/Connect/subscription owners are preserved. Hosted rollout remains separately approved.


### Cinematic revision2 Shop ownership (2026-10-13)

Shop settings/map now participate in the existing Shop transaction/revision and
actor-scoped save receipts. The cinematic-only singleton has tenant/media FKs,
RLS, strict settings/crop validation and reference-safe retirement; persisted map
URLs are forbidden. Separate Homepage ownership and every other template retain
the existing contract. Shared public/admin renderer and local verification:
`docs/rose-city-shop-2027-implementation.md`.


### RC2027-CHICK-FIL-A / RC2027-STADIUM — complete locally (2026-10-13)

Accepted authentic visitor-page designs and supplied typography implemented with
two user-requested page workers and main-owned atomic integration. Public/admin
routes, independent content/revision/receipt/media contracts, guarded local
migrations/import and editors pass desktop/phone-width persistence and normal
upload checks. Full suite222 files/1999 tests, final build/lint/types pass. See
docs/rose-city-stadium-food-2027-design.md and the two scoped implementation
ledgers for final evidence. Physical-device/VoiceOver and existing release gates
remain open; no hosted mutation or deployment.


## First-party page telemetry (sponsor analytics) — TELEMETRY-01 design (2026-11-18)

Rose City's owner wants sponsor-facing traffic numbers. Onzio records them
itself: no third-party analytics vendor, no cookies, no raw IP addresses. The
existing `/admin/analytics` is team performance and stays as it is; traffic
gets its own admin page in P3.

### Paid add-on gate

Telemetry is a paid add-on, sold to Rose City only for now. It is OFF for
every club by default, including right after the migration.

- `onzio_private.club_addons (club_id, addon, granted_at)`: a row means the
  add-on is on. `addon` allows only `'telemetry'`. The migration inserts
  nothing.
- `onzio_private.club_has_addon(club_id, addon)` is the single reader. It is a
  security definer, exposed as the invoker wrapper `onzio.club_has_addon`. Any
  add-on name other than `'telemetry'` raises `UNKNOWN_CLUB_ADDON` instead of
  returning false, so it can never quietly become a content gate.
- Add-ons are not tiers, and the names avoid PLAT-102's deleted
  `club_has_feature` on purpose. The tier-free rule stands:
  `can_read_feature` / `can_mutate_feature` still ignore features, and nothing
  in RLS calls `club_has_addon`.
- The real gate is `record_page_event`. For a club without the add-on it
  returns `not_entitled` before writing any salt, rate window or event.
- The beacon route and the club layout (which mounts `PageBeacon` only for
  entitled clubs) skip early through a 60-second per-instance cache. That is
  only an optimisation.
- Operators turn the add-on on with
  `scripts/operator-sql/rose-city-telemetry-enable.{rehearsal,commit}.sql`.
  Each file is one transaction: guards, an idempotent insert, one audit event
  (`manual.club_addon_grant`), and a read-back row with `all_ok`. Turning it
  off later is a separate audited delete.

### Data model

- `onzio.page_events`: one row per accepted event. Columns: `club_id`,
  `occurred_at`, `local_date` (the club's own day, from `clubs.time_zone`),
  `event_type`, `visitor_hash`, `visit_id`, `is_entry`, `path`,
  `referrer_host`, `source_type` (`direct | search | social | referral |
  campaign | internal`), `utm_source/medium/campaign/content/term`, `device`
  (`mobile | tablet | desktop`), `country` (ISO-2), `city`, `is_staff`. There
  is no IP, user-agent, user id or full referrer URL column. Private link
  tokens are replaced before the event is signed (`normalizeBeaconPath`, using
  the shared `lib/analytics-redaction.ts`), so `path` holds `/waiver/[token]`
  and `/signup/status/[token]`, never the token. RLS: a club's
  active owners and admins may read their own club's rows. Nobody gets
  insert/update/delete grants; the only writer is the definer function below.
  The table is club-owned, so `purge_archived_club` lists it.
- `onzio_private.page_visitor_salts (club_id, salt_day, salt)`: one random
  32-byte salt per club per local day, created by the first event of the day.
  Earlier days' salts are deleted then. After that, nobody (Onzio included)
  can link a visitor across days.
- `onzio_private.page_event_rate_windows`: per-minute counters for the
  database rate limit. Four kinds of bucket: `'*'` (the club), a salted
  visitor hash, a salted network hash under an `n:` prefix (an IPv4 address or
  an IPv6 /64), and, for IPv6 only, a salted wide network hash under a `w:`
  prefix (the /48). TELEMETRY-02 adds two heartbeat buckets: `h:*` (the club's
  heartbeat budget) and a salted network hash under an `hn:` prefix (the /48
  when present, else the address or /64). A club's counters older than five minutes are pruned each
  time its new minute opens.
- `onzio_private.page_event_drop_counts (club_id, local_date, reason,
  dropped)`: how many events the abuse limits dropped, per club, club-local
  day and reason (`network`, `visitor`, `club`, and, from TELEMETRY-02,
  `heartbeat`). Every `rate_limited` answer
  after the add-on gate adds one, so the P3 report can say how many views the
  limits dropped instead of undercounting silently. RLS on, no API grants,
  cascades with the club. It holds no visitor, network or event data, so
  removing the add-on does not clear it; the retention cron deletes it after
  90 days.
- `onzio_private.telemetry_ingest_keys`: one row, a random 32-byte HMAC key
  generated by the migration itself (so it is never in the repository). RLS is
  on and no API role has any grant. It signs every write (see "Abuse limits
  and authority").
- TELEMETRY-02 (`20261121230000_page_telemetry_rollups.sql`) widens
  `page_events` to four event types (`view`, `logo_seen`, `click`,
  `heartbeat`) with `sponsor_id` (set exactly for `logo_seen` and `click`, no
  foreign key, so deleting a sponsor is never blocked) and `engaged_ms` (set
  exactly for `heartbeat`, 1,000 to 60,000).
- TELEMETRY-02 adds three daily rollup tables, filled by a Vercel cron and
  kept indefinitely (they hold no visitor ids, visit ids or network data):
  `onzio.page_daily_totals` (views, visitors, visits, entries, engaged
  milliseconds, engaged visits, dropped, dropped heartbeats),
  `onzio.page_daily_breakdowns` (views,
  visitors and engaged milliseconds per path, source, device, country, city,
  referrer, `utm_campaign` and `utm_source`; a missing country or city is
  `unknown`) and `onzio.sponsor_daily_rollups` (logo views, logo viewers and
  clicks per sponsor). RLS and grants match `page_events`: a club's owners and
  admins with a fresh session read their own club's rows, and nobody has a
  write grant. Staff events are excluded everywhere. `visitors` counts distinct
  visitor ids over page `view` rows only (a visitor with only heartbeats or
  sponsor events is not counted). `dropped` sums the drop counts of the view
  and sponsor reasons (`network`, `visitor`, `club`); `dropped_heartbeats` sums
  the `heartbeat` reason, so lost time-on-page never reads as lost page views.
  `visitors` is per day by
  design (salts rotate daily), so a report must never add days into "monthly
  unique visitors". Admin pages and the sponsor PDF read rollups only, never
  raw events.

### Event shapes

The beacon body is JSON sent with `navigator.sendBeacon` (no preflight), at
most 2 KB: `{ "t": "view", "p": "/schedule", "r": "<document.referrer>",
"q": "<location.search>" }`. The server extracts only the referrer host and
the five `utm_*` values. It derives device from the user agent, geography from
`x-vercel-ip-country` / `x-vercel-ip-city`, the tenant from middleware's
verified `x-onzio-club-id`, and staff from middleware's verified
`x-onzio-user-id`. P1 accepts `view`. TELEMETRY-02 makes the body a strict
discriminated union on `t` (`lib/telemetry/beacon-contract.ts`, pure zod and
types so the site package can import it):

- `{ "t": "view", "p", "r"?, "q"? }`, unchanged.
- `{ "t": "logo_seen", "p", "s": ["<sponsor uuid>", ...] }`, 1 to 10 distinct
  ids: the logos at least 50% visible for at least 1s, once per logo per page
  view. The database keeps only ids that are that club's sponsors; if none are,
  it answers `unknown_sponsor` and writes nothing. One beacon writes one row
  per kept sponsor, sharing one visit.
- `{ "t": "heartbeat", "p", "e": <ms> }`, an integer from 1,000 to 60,000: the
  visible time since the last heartbeat (P4 sends one about every 15s while the
  tab is visible). A heartbeat is accepted only into an open visit that began
  with a `view` from the same visitor (latest event within 30 minutes; accepted
  heartbeats keep it fresh, so long reads stay open); otherwise the database
  answers `no_visit` and writes nothing, not even a salt.

`click` is never a beacon: `GET /r/<sponsor>` on the club host writes it (see
P2). Views, `logo_seen` and `click` spend the network, wide network, visitor and
club caps once each, however many rows they write. A heartbeat spends only the
visitor cap, its own per-network cap (1,200 a minute) and its own club-wide
heartbeat budget (6,000 a minute), so time-on-page traffic can never use page
views' budget.
Only a `view` can start a visit as an entry; `logo_seen` and `click` join the
open visit or start one that is not an entry; a heartbeat never starts one.

### Privacy and filtering

- Visitor id = `sha256(daily_salt || HMAC-SHA256(TELEMETRY_VISITOR_SECRET, ip
  + "\n" + user_agent))`. The route computes only the HMAC, so the IP never
  leaves the route. The database applies the per-club daily salt, so ids
  differ by club and by day. If `TELEMETRY_VISITOR_SECRET` is unset, the
  route drops every event (fail closed).
- Network key = `HMAC-SHA256(TELEMETRY_VISITOR_SECRET, "net\n" + prefix)`,
  where `prefix` is the IPv4 address, or the IPv6 /64 (an IPv4-mapped IPv6
  address counts as IPv4). It carries no user agent, and the database salts it
  like the visitor id and keeps it only in rate windows, never in
  `page_events`. A header that is not an IP address drops the event.
- IPv6 callers also get a wide network key, `HMAC-SHA256(TELEMETRY_VISITOR_SECRET,
  "net48\n" + prefix)` where `prefix` is the IPv6 /48 (absent for IPv4 and
  IPv4-mapped addresses). One block can rotate through 65,536 /64s, so the /64
  key alone would let it look like many networks. It is salted and stored the
  same way, as a `w:` rate-window bucket.
- If `TELEMETRY_INGEST_SECRET` is unset or not exactly 64 lowercase hex
  characters, the route drops every event too (fail closed, still `204`).
- Dropped before the database: bot or empty user agents, prefetch requests,
  `/admin` and `/api` paths, a missing tenant header, and bodies that fail
  validation. Any request with a signed-in session is staff (only club staff
  and operators have accounts). Staff events are stored with `is_staff` and
  every rollup excludes them.
- The beacon always answers `204` and never reveals why an event was dropped.

### Abuse limits and authority

`POST /api/t` uses the anon public client (no cookies, no service-role key).
The anon key is public, so anyone can call `/rest/v1/rpc/record_page_event`
directly. The database therefore accepts only **signed** calls.

- The route serialises the event JSON once, then calls the exposed
  security-invoker wrapper
  `onzio.record_page_event(p_club_id uuid, p_payload text, p_signature text)`
  with that exact text and `signature = hex(HMAC-SHA256(key, club_id + "\n" +
  payload))`. The key is the 32 bytes in `onzio_private.telemetry_ingest_keys`,
  held by the route as `TELEMETRY_INGEST_SECRET` (64 lowercase hex characters).
  The route never returns a signature to a browser.
- The wrapper calls the single writing security definer
  `onzio_private.record_page_event(uuid, text, text)`. The old
  `(club_id, event jsonb)` signatures no longer exist. The definer works in this
  order, and writes nothing until the add-on gate: signature (compared as
  hashes, so timing leaks nothing; a wrong, missing or oversized (over 8 KiB)
  one returns `bad_signature`), then JSON (invalid JSON raises
  `INVALID_PAGE_EVENT`), then freshness (`ts` is the route's epoch
  milliseconds; more than 300 seconds from the database clock, either way,
  returns `stale`, so a captured call stops working), then every field again,
  then the club must be publicly accessible (`active` and `live/grace`,
  else `not_public`) and hold the telemetry add-on (else `not_entitled`).
- **Heartbeats need an open visit.** After the add-on gate and before any write,
  a heartbeat never creates a salt: with no salt for the club's day, or with no
  open visit (the visitor hash's latest event within 30 minutes) that holds at
  least one `view`, it returns `no_visit` and writes nothing (no rate window, no
  drop count, no event). `no_visit` is not a drop and is not counted. A visitor
  whose user agent rotates gets a new visitor hash, so it has no open visit and
  cannot heartbeat; every heartbeating visitor first sent a view, which passed
  the network and club caps.
- Rate caps, per minute, in this order: the **network** (the IPv4 address or
  IPv6 /64, then for IPv6 also its /48), **60 per visitor**, and **1,200 per
  club**. These apply to views, `logo_seen` and `click`. A `heartbeat` skips the
  network, wide network and club caps: it spends the 60-per-visitor cap (shared
  with the other types) and then a separate per-network **heartbeat cap of 1,200 a
  minute** (bucket `hn:`, keyed on the IPv6 /48 when present, else the IPv4
  address or IPv6 /64; 300 visible tabs behind one network at one heartbeat per
  15 s) and a club-wide **heartbeat budget of 6,000 a minute** (bucket `h:*`;
  1,500 visible tabs at one heartbeat per 15 s), so heartbeats can never
  starve page views at the club or network level. A rejected event returns `rate_limited` and never spends the club
  budget: the club counter increments only for events that passed every other
  cap. A counter that says no is not written again, so a flood costs reads,
  not row versions. One machine rotating user agents is one network.
- Networks get a **headroom share**, not a hard cap. Each network (and each
  /48) is entitled to 120 events a minute. Over that, an event is still
  accepted only while the network's own count plus the club's own counter for
  the minute is under **1,320** (the 1,200 club cap plus 120), so a network
  can take at most half of the club's remaining headroom; its counter stops
  there, so it is never rewritten without bound. Alone on a quiet club a
  network (a stadium's shared Wi-Fi) records **660** a minute, which leaves 540
  for everyone else. With y events already used by the rest of the club it is
  held to about (1,320 - y) / 2: 360 at y = 600, 210 at y = 900, and its 120
  floor from y = 1,080 up, so the share shrinks smoothly as the club fills
  instead of dropping off a cliff at a fixed club count. Other networks can
  still use about 1,080 of the 1,200 whatever one attacker does, because by
  then it is down to its 120 floor. One attacker (one IPv4 address, or one
  IPv6 /48 rotating /64s) can therefore take 660 of the 1,200 when it goes
  first, fewer as other traffic arrives, and never all of it. An event must
  pass both the /64 and the /48 check. The club counter is read once per call,
  so concurrent calls can overshoot the headroom share by the number in
  flight; the 1,200 cap is atomic and never overshot.
  A few addresses (four) flooding in sequence can fill a club's 1,200/min cap;
  accepted so shared networks like a stadium or carrier aren't undercounted.
  The cap only drops events, it never blocks pages.
- **Drops are counted.** Every `rate_limited` answer upserts +1 into
  `page_event_drop_counts` for the club's local day and the limit that said no
  (`network`, `visitor`, or `club`; a rate-limited heartbeat, whichever of its
  three caps said no, is counted under `heartbeat`). The write happens once, after the caps and
  only after the add-on gate, so a club without the add-on leaves no trace.
  Each drop rewrites one row per club, day and reason; the table keeps spare
  room on each page (`fillfactor = 50`) so those updates stay in place.
- The route keeps a best-effort per-instance limit keyed on the network key (on
  the /48 for IPv6, on the address for IPv4) at 600 a minute, just under the 660
  one network can record alone on a quiet club, so floods are shed before the
  database without cutting a busy shared network short. Heartbeats use a
  separate per-instance limiter at 1,200 a minute per network (300 visible tabs
  behind one network at one heartbeat per 15 s), so they never spend the 600
  views budget. Events it sheds are not
  counted as drops.
- Beacon data is forgeable by anyone who can run a real browser. The per-network
  and per-club caps bound what a forger can add, and the report calls its
  figures measured site traffic.

### Retention

Raw events are kept 90 days. Four mechanisms:

- The first event of each club day deletes that club's own salts from earlier
  days and its events older than 90 days (up to 10,000 per run).
- A global, bounded sweep runs whenever a club's club-wide counter for a new
  minute is opened, so at most once per club per minute and only on accepted
  traffic. It deletes salts of any club older than two UTC days (no club's
  current local day can be that old) and up to 5,000 events of any club older
  than 90 days, oldest first (`page_events_occurred_idx`, `for update skip
  locked`). So a club that lost the add-on or went quiet is cleaned by other
  clubs' traffic, and a backlog drains at 5,000 rows per minute.
- Deleting a club's `telemetry` row from `onzio_private.club_addons` fires a
  trigger that deletes that club's salts and rate counters at once, so nothing
  that could link visitors outlives the add-on. Its raw events then age out
  through the sweeps. Drop counts are kept (they hold no visitor data).
- A **daily retention cron** (P1) does not depend on traffic. `vercel.json`
  runs `/api/cron/telemetry-retention` at `45 10 * * *` with the existing
  `CRON_SECRET` bearer check (401 `CRON_AUTHENTICATION_REQUIRED` otherwise, 500
  `TELEMETRY_RETENTION_FAILED` on a failed sweep). The route calls
  `runTelemetryRetention()` (`lib/telemetry/retention.ts`, the service-role
  client, kept out of the public beacon's import graph) which calls
  `onzio.sweep_page_telemetry(p_max_events)` as the service role. That is a
  security-invoker wrapper over the security definer
  `onzio_private.sweep_page_telemetry`, executable by `service_role` only, the
  same grant pattern as `onzio.media_orphan_sweep_scan`. For ALL clubs it
  deletes salts older than two UTC days, rate windows older than an hour, raw
  events older than 90 days (oldest first, 5,000 at a time, at most 100,000 per
  run) and drop counts older than 90 days, and returns the count per table and
  `moreEventsRemain`. A backlog is not an error: the route answers 200, logs
  `telemetry.retention_backlog`, and the next run continues. So a club that
  drops the add-on, or every club going quiet, no longer keeps raw events past
  90 days.

Rollups (TELEMETRY-02) are kept indefinitely; they hold no visitor ids, so
`sweep_page_telemetry` does not touch them and only the archived-club purge
removes them. The rollup cron rewrites at most the last 7 club-local days
(3 per run), far inside the 90-day raw retention, so it never rewrites a day
whose raw events may already be gone.

### Packages (each its own PR, in order)

- **P1 events + beacon + filters + add-on gate**: migration (`page_events`,
  salts, rate windows, drop counts, `club_addons`, both definers and wrappers,
  purge list, ingest key table, revoke trigger, daily retention sweep),
  `app/api/t/route.ts`, `app/api/cron/telemetry-retention/route.ts` and its
  `vercel.json` entry, `lib/telemetry/*` (bots, device, source/UTM, geo,
  visitor, network and wide network HMAC, call signing, rate limit,
  validation, add-on cache, retention),
  `components/telemetry/PageBeacon.tsx` mounted from
  `app/%5Fclubs/[slug]/layout.tsx` for entitled clubs, the Rose City operator
  SQL, regenerated `lib/database.generated.ts`, and unit, contract and
  database tests. Operator steps, in order:
  1. Apply the migration (run the migration gate first).
  2. Read the generated key once in the Supabase SQL editor: `select
     encode(key, 'hex') from onzio_private.telemetry_ingest_keys;`.
  3. Set `TELEMETRY_INGEST_SECRET` (that value) and `TELEMETRY_VISITOR_SECRET`
     (any random string of 32 or more characters) in Vercel Production.
  4. Deploy. Without both secrets the beacon drops every event.
  5. Run the Rose City operator SQL, rehearsal first, then the commit file.
  6. Confirm a real event lands: browse Rose City's public site, then run
     `select count(*) from onzio.page_events where club_id = '<rose-city id>'
     and occurred_at > now() - interval '10 minutes'`. A wrong
     `TELEMETRY_INGEST_SECRET` fails silently with 204, so this is the only
     proof it works.

  The retention cron needs nothing new: it uses the Production `CRON_SECRET`
  and `SUPABASE_SERVICE_ROLE_KEY` that the other cron routes already use.

  To rotate the signing key, update the row and `TELEMETRY_INGEST_SECRET`
  together, then redeploy; events are dropped (`bad_signature`) between the two
  changes, which is safe.
- **TELEMETRY-02 data layer for P2-P5** (no UI): one migration
  (`20261121230000_page_telemetry_rollups.sql`: the event types and columns
  above, `record_page_event` redefined with the same signature, grants and
  order plus a sponsor filter between the add-on gate and the salt, heartbeats
  that need an open visit with a view (`no_visit` otherwise, nothing written)
  and run on their own caps instead of the network and club caps: 1,200 a minute
  per network (`hn:`) and 6,000 a minute per club (`h:*`), their drops counted
  under the reason `heartbeat`, the three
  rollup tables, `onzio_private.rollup_page_telemetry` behind the
  service-role-only wrapper `onzio.rollup_page_telemetry`, and the purge list
  with the rollup tables first); the beacon union; the `/r/<sponsor>` redirect;
  and the rollup cron.
  - Rollup: `rollup_page_telemetry(p_days)` (1 to 7, else
    `INVALID_ROLLUP_WINDOW`) deletes and rebuilds, for every club with events or
    drop counts in the window, each club-local day from today minus
    `p_days - 1` to today, from non-staff events. It is idempotent and returns
    `{clubs, days, rowsWritten}`. `visitors` counts view rows only, `dropped`
    excludes the `heartbeat` reason and `dropped_heartbeats` holds it. A heartbeat's engaged time is filed under the
    dimensions of its page view (the latest view in the same visit and path at
    or before it), because heartbeat beacons carry no referrer or UTM.
  - Cron: `/api/cron/telemetry-rollup` (`lib/telemetry/rollup.ts`, service-role
    client, cron import graph only; `CRON_SECRET` bearer; logs
    `telemetry.rollup_run`, or `telemetry.rollup_failed` with 500
    `TELEMETRY_ROLLUP_FAILED`) rebuilds the last 3 days. The Vercel plan is
    Hobby, so it runs once a day at `35 10 * * *`, before the 10:45 retention
    run. Rollups are therefore up to a day old: **the insights dashboard (P3)
    and the sponsor PDF must say "updated daily"**, never "live" or "real
    time".
- **P2 logo views + redirect clicks**: the data layer shipped in TELEMETRY-02.
  `GET /r/<sponsor>` on the club host is a public tenant path, so middleware
  rewrites it to `app/%5Fclubs/[slug]/r/[sponsor]/route.ts` and the public-site
  hold 404s it like every other public page. The club comes only from the
  verified `x-onzio-club-id` header. It looks up that club's sponsor
  `website_url` by id with the anon client; a non-uuid id, an unknown sponsor
  or a missing URL is 404, otherwise 302 with `Cache-Control: no-store`, so it
  is not an open redirect. It records a `click` (same visitor, network and
  staff derivation as the beacon, path from a same-host Referer else `/`) only
  for a non-bot, non-prefetch request on an entitled club off the RC-PREVIEW
  host, after the response, so telemetry never delays the redirect. Left for
  P2: the IntersectionObserver hook and pointing sponsor-logo links at
  `/r/<id>`. Sponsor-logo markup lives in `components/cinematic/` and shared
  sponsor components, so that waits for the admin/cinematic redesign to merge.
- **P3 admin page + matchday overlay**: the rollup tables and cron shipped in
  TELEMETRY-02. Left: the traffic admin page under `app/admin/` and
  `components/admin/` after the redesign merges. It reads rollups only, shows
  daily traffic with `onzio.matches` dates marked, plus top pages, sources,
  devices and countries/cities, says how many views the abuse limits dropped
  (`page_daily_totals.dropped`), and labels its figures "updated daily".
- **P4 time on page + UTM builder**: `heartbeat` events and the engaged-time
  rollups shipped in TELEMETRY-02. Left: the client heartbeat (visible time
  only, capped at 60s per beacon) and an admin UTM link builder for social
  posts.
- **P5 monthly sponsor PDF**: one-page report per sponsor and month (site
  traffic, that sponsor's logo views and click-throughs, matchday highlights),
  rendered on the server from rollups only (`sponsor_daily_rollups` and
  `page_daily_totals`). Monthly figures add up daily views, logo views and
  clicks; "viewers" stay per day and are never summed into monthly uniques.
