# CI outage fallback: `scripts/ci-local.sh`

Runs the checks of the CI `db` job (`.github/workflows/db.yml`) and `unit` job
(`.github/workflows/unit-tests.yml`) on your machine, outside GitHub Actions.

## When to use it

Only during a **confirmed GitHub Actions runner outage** (GitHub status page or
jobs stuck queued with no runner). If Actions is up, re-run CI instead.

## What a clean run is worth

- A clean local run can stand in for CI **only** as the precondition for
  applying a migration, and **only** with Christian's new, explicit "go" for
  that specific action. An earlier "go" does not carry over.
- It **never** replaces CI for a merge. Merges wait for real CI.
- Branch protection and required checks stay exactly as they are. Do not
  change them to get around an outage.

## Prerequisites

- Docker, with a local daemon running (a remote `DOCKER_HOST` or context is refused).
- Supabase CLI **2.109.1** (the version `db.yml` pins). A different version
  gets a warning on screen and in the summary, and `db:types:check` may then give a different result than CI.
- Node 22.
- Bash 4 or newer first on `PATH`. macOS ships 3.2, so run `brew install bash`.
  The script refuses to start on an older one.
- No other local Supabase stack, running or stopped, and no saved local
  database volume for this repo. `supabase/config.toml` fixes the
  `project_id`, so every checkout shares one stack. The script refuses rather
  than reuse or wipe someone else's. Stop it from its own checkout first.
- No Supabase or database URL in your shell that points anywhere but
  `localhost`, `127.0.0.1` or `::1`. The script refuses and names the variable.

## How to run it

```bash
scripts/ci-local.sh <sha>
```

Check out the PR branch and use its **full head sha** (`gh pr view <n> --json
headRefOid`). CI tests the PR merged into `main`, so the script fetches
`origin/main` and refuses a sha that does not contain it: merge `main` into the
branch first. It also refuses unless it is byte-for-byte the same as the sha's
own `scripts/ci-local.sh`, because the command lists live in that file. The script:

1. checks the sha out into a temporary detached worktree, so your working copy,
   its `node_modules` and its env files are never used,
2. refuses if that checkout contains any `.env*` file other than `*.example`,
3. runs with only an allowlist of your shell's variables (`PATH`, `HOME`, locale,
   terminal, Docker daemon and npm cache/config settings); every other exported
   variable, including email, CDN, analytics, cloud, AI, GitHub, Supabase and
   Stripe credentials, is dropped. Supabase and database URLs in your shell
   must be a single loopback host (`localhost`, `127.0.0.1`, `::1`) with no
   host override parameters or host lists, or the run refuses. It then runs `npm ci`, `supabase start` (same exclusions as `db.yml`),
   `supabase db reset`, exports the same local test environment as `db.yml`
   (checked loopback-only again), then `npm run test:db`,
   `npm run db:types:check`, `npm run test:unit`, typecheck and `npm run lint`,
4. stops the stack it started and removes the worktree on exit, including on
   failure or Ctrl-C. The result is recorded as the `cleanup` step; if the
   stack cannot be stopped within three minutes or the worktree removed, the run is not clean and
   exits non-zero.

The CI commands are copies of the workflow `run:` steps.
`tests/contracts/ci-local-script.test.ts` fails if either workflow changes
without the script changing to match, and runs the script against stubbed
commands to prove every listed command actually executes.

## Reading the summary

The summary at the end shows the sha, the start time in UTC and Pacific time,
the node and Supabase CLI versions, each step as `PASS`, `FAIL` or `SKIPPED`,
the vitest counts (passed, failed, skipped) for `test:db` and `test:unit`, and
the log directory (a new one, or `CI_LOCAL_LOG_DIR`, which must be empty). The same text is saved as `summary.txt` in that directory,
with one log per step.

The run is clean only if every step is `PASS` and the script prints
`ci-local: CLEAN` and exits 0. Anything else (any `FAIL`, any `SKIPPED`, a
non-zero exit) is not a stand-in for CI. When you ask for a "go", include the
summary.

## Known differences from Actions

- Your machine's Docker images and npm registry cache are used, not a fresh
  runner.
