---
name: verify-edit-save-reload
description: Runtime check that an admin edit really persists and reaches the public site in onzio-platform. Drives the real classic admin for local synthetic Alpha (http://alpha.localhost:3110) in headless Chromium. Each editor goes open -> set a unique token -> save -> saved state -> hard reload (token persists) -> public page (token visible), with a screenshot per step. Covers lane 1 About (/api/admin/about-editor -> save_about_editor -> revalidateClub) and lane 2 classic roster (/api/admin/data players update -> revalidateClub), plus About failure paths (empty heading refused, forced 500/network save shows "Retry exact save"). Local only; never touches a hosted site. Use it after changing an admin editor's save path, revalidation, or public rendering.
---

# verify-edit-save-reload

Proves at runtime, not just in unit tests, that an admin save is persisted, survives a hard reload,
and shows on the public page. Local synthetic Alpha only: the config and the spec throw on any base
URL that is not `*.localhost`, and every request to a non-local host is aborted.

## Prepare (once per session)

All of it runs against the shared local stack. Wrap the server and the run with
`scripts/with-local-db-lock.sh` like the other browser suites (see `tests/README.md`,
"Local authenticated browser suites").

1. Local Supabase: `supabase start` (or `npm run db:start`), with the seeded synthetic Alpha club.
2. Export the test environment: `set -a; . ./.env.test; set +a`.
3. App on port 3110, serving `alpha.localhost`, with a loopback-only `.env.local`. Use a production build
   (`npm run build && npx next start -p 3110`). `next dev` runs every test, but it does not reproduce
   production caching, so only a production build makes test 1 catch a missing `revalidateClub` (see
   "What the public steps prove" below).
4. Sign in as the synthetic Alpha owner: `node scripts/homepage-local-auth.mjs`. This writes
   `/private/tmp/onzio-homepage-tests/local-auth.json`.

## Run

```bash
npx playwright test --config .claude/skills/verify-edit-save-reload/playwright.config.ts
```

Environment overrides:

| Variable | Default | Meaning |
| --- | --- | --- |
| `VESR_OUT` | `/tmp/verify-edit-save-reload` | Output directory |
| `VESR_STORAGE` | `/private/tmp/onzio-homepage-tests/local-auth.json` | Signed-in storage state |
| `VESR_BASE_URL` | `http://alpha.localhost:3110` | Must be a `*.localhost` URL |

`--list` works without the storage-state file. A real run fails at once with a sign-in hint if the file is missing.

## Output

- `$VESR_OUT/screenshots/<lane>/<step>.png`: one full-page screenshot per step, also attached to the report:
  - `about/` and `roster/`: `01-open`, `02-edited`, `03-saved`, `04-reloaded`, `05-public`
  - `about-empty-heading/`: `01-open`, `02-edited`, `03-refused`, `04-reloaded`
  - `about-retry-500/` and `about-retry-network/`: `01-open`, `02-edited`, `03-retry-offered`, `04-draft-kept`
- `$VESR_OUT/playwright/`: traces (`retain-on-failure`) and screenshots (`only-on-failure`) for failed tests.
  Open a trace with `npx playwright show-trace <path>/trace.zip`.
- `$VESR_OUT/playwright.json`: JSON report.

## What each test proves

Lane 1, About (`/admin/about`, Page heading field, public `/club/about`):

1. **edit, save, hard reload, public**: before the edit, a signed-out visitor (a Playwright request context
   with no storage state) GETs public `/club/about` and checks it does not contain the token yet. This warms
   the page. Then the heading is set to `vesr-about-<ms>`. Save sends the POST and the button reaches
   `data-state="saved"`, and the editor GET returns the token. The same visitor then polls `/club/about`
   (up to 20 s) until the body contains the token. So a page this visitor already loaded with the old
   heading shows the new one after the save. A hard reload shows the token in the editor field, and a
   signed-out browser context screenshots the public h1 with the token (`05-public`). On a production
   build the poll proves the save revalidated the club; see "What the public steps prove".
   Cleanup: the original About content is saved back through the same route, which revalidates the club.
   If Alpha had no About row before the run, the editor route cannot delete one, so the test deletes
   Alpha's `onzio.about_page_content` row and the save receipts it created
   (`onzio_private.about_editor_receipts`, matched by operation id) in the local database. The revision
   counter is left to advance. A direct database delete revalidates nothing, so the test then makes a
   committed no-op write through `POST /api/admin/data`: Alpha Keeper's current hometown saved back
   unchanged (`revalidateAlphaViaAdminData`), and that route calls `revalidateClub` after every
   non-select operation. In both cases the signed-out visitor then polls `/club/about` (up to 10 s) until it
   returns 200 without the token, so the cleanup is proven, not assumed.
2. **empty heading refused**: with the heading cleared, Save shows "Add a page heading before saving.",
   and no POST to `/api/admin/about-editor` is sent. After a reload, the field and the editor GET (revision and content)
   are unchanged. The check needs a saved heading to clear. On a fresh seed (e.g. CI, where Alpha has no
   About row), the test first saves a `vesr-seed-<ms>` heading through `POST /api/admin/about-editor`
   (fresh `operationId`, current `expectedRevision`/`designRevision`) and uses the snapshot after that
   save as the baseline for the "unchanged" checks. In a `finally` it then runs the same cleanup as test 1:
   it deletes the seeded About row and its save receipt in local Supabase, revalidates Alpha, and polls
   until the signed-out visitor no longer sees the seed heading. If Alpha already has a saved heading,
   nothing is seeded.
3. **forced 500 / network failure** (two tests): `page.route` fails only the save POST. The receipt probe
   reaches the real route and reports the save as not committed, so "Retry exact save" appears, the draft
   (token) stays in the field and the preview, and the persisted revision and content are unchanged.

Lane 2, classic roster (`/admin/roster`, Alpha Keeper's Hometown, public `/roster` player modal):

4. **edit, save, hard reload**: the hometown is set to `vesr-roster-<ms>`. The `players` update via
   `/api/admin/data` succeeds, the dialog closes, the database row holds the token, and after a hard reload
   the editor shows it. Passes normally.
5. **public roster**: opens Alpha Keeper on the public roster and expects the token. Expected green.

The roster lane restores the original hometown in `afterAll` through the editor's save path
(`saveKeeperHometownViaAdminData`, shared with the About cleanup): a signed-in request context (from the
storage state) POSTs to `/api/admin/data` the same `players` update body that `lib/admin-client.ts`
sends, so the route revalidates the club as it does for a real save. It then reads the row in the local
database (127.0.0.1:54322) to confirm the restore.

## Roster public step

Classic roster (and branding) writes go through `createClient()` from `lib/admin-client.ts`, which POSTs
to `/api/admin/data`. That route calls `revalidateClub(club.id)` on every non-select operation
(`app/api/admin/data/route.ts`), so test 5 is expected to pass. Do not add waits to make it pass.

`tests/architecture/admin-writes-through-data-route.test.ts` guards this statically. Over the admin
import closure (every file under `app/admin` and `components/admin`, `components/AdminShell.tsx`, and
every local module they import, transitively) it guarantees exactly this:

- No file under `app/admin` or `components/admin` imports a browser Supabase client
  (`lib/supabase-browser`, `lib/supabase`, `@supabase/supabase-js`, `createBrowserClient`), except the
  files named in the test's `ALLOWLIST`.
- No file in the closure (other than `lib/admin-client.ts`, checked on its own) makes a Supabase write
  call on a receiver that is not a client created in that same file from `lib/admin-client` or a
  server-only client (`lib/supabase-server`, `lib/supabase-service-role`, `createServerClient`), other
  than the named, scoped exceptions in the test's `WRITE_EXCEPTIONS`. A write call is `insert`,
  `update`, `upsert`, `delete` or `rpc`, plus a storage `upload` / `remove` / `move` / `copy` /
  `update` / `uploadToSignedUrl` reached through `.storage` or `.from(...)`; bracket access
  (`db["update"](...)`) and optional chaining (`db?.from("t")?.update(...)`) are recognized. So a write
  on a client passed in as an argument, including a storage write, fails the test unless it is one of
  those exceptions.
- A storage write through a local bucket handle (`const bucket = c.storage.from("media");
  bucket.upload(...)`, or `.remove` / `.move` / `.copy` / `.update` / `.uploadToSignedUrl` on it,
  including through aliases such as `const b = bucket`, later plain assignments such as
  `let bucket = null; bucket = c.storage.from("media")`, and every branch of `?:` / `??` / `||` / `&&`,
  where for `a && b` only `b` is walked) is
  analyzed by walking the handle back to its originating clients, and is flagged unless every branch
  is a client created in that file from `lib/admin-client` or a server-only client. A destructuring
  reassignment (`({ q } = other)`, `[bucket] = [...]`) is not an allowed origin and is flagged. A saved
  handle is storage-shaped through a `.storage` link or through a lowercase-rooted `x.from(...)`
  (`const { storage } = c; storage.from("m")`, or a `storage` parameter), so it is checked and flagged,
  while `Buffer.from` / `Array.from` values are not storage-shaped.
- A file that also imports a browser client gets no such credit for any client it creates.

The scoped exceptions are of three kinds, each naming a file, a receiver and a method: receivers that
are not Supabase clients (Map/Set, a chart, an adapter object); two helpers that write on an admin
client their callers pass in (`lib/season-totals-save.ts`,
`components/admin/roster/rose-city/rose-city-roster-save.ts`); and one storage upload through
`lib/admin-client` in an allowlisted file that also imports the browser read client.

This is text analysis by a tokenizer, not a type check and not a runtime check. It does not cover a
client reached in ways the tokenizer cannot follow: a computed property name (`db[name](...)`),
`eval` / `new Function`, a client pulled out of an untyped container, a method detached from its
receiver (`const { update } = query`), a bucket handle passed in on its own as a parameter
(`function f(bucket) { bucket.upload(...) }`), a class field (`this.bucket.upload(...)`), an object
property (`deps.bucket.upload(...)`), a destructured handle (`const { bucket } = x`), or a handle
returned by a helper (`const bucket = getBucket(c)`). Such a call cannot be told
apart from `el.remove()` and is not checked. For the two passed-in-client helpers it does not prove
which client the callers pass. It says nothing about code outside the admin import closure.

## What the public steps prove

On a tenant host, `middleware.ts` rewrites every public path (`isPublicTenantPath`,
`lib/public-tenant-paths.ts`) to `/_clubs/<slug><path>`. The two public steps differ:

- **About (test 1) catches a missing `revalidateClub` on a production build.** `/club/about` is served
  by `app/%5Fclubs/[slug]/club/about/page.tsx`, not by `app/(public)/club/about/page.tsx`. That route is
  ISR: its layout `app/%5Fclubs/[slug]/layout.tsx` sets `revalidate = 300` and an empty
  `generateStaticParams`, and the page reads the About row with
  `cachedPublicClubRead(club.id, ["about-club-content"], ...)` (`lib/public-club-cache.ts`), tagged
  `club:<id>` with a 300 s backstop. The visitor's first GET warms that cache with the old heading.
  If the editor route stopped calling `revalidateClub`, the page would keep the old heading for up to
  300 s and the 20 s poll would fail. `next dev` renders routes on every request (no Full Route
  Cache), so it does not reproduce production caching; use a production build for this check.
- **Roster (test 5) does not prove cache invalidation.** `app/%5Fclubs/[slug]/roster/page.tsx` renders
  the shared `app/(public)/roster/page.tsx` for every club except those with a site package (only
  Rose City, `lib/site-public-pages/roster.ts`). That page is a client component (`"use client"`) that
  calls `fetchRoster` from `lib/queries.ts` in the browser, so a green test 5 proves the token reached
  the database and the public read path, not that the server cache was invalidated.

The static guard `tests/architecture/editor-routes-revalidate.test.ts` also checks that the routes call
`revalidateClub`.

## CI

`.github/workflows/verify-edit-save-reload.yml` ("Verify edit save reload") runs this skill on pull requests
that touch `app/admin/**`, `components/admin/**`, `app/api/admin/**`, `lib/admin-client.ts`,
`lib/revalidate-club.ts`, this skill, or the workflow file. It can also be started by hand
(`workflow_dispatch`). It is not a required check and uses no secrets.

It follows `db.yml`: it starts local Supabase on the runner (CLI 2.109.1, same `-x` list, so Auth and
Mailpit stay up), runs `supabase db reset` (seeded Alpha and synthetic users), and exports the local keys.
Then it runs `npm run build`, starts `next start -p 3110`, and waits for `alpha.localhost:3110`. The
middleware resolves `*.localhost` by slug, so no domain setup is needed. It then runs
`scripts/homepage-local-auth.mjs` into `/private/tmp/onzio-homepage-tests` and runs the Playwright config
with `VESR_OUT=$RUNNER_TEMP/vesr`. The `verify-edit-save-reload` artifact holds the screenshots, traces,
and JSON report. The job always uploads it, and prints the app server log if the job fails. CI runs on a
production build, so test 1 there does catch a missing `revalidateClub` on the About route (see "What the
public steps prove").

## Scope notes

- The Club Logo page uses the same route and RPC as About, but Alpha's seeded Academy design publishes no
  Logo page, so this skill drives the About page only.
- Tests run serially (`workers: 1`) and write to the shared local Alpha. Do not run them alongside
  another browser suite outside the lock.
