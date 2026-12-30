#!/usr/bin/env bash
# Local stand-in for the CI `db` and `unit` jobs, for a confirmed GitHub Actions outage only.
# See docs/ops/ci-outage-fallback.md for when a clean run counts for anything.
#
#   scripts/ci-local.sh <sha>
#
# Checks <sha> out into a temporary detached worktree (never the caller's working copy), then
# runs npm ci, a local Supabase stack, a db reset from every migration, the db and unit job
# commands, db:types:check, typecheck and lint. Every Supabase and database URL must be
# loopback, both in the caller's environment and in the exported local stack environment.
# Values are never printed, only variable names. Logs go to a directory outside the repo
# (CI_LOCAL_LOG_DIR, default a new mktemp dir), which is kept after the run.
#
# The CI_* arrays below mirror the `run:` steps of .github/workflows/db.yml and
# unit-tests.yml; tests/contracts/ci-local-script.test.ts fails if they drift.
set -uo pipefail

# db.yml jobs.db `run:` steps, in order, except the multi-line export step (CI_DB_ENV).
CI_DB_RUN=(
  "npm ci"
  "supabase start -x studio,imgproxy,edge-runtime,logflare,vector,realtime,supavisor"
  "supabase db reset"
  "npm run test:db"
  "npm run db:types:check"
)
# db.yml "Export the local test environment": NAME=$VAR from `supabase status -o env`, or a literal.
CI_DB_ENV=(
  'SUPABASE_TEST_URL=$API_URL'
  'SUPABASE_TEST_ANON_KEY=$ANON_KEY'
  'SUPABASE_TEST_SERVICE_ROLE_KEY=$SERVICE_ROLE_KEY'
  'SUPABASE_TEST_JWT_SECRET=$JWT_SECRET'
  'SUPABASE_DB_URL=$DB_URL'
  'NEXT_PUBLIC_SUPABASE_URL=$API_URL'
  'NEXT_PUBLIC_SUPABASE_ANON_KEY=$ANON_KEY'
  'SUPABASE_SERVICE_ROLE_KEY=$SERVICE_ROLE_KEY'
  'STRIPE_TEST_SECRET_KEY=sk_test_contract_only'
  'STRIPE_TEST_WEBHOOK_SECRET=whsec_test_contract_only'
  'STRIPE_CONNECT_WEBHOOK_SECRET=whsec_test_connect_contract_only'
  'STRIPE_PRICE_ID_STARTER=price_test_starter'
  'STRIPE_PRICE_ID_PRO=price_test_pro'
  'ONZIO_ENVIRONMENT=staging'
)
# unit-tests.yml jobs.unit `run:` steps, in order.
CI_UNIT_RUN=(
  "npm ci"
  "npm run test:unit"
)
TYPECHECK_CMD="NODE_OPTIONS=--max-old-space-size=4096 npx tsc --noEmit"
LINT_CMD="npm run lint"
PINNED_SUPABASE_CLI="2.109.1"

STEPS=(preflight npm-ci supabase-start db-reset export-env test-db db-types-check test-unit typecheck lint)

usage() { echo "usage: scripts/ci-local.sh <sha>   (run only during a confirmed GitHub Actions outage)" >&2; }

# Names of environment variables that point at a database or Supabase API.
is_target_name() {
  case "$1" in
    SUPABASE_DB_URL|DATABASE_URL|SUPABASE_TEST_URL|NEXT_PUBLIC_SUPABASE_URL|SUPABASE_URL|POSTGRES_URL) return 0 ;;
    *SUPABASE*URL*|*SUPABASE*HOST*|*DATABASE_URL*|*POSTGRES*URL*|PGHOST|PGHOSTADDR|PGSERVICE) return 0 ;;
  esac
  return 1
}

