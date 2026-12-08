# Local development

## Prerequisites

- Node.js 20+
- npm
- Supabase CLI for database contract work
- Docker/Desktop runtime required by local Supabase

## Install and verify

```bash
npm ci
```

Configure the local application and test environments below, then start the app
with `npm run dev` and open `http://alpha.localhost:3000`. The prepared Ubuntu
VM uses its [project launcher](vm-development.md) and port 3110 instead.

Once local Supabase is running and `.env.test` contains local values, run:

```bash
set -a
. ./.env.test
set +a
npm test
npm run lint
npm run build
npx tsc --noEmit
```

Investigate failures against the current requirements and recorded baseline.
Early red-contract milestones are historical. The
[test guide](../tests/README.md) explains local prerequisites and focused suites.
Run shared-fixture database and browser suites serially.

## Application environment

Create `.env.local` with environment-specific values. Never copy Rose City's
production file into this repository.

```text
NEXT_PUBLIC_SUPABASE_URL
NEXT_PUBLIC_SUPABASE_ANON_KEY
SUPABASE_SERVICE_ROLE_KEY
ONZIO_OPERATOR_USER_IDS
ONZIO_ENVIRONMENT
ADMIN_ALLOWED_EMAILS
STRIPE_SECRET_KEY
STRIPE_WEBHOOK_SECRET
STRIPE_PORTAL_CONFIGURATION_ID
STRIPE_CONNECT_WEBHOOK_SECRET
CRON_SECRET
LIFECYCLE_SUSPENSION_ENABLED
LIFECYCLE_RECONCILIATION_ENABLED
LIFECYCLE_CRON_HEARTBEAT_URL
RESEND_WEBHOOK_SECRET
RESEND_API_KEY
REGISTRATION_EMAIL_FROM
FORCE_PUBLIC_SITE_ONLINE
```

Billing authorization comes from the verified tenant, a fresh authenticated
club session, and an active owner membership. Email allowlists are legacy
compatibility source and are not authoritative for Onzio billing.

`ONZIO_ENVIRONMENT=staging` requires Stripe test mode. Production requires
Stripe live mode. PLAT-102 stores the operator-approved Checkout Price on each
customer club as `clubs.stripe_price_id`; no tier Price environment variables
are accepted. The Portal configuration must enable payment-method updates and
invoice history while disabling subscription cancellation and plan updates.
Lifecycle suspension and reconciliation flags must each be the exact string
`true` or `false`. `RESEND_WEBHOOK_SECRET` is needed only when the local
receiver is separately authorized and configured with Resend.

Native registration and Connect routes are deliberately test-only in this
review build. They require `ONZIO_ENVIRONMENT=staging`, a Stripe `sk_test_`
key, and a separate `STRIPE_CONNECT_WEBHOOK_SECRET`. Forward connected-account
events locally with:

```bash
stripe listen --forward-connect-to localhost:3000/api/stripe/connect-webhook
```

Registration form management, Connect account management, and registrant
record reads use the same fresh passwordless club session as other admin
content: an active owner or admin membership at AAL1 is sufficient. No
club-facing MFA step-up or Starter/Pro entitlement gate applies.

When `RESEND_API_KEY` is configured, registration confirmation sends are real:
the registrant address comes from the paid registration and active club-owner
addresses are resolved server-side from `onzio.club_members` and Supabase Auth.
Set `REGISTRATION_EMAIL_FROM` to a sender on a Resend-verified domain. Resend
acceptance/failure is persisted separately for registrant and owner delivery,
and notification failure never changes paid registration state. `CRON_SECRET`
authenticates both cleanup routes.

For local hostname routing, use `alpha.localhost:3000` or another verified
seeded subdomain. Bare `localhost` is rejected unless development explicitly
sets:

```text
ONZIO_LOCAL_TENANT_SLUG=alpha
```

Do not run authenticated CRUD, webhook, Checkout, Portal, seed, or migration
flows against hosted projects.

The Special Kickers review form is intentionally a local-only draft. After
the Diverse City local import exists, preview its deterministic definition or
write it to the local database with:

