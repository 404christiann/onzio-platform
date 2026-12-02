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
   (`npm run build && npx next start -p 3110`). `next dev` works for lane 1 and the roster persist
   test, but see "What the public steps prove" below.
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

1. **edit, save, hard reload, public**: the heading is set to `vesr-about-<ms>`. Save sends the POST and the
   button reaches `data-state="saved"`. The editor GET returns the token, a hard reload shows it in the field,
   and the server-rendered public `/club/about` h1 shows it at once (the route also calls `revalidateClub`;
   see "What the public steps prove" for why this does not test that call). The original
   About content is then saved back through the same route.
2. **empty heading refused**: with the heading cleared, Save shows "Add a page heading before saving.",
   and no POST to `/api/admin/about-editor` is sent. After a reload, the field and the editor GET (revision and content)
   are unchanged.
3. **forced 500 / network failure** (two tests): `page.route` fails only the save POST. The receipt probe
   reaches the real route and reports the save as not committed, so "Retry exact save" appears, the draft
   (token) stays in the field and the preview, and the persisted revision and content are unchanged.

Lane 2, classic roster (`/admin/roster`, Alpha Keeper's Hometown, public `/roster` player modal):

4. **edit, save, hard reload**: the hometown is set to `vesr-roster-<ms>`. The `players` update via
   `/api/admin/data` succeeds, the dialog closes, the database row holds the token, and after a hard reload
   the editor shows it. Passes normally.
5. **public roster**: opens Alpha Keeper on the public roster and expects the token. Expected green.

The roster lane restores the original hometown in `afterAll` (local database at 127.0.0.1:54322 only).

## Roster public step

Classic roster (and branding) writes go through `createClient()` from `lib/admin-client.ts`, which POSTs
to `/api/admin/data`. That route calls `revalidateClub(club.id)` on every non-select operation
(`app/api/admin/data/route.ts`), so test 5 is expected to pass. Do not add waits to make it pass.
`tests/architecture/admin-writes-through-data-route.test.ts` keeps admin UI code from importing a
direct browser Supabase client, so table writes cannot bypass this route.

## What the public steps prove

Neither public step can catch a missing `revalidateClub`, even on a production build of Alpha:

- **Roster (test 5)**: `app/(public)/roster/page.tsx` is a client component (`"use client"`,
  `force-dynamic`) that calls `fetchRoster` from `lib/queries.ts` in the browser. There is no
  server-rendered roster read on Alpha, so a green test 5 proves the token reached the database and
  the public read path, not that the server cache was invalidated.
- **About (test 1)**: `app/(public)/club/about/page.tsx` is server-rendered, so test 1 does prove a
  server-side public read of the saved row on a production build. But it reads through
  `fetchAboutClubContent` (`lib/queries.ts`) directly, not through `cachedPublicClubRead`
  (`lib/public-club-cache.ts`), and `app/(public)/layout.tsx` is `force-dynamic`. That read is not
  cached, so it would be fresh even if the route stopped calling `revalidateClub`.

The static guard `tests/architecture/editor-routes-revalidate.test.ts` checks that the routes call
`revalidateClub`. A stale-public regression only shows at runtime on a club whose public page reads
through `cachedPublicClubRead`, which this skill does not drive. `next dev` also ignores `revalidate`,
so a dev server cannot show it either.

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
production build, so the limits in "What the public steps prove" apply.

## Scope notes

- The Club Logo page uses the same route and RPC as About, but Alpha's seeded Academy design publishes no
  Logo page, so this skill drives the About page only.
- Tests run serially (`workers: 1`) and write to the shared local Alpha. Do not run them alongside
  another browser suite outside the lock.