is_loopback() { # value; empty counts as unset
  local v="$1"
  [[ -z "$v" ]] && return 0
  [[ "$v" =~ ^(https?|postgres(ql)?)://([^@/]*@)?(127\.0\.0\.1|localhost|\[::1\])([:/?]|$) ]] && return 0
  # bare hosts (PGHOST and friends)
  [[ "$v" =~ ^(127\.0\.0\.1|localhost|::1|/.*)$ ]]
}

# NAME=value pairs; prints offending names only, never values. Non-zero if any is not loopback.
check_loopback_pairs() {
  local pair name bad=0
  for pair in "$@"; do
    name="${pair%%=*}"
    is_target_name "$name" || continue
    is_loopback "${pair#*=}" || { echo "ci-local: refusing: $name is not a loopback (localhost/127.0.0.1/::1) target" >&2; bad=1; }
  done
  return "$bad"
}

check_caller_env() {
  local name pairs=()
  while IFS= read -r name; do pairs+=("$name=${!name-}"); done < <(compgen -e)
  check_loopback_pairs "${pairs[@]}"
}

# Drop the caller's Supabase/Stripe/database/Onzio settings so the run sees only what CI sets.
scrub_caller_env() {
  local name
  while IFS= read -r name; do
    case "$name" in
      SUPABASE_*|NEXT_PUBLIC_SUPABASE_*|STRIPE_*|ONZIO_*|DATABASE_URL|POSTGRES*|PG*|VERCEL*|NODE_ENV) unset "$name" ;;
    esac
  done < <(compgen -e)
}

# Any env file in the checkout (tracked, since the worktree is fresh) other than *.example.
refuse_env_files() { # dir
  local found f
  found="$(find "$1" -path "$1/node_modules" -prune -o -path "$1/.git" -prune -o \
    \( -name '.env*' ! -name '*.example' \) -print 2>/dev/null)"
  [[ -z "$found" ]] && return 0
  echo "ci-local: refusing: the checkout contains env files that a run could load:" >&2
  while IFS= read -r f; do echo "  ${f#"$1"/}" >&2; done <<<"$found"
  return 1
}

# Prints "passed=N failed=N skipped=N" from a vitest log, or "n/a".
vitest_counts() { # log
  local line p f s
  line="$(sed -E 's/\x1b\[[0-9;]*m//g' "$1" 2>/dev/null | grep -E '^[[:space:]]*Tests[[:space:]]+[0-9]' | tail -n 1)"
  [[ -z "$line" ]] && { echo "n/a"; return; }
  p="$(grep -oE '[0-9]+ passed' <<<"$line" | grep -oE '[0-9]+')"
  f="$(grep -oE '[0-9]+ failed' <<<"$line" | grep -oE '[0-9]+')"
  s="$(grep -oE '[0-9]+ skipped' <<<"$line" | grep -oE '[0-9]+')"
  echo "passed=${p:-0} failed=${f:-0} skipped=${s:-0}"
}

declare -A STATUS=()
DB_ENV=()
STARTED_STACK=0
WT=""
TMP_ROOT=""
REPO=""
LOG_DIR=""

step_log() { local i; for i in "${!STEPS[@]}"; do [[ "${STEPS[$i]}" == "$1" ]] && printf '%s/%02d-%s.log' "$LOG_DIR" "$((i + 1))" "$1"; done; }

# run_step <name> <clean|db> <command>
run_step() {
  local name="$1" mode="$2" cmd="$3" log rc
  log="$(step_log "$name")"
  echo "==> $name: $cmd"
  echo "    log: $log"
  if [[ "$mode" == db ]]; then
    # export (not `env NAME=value`) so the values never appear in a process argument list
    (cd "$WT" && export "${DB_ENV[@]}" NO_COLOR=1 CI=true && bash -c "$cmd") >"$log" 2>&1
  else
    (cd "$WT" && export NO_COLOR=1 CI=true && bash -c "$cmd") >"$log" 2>&1
  fi
  rc=$?
  if [[ $rc -eq 0 ]]; then STATUS[$name]=PASS; else STATUS[$name]=FAIL; echo "    FAIL (exit $rc)" >&2; fi
  return "$rc"
}

preflight() {
  local log project_id
  log="$(step_log preflight)"
  {
    command -v docker >/dev/null || { echo "docker is not installed or not on PATH"; return 1; }
    docker info >/dev/null 2>&1 || { echo "docker is installed but the daemon is not reachable (docker info failed)"; return 1; }
    command -v supabase >/dev/null || { echo "the supabase CLI is not installed or not on PATH (db.yml pins $PINNED_SUPABASE_CLI)"; return 1; }
    command -v node >/dev/null || { echo "node is not installed"; return 1; }
    [[ "$(node -v)" == v22.* ]] || { echo "node $(node -v) found; CI uses node 22"; return 1; }
    [[ "$(supabase --version 2>/dev/null)" == "$PINNED_SUPABASE_CLI" ]] \
      || echo "warning: supabase CLI $(supabase --version 2>/dev/null) differs from db.yml's $PINNED_SUPABASE_CLI; db:types:check may differ from CI"
    # supabase/config.toml fixes project_id, so containers and volumes are shared with any other
    # checkout of this repo. Never take over or wipe someone else's stack or saved data.
    project_id="$(sed -nE 's/^project_id[[:space:]]*=[[:space:]]*"([^"]+)".*/\1/p' "$WT/supabase/config.toml" | head -n 1)"
    [[ -n "$project_id" ]] || { echo "could not read project_id from supabase/config.toml"; return 1; }
    if [[ -n "$(docker ps -a -q --filter "label=com.supabase.cli.project=$project_id")" ]] \
      || [[ -n "$(docker ps -a -q --filter "name=supabase_db_$project_id")" ]]; then
      echo "a local Supabase stack for project '$project_id' already exists (running or stopped)."
      echo "Stop it from its own checkout first (supabase stop), then rerun. This script will not reuse or destroy it."
      return 1
    fi
    if [[ -n "$(docker volume ls -q --filter "name=supabase_db_$project_id")" ]]; then
      echo "a saved local database volume for project '$project_id' exists (supabase_db_$project_id)."
      echo "A run would reset it. Remove it yourself (supabase stop --no-backup from its checkout) if it is disposable, then rerun."
      return 1
    fi
    echo "docker, supabase CLI and node 22 present; no existing '$project_id' stack"
  } >"$log" 2>&1
}

cleanup() {
  local rc=$?
  trap - EXIT INT TERM
  if [[ $STARTED_STACK -eq 1 && -n "$WT" && -d "$WT" ]]; then
    echo "==> stopping the local Supabase stack this run started" >&2
    (cd "$WT" && supabase stop --no-backup) >>"$LOG_DIR/cleanup.log" 2>&1 \
      || echo "ci-local: supabase stop failed; see $LOG_DIR/cleanup.log" >&2
  fi
  if [[ -n "$WT" ]]; then
    git -C "$REPO" worktree remove --force "$WT" >/dev/null 2>&1 || true
    git -C "$REPO" worktree prune >/dev/null 2>&1 || true
  fi
  [[ -n "$TMP_ROOT" ]] && rm -rf "$TMP_ROOT"
  exit "$rc"
}

export_env() {
  local log status_env pair name src val
  log="$(step_log export-env)"
  STATUS[export-env]=FAIL
  echo "==> export-env: eval \"\$(supabase status -o env)\" and export the db.yml test environment"
  echo "    log: $log"
  status_env="$(cd "$WT" && supabase status -o env 2>>"$log")" || { echo "supabase status failed" >>"$log"; return 1; }
  # Same as db.yml. Values stay in this process and are passed only to the db steps.
  eval "$status_env"
  DB_ENV=()
  for pair in "${CI_DB_ENV[@]}"; do
    name="${pair%%=*}"; src="${pair#*=}"
    if [[ "$src" == \$* ]]; then
      src="${src#\$}"; val="${!src-}"
      [[ -n "$val" ]] || { echo "supabase status did not provide $src (for $name)" >>"$log"; return 1; }
    else val="$src"; fi
    DB_ENV+=("$name=$val")
  done
  check_loopback_pairs "${DB_ENV[@]}" 2>>"$log" || { echo "ci-local: refusing: the local stack reported a non-loopback target; see $log" >&2; return 2; }
  echo "exported: $(for pair in "${DB_ENV[@]}"; do printf '%s ' "${pair%%=*}"; done)" >>"$log"
  STATUS[export-env]=PASS
}

main() {
  [[ $# -eq 1 && -n "$1" && "$1" != -* ]] || { usage; exit 64; }
  local here sha started_utc started_pt step summary db_counts unit_counts
  here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
  REPO="$(git -C "$here" rev-parse --show-toplevel 2>/dev/null)" || { echo "ci-local: not inside a git repository" >&2; exit 1; }
  sha="$(git -C "$REPO" rev-parse --verify --quiet "$1^{commit}")" || { echo "ci-local: '$1' does not resolve to a commit" >&2; usage; exit 1; }

  check_caller_env || { echo "ci-local: nothing was created" >&2; exit 1; }
  scrub_caller_env

  started_utc="$(date -u '+%Y-%m-%d %H:%M:%S UTC')"
  started_pt="$(TZ=America/Los_Angeles date '+%Y-%m-%d %H:%M:%S %Z')"
  umask 077
  LOG_DIR="${CI_LOCAL_LOG_DIR:-$(mktemp -d "${TMPDIR:-/tmp}/ci-local-logs.XXXXXX")}"
  mkdir -p "$LOG_DIR" || exit 1
  for step in "${STEPS[@]}"; do STATUS[$step]=SKIPPED; done

  TMP_ROOT="$(mktemp -d "${TMPDIR:-/tmp}/ci-local.XXXXXX")" || exit 1
  WT="$TMP_ROOT/wt"
  trap cleanup EXIT
  trap 'exit 130' INT
  trap 'exit 143' TERM

  echo "ci-local: $sha"
  echo "ci-local: logs in $LOG_DIR"
  git -C "$REPO" worktree add --detach "$WT" "$sha" >"$LOG_DIR/worktree.log" 2>&1 \
    || { echo "ci-local: could not create the temporary worktree; see $LOG_DIR/worktree.log" >&2; exit 1; }
  refuse_env_files "$WT" || exit 1

  echo "==> preflight: docker, supabase CLI, node 22, no existing local stack"
  echo "    log: $(step_log preflight)"
  if preflight; then STATUS[preflight]=PASS; else STATUS[preflight]=FAIL; sed 's/^/    /' "$(step_log preflight)" >&2; fi

  local refused=0
  if [[ ${STATUS[preflight]} == PASS ]] && run_step npm-ci clean "${CI_DB_RUN[0]}"; then
    STARTED_STACK=1 # set before start so a partial start is still stopped
    if run_step supabase-start clean "${CI_DB_RUN[1]}" && run_step db-reset clean "${CI_DB_RUN[2]}"; then
      export_env
      case $? in
        0) run_step test-db db "${CI_DB_RUN[3]}"
           run_step db-types-check db "${CI_DB_RUN[4]}" ;; # db.yml runs this even if test:db failed
        2) refused=1 ;; # non-loopback stack env: run nothing else
      esac
    fi
    if [[ $refused -eq 0 ]]; then
      run_step test-unit clean "${CI_UNIT_RUN[1]}"
      run_step typecheck clean "$TYPECHECK_CMD"
      run_step lint clean "$LINT_CMD"
    fi
  fi

  db_counts="$(vitest_counts "$(step_log test-db)")"
  unit_counts="$(vitest_counts "$(step_log test-unit)")"
  summary="$LOG_DIR/summary.txt"
  {
    echo "ci-local summary"
    echo "  sha:          $sha"
    echo "  started:      $started_utc / $started_pt"
    echo "  node:         $(node -v 2>/dev/null || echo missing)"
    echo "  supabase CLI: $(supabase --version 2>/dev/null || echo missing)"
    for step in "${STEPS[@]}"; do printf '  %-16s %s\n' "$step" "${STATUS[$step]}"; done
    echo "  test:db:      $db_counts"
    echo "  test:unit:    $unit_counts"
    echo "  logs:         $LOG_DIR"
  } | tee "$summary"

  for step in "${STEPS[@]}"; do
    [[ ${STATUS[$step]} == PASS ]] || { echo "ci-local: NOT CLEAN (a step failed or was skipped)" >&2; exit 1; }
  done
  echo "ci-local: CLEAN"
}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then main "$@"; fi