```bash
npm run seed:special-kickers-registration:local
npm run seed:special-kickers-registration:local -- --execute-local --confirm-local
```

The script rejects non-loopback Supabase hosts, refuses to replace a non-draft
or a form with registrations, never creates a Connect account, and never opens
or links the form to the public Programs page.

## Logging in locally as a club owner or admin

Local login uses the same passwordless email-code flow as the product. The
account must already exist as a confirmed local Auth user with an active
`club_members` row for the tenant (the local import scripts seed these with
service-role `auth.admin.createUser` + `email_confirm: true`; there is no
self-service signup).

1. Open `http://<slug>.localhost:3000/admin/login` on the tenant host.
2. Enter the seeded email and request a code.
3. Local Supabase delivers all Auth email to Mailpit at
   `http://127.0.0.1:54324`; the 6-digit code is the first token of the
   message subject.
4. Enter the code. The session cookie is host-scoped, so log in on the
   tenant host you intend to browse.

The code email (and `tests/database/platform-auth-email-code.test.ts`) needs
the custom template that `supabase/config.toml` points Auth at
(`content_path = "./supabase/templates/magic_link.html"`). Start the local stack
from a checkout where `supabase/templates/magic_link.html` exists as a file. If
the email body in Mailpit is an nginx "Index of /email/magic_link.html/"
directory listing, the running Auth stack has the template mounted as an empty
directory. Restart the local stack with `supabase stop` then `supabase start`
from the repo root. Under Colima, restart the whole VM (`colima stop` /
`colima start`), because a container restart keeps the stale mount (see
`docs/homepage-editor-redesign-plan.md`, the Kong/`magic_link.html` note). Do
not reset the database for this.

### Leftover coordination proof clubs

- A proof run that crashes, or whose cleanup fails, leaves its synthetic test
  club (slug `coordination-proof-<32 hex>`; legacy runs used `pilot`, e.g. the
  Dec 2 club 62c32eb8) and its `site_coordination_<32 hex>` schema behind. Its
  recovery journal is ``<tmpdir>/onzio-academy-proof-<random>/recovery.json``,
  where `<tmpdir>` is the real path of the OS temp directory
  (`realpath(os.tmpdir())`: under `$TMPDIR` on macOS, where `/var` is a link to
  `/private/var`; usually `/tmp` on Linux). Find it with
  `node -p 'require("fs").realpathSync(require("os").tmpdir())'`. The
  "coordination proof cleanup failed" warning prints the exact journal path,
  already canonical, so you can paste that instead. DB
  tests are unaffected: every later proof run creates its own tenant with a
  slug derived from its random club id, so a leftover cannot collide on
  `clubs_slug_key` (only the two browser proof scripts still use the legacy
  `pilot` identity).
- List leftovers read-only with psql against `127.0.0.1:54322`. The second
  query lists every `site_coordination_%` schema with its owner comment
  (`onzio-academy-proof:<club id>`); compare it with the first query to spot
  schemas whose club is already gone:

  ```sql
  select c.id, c.slug, c.kind, n.nspname as proof_schema
  from onzio.clubs c
  left join pg_namespace n on obj_description(n.oid, 'pg_namespace') = 'onzio-academy-proof:' || c.id::text
  where c.kind = 'test' and (c.slug like 'coordination-proof-%' or c.slug = 'pilot');

  select nspname, obj_description(oid, 'pg_namespace') as owner
  from pg_namespace where nspname like 'site_coordination_%';
  ```

- Try recovery first, after confirming the owner pid in the journal is dead:
  `npx tsx scripts/recover-pilot-site-coordination.ts --recovery "$(node -p 'require("fs").realpathSync(require("os").tmpdir())')/onzio-academy-proof-<random>/recovery.json"`
  (this runs `recoverCoordinationProof`).
- If recovery refuses because of baseline drift ("... changed during ..." or
  "Alpha/Bravo changed ..."), removal is a manual step on the local dev DB
  only, never prod, done by someone who has checked the rows first. There is
  no automatic sweep.

