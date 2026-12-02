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
   test, but see the dev-server caveat below.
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
   and the public `/club/about` h1 shows it at once (the route calls `revalidateClub`). The original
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

**Dev-server caveat:** Alpha's public `/roster` (Academy) is client-rendered, and `next dev` ignores
`revalidate`, so on Alpha test 5 sees fresh data either way. A green test 5 does not prove revalidation:
a stale-public regression (for example, the route no longer revalidating) is only observable on a
production build against a server-rendered club.

## Scope notes

- The Club Logo page uses the same route and RPC as About, but Alpha's seeded Academy design publishes no
  Logo page, so this skill drives the About page only.
- Tests run serially (`workers: 1`) and write to the shared local Alpha. Do not run them alongside
  another browser suite outside the lock.