Preview tenants (`public_access = "preview"`) are anonymous-404 by design;
`/admin/login` still resolves through the `resolve_verified_tenant`
fallback, which requires the tenant's verified `club_domains` row for
`ONZIO_ENVIRONMENT` — every local seed/import creates one. After signing
in, the member session satisfies RLS and the public preview site renders on
the same host.

## Contract-test environment

Copy `.env.test.example` to `.env.test` and use local/test-mode values only.
The safety helper rejects:

- non-loopback Supabase URLs
- `sk_live_` Stripe keys
- webhook secrets containing a live marker

`npm run test:db` also sets `SUPABASE_LOCAL=1`.

## Local Supabase

```bash
supabase start
supabase db reset
```

When using Colima, optional analytics services can be omitted if its host
Docker socket cannot be mounted:

```bash
supabase start -x vector,logflare
```

The current `supabase/config.toml` exposes `public`, `onzio`, `storage`, and
`graphql_public` to the local test stack. Phase 2 migrations live under
`supabase/migrations`, and `supabase/seed.sql` creates only deterministic
Alpha/Bravo synthetic fixtures.

Copy the active local values from `supabase status -o env` into `.env.test`.
The database/Auth helpers currently require the JWT-shaped `ANON_KEY` and
`SERVICE_ROLE_KEY` values:

```text
SUPABASE_TEST_URL=http://127.0.0.1:54321
SUPABASE_TEST_ANON_KEY=<ANON_KEY>
SUPABASE_TEST_SERVICE_ROLE_KEY=<SERVICE_ROLE_KEY>
```

Do not substitute the newer `PUBLISHABLE_KEY`/`SECRET_KEY` values for these
test variables until the Auth helper is deliberately migrated.

After a local reset, restore the deterministic Alpha branding object through
the real Storage API (never by inserting `storage.objects` rows):

```bash
set -a; . ./.env.test; set +a
npm run seed:homepage-media:local
```

The loopback-only script uploads the checked-in deterministic 64×64 PNG and
then records its actual byte size and SHA-256 in `onzio.media_assets`.

Regenerate and verify committed database types with:

```bash
npm run db:types
npm run db:types:check
```

Never copy or execute the Rose City runbooks under `db/migrations` as Onzio
production migrations. They are legacy source evidence only.

## Operator workflows

Operator provisioning, owner transfer, lifecycle, export, purge, and TOTP
recovery live only under `lib/operator`. Owner-managed `admin` membership uses
the tenant-bound `/api/admin/members` route and may not transfer ownership.
Operator runtime invocations require a verified bearer session whose subject is
in `ONZIO_OPERATOR_USER_IDS`, is AAL2, and has a TOTP AMR entry no older than
two hours. Scripts obtain that session interactively; never pass or log an
operator UUID as caller authority.

The local-only end-to-end smoke refuses non-loopback Supabase hosts:

```bash
eval "$(supabase status -o env 2>/dev/null)"
NEXT_PUBLIC_SUPABASE_URL="$API_URL" \
NEXT_PUBLIC_SUPABASE_ANON_KEY="$ANON_KEY" \
SUPABASE_SERVICE_ROLE_KEY="$SERVICE_ROLE_KEY" \
npm run operator:smoke
```

Hard purge requires an archived club, a verified `club_exports` record, and
exact typed slug confirmation. It deletes storage and tenant rows in dependency
order while preserving immutable audit and Stripe ledgers outside the deleted
tenant. Do not run operator workflows against a hosted project during ordinary
development.

## Read-only Rose City introspection

The guarded script is:

```bash
node scripts/introspect-rose-city.mjs /path/to/rose-city/.env.local --compact
```

It accepts only the known Rose City Supabase hostname and performs `GET`/`HEAD`
requests. It must remain read-only. Do not add row export, mutation, Auth
management, SQL execution, or Storage object deletion to this script.

## Rose City migration replay

Rose City migration planning, import, reset, and replay are local-only. The
historical `migration:import:rose-city:production` command is retained as an
explicit fail-closed tombstone after the accepted cutover; it has no
credential, Supabase client, SQL execution, or Storage mutation path.
