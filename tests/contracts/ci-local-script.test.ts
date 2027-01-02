import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe as baseDescribe, expect, it } from "vitest";

// scripts/ci-local.sh stands in for the CI db and unit jobs during a GitHub Actions outage.
// These tests pin its early exits (nothing created, nothing secret printed) and that the
// commands it runs are still the `run:` steps of the two workflows. None of them need docker.

// The script needs bash 4+. CI always runs these; a Mac with only the stock bash 3.2 skips them.
const bashMajor = Number(spawnSync("bash", ["-c", "echo ${BASH_VERSINFO[0]}"], { encoding: "utf8" }).stdout);
const oldBash = bashMajor < 4 && !process.env.CI;
if (oldBash) console.warn(`ci-local tests skipped: bash ${bashMajor} found, 4 or newer needed (brew install bash)`);
const describe = baseDescribe.skipIf(oldBash);

const ROOT = resolve(import.meta.dirname, "../..");
const SCRIPT = "scripts/ci-local.sh";
const SECRET = "s3cr3t-password-that-must-not-print";
const HOSTED = "db.not-loopback.example.com";
const scratch = mkdtempSync(join(tmpdir(), "ci-local-test-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

// The caller's own Supabase/database settings must not leak into these runs.
function baseEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const k of Object.keys(env)) {
    if (/SUPABASE|DATABASE_URL|POSTGRES|^PG/.test(k)) delete env[k];
  }
  return env;
}

let n = 0;
function run(args: string[], extra: Record<string, string> = {}) {
  const tmp = join(scratch, `run${++n}`);
  mkdirSync(tmp);
  const worktreesBefore = worktrees();
  const r = spawnSync("bash", [SCRIPT, ...args], {
    cwd: ROOT,
    env: { ...baseEnv(), TMPDIR: tmp, ...extra },
    encoding: "utf8",
    timeout: 60_000,
  });
  return { ...r, out: r.stdout + r.stderr, created: readdirSync(tmp), worktreesBefore, worktreesAfter: worktrees() };
}
const worktrees = () =>
  spawnSync("git", ["worktree", "list", "--porcelain"], { cwd: ROOT, encoding: "utf8" }).stdout;

function sourced(snippet: string) {
  return spawnSync("bash", ["-c", `source ${SCRIPT}; ${snippet}`], { cwd: ROOT, env: baseEnv(), encoding: "utf8" });
}

describe("ci-local.sh argument handling", () => {
  const badArgs: Array<[string, string[]]> = [
    ["no sha", []],
    ["extra arguments", ["HEAD", "HEAD"]],
    ["an empty sha", [""]],
    ["a flag instead of a sha", ["--help"]],
  ];
  it.each(badArgs)("refuses %s with usage and creates nothing", (_label, args) => {
    const r = run(args);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/usage: scripts\/ci-local\.sh <sha>/);
    expect(r.created).toEqual([]);
    expect(r.worktreesAfter).toBe(r.worktreesBefore);
  });

  it.each(["0123456789abcdef0123456789abcdef01234567", "no-such-ref-for-ci-local", "HEAD:package.json"])(
    "refuses %s, which is not a commit, and creates nothing",
    (sha: string) => {
      const r = run([sha]);
      expect(r.status).not.toBe(0);
      expect(r.stderr).toMatch(/does not resolve to a commit/);
      expect(r.created).toEqual([]);
      expect(r.worktreesAfter).toBe(r.worktreesBefore);
    },
  );
});

describe("ci-local.sh refuses non-local targets", () => {
  const hostedTargets: Array<[string, string]> = [
    ["SUPABASE_DB_URL", `postgresql://postgres:${SECRET}@${HOSTED}:5432/postgres`],
    ["NEXT_PUBLIC_SUPABASE_URL", `https://${HOSTED}`],
    ["DATABASE_URL", `postgres://u:${SECRET}@${HOSTED}/db`],
    ["SUPABASE_TEST_URL", `http://localhost.${HOSTED}:54321`],
    ["SUPABASE_URL", `https://${HOSTED}/?k=${SECRET}`],
    ["POSTGRES_URL", `postgres://u:${SECRET}@${HOSTED}/db`],
  ];
  it.each(hostedTargets)("%s pointing elsewhere exits non-zero, names only the variable, and creates nothing", (name, value) => {
    const r = run(["HEAD"], { [name]: value });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain(`refusing: ${name} is not a loopback`);
    expect(r.out).not.toContain(SECRET);
    expect(r.out).not.toContain(HOSTED);
    expect(r.created).toEqual([]);
    expect(r.worktreesAfter).toBe(r.worktreesBefore);
  });

  it("accepts loopback URLs and refuses a hosted one in the exported stack env", () => {
    const ok = sourced(
      `check_loopback_pairs SUPABASE_DB_URL=postgresql://postgres:${SECRET}@127.0.0.1:54322/postgres ` +
        "SUPABASE_TEST_URL=http://localhost:54321 NEXT_PUBLIC_SUPABASE_URL=http://[::1]:54321 SUPABASE_TEST_ANON_KEY=x",
    );
    expect(ok.status, ok.stderr).toBe(0);
    const bad = sourced(`check_loopback_pairs SUPABASE_TEST_URL=http://127.0.0.1:54321 SUPABASE_DB_URL=postgresql://p:${SECRET}@${HOSTED}/p`);
    expect(bad.status).not.toBe(0);
    expect(bad.stderr).toContain("SUPABASE_DB_URL");
    expect(bad.stdout + bad.stderr).not.toContain(SECRET);
  });

  it("refuses a checkout that carries a production env file, naming only the file", () => {
    const dir = join(scratch, "checkout");
    mkdirSync(join(dir, "supabase"), { recursive: true });
    writeFileSync(join(dir, ".env.test.example"), "X=1\n");
    expect(sourced(`refuse_env_files ${dir}`).status).toBe(0);
    writeFileSync(join(dir, "supabase", ".env.production"), `DB=${SECRET}\n`);
    const r = sourced(`refuse_env_files ${dir}`);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("supabase/.env.production");
    expect(r.stdout + r.stderr).not.toContain(SECRET);
  });
});

describe("ci-local.sh summary counts", () => {
  it("parses passed/failed/skipped from a vitest log, colors and all", () => {
    const log = join(scratch, "vitest.log");
    writeFileSync(log, " Test Files  1 failed | 40 passed (41)\n\x1b[2m      Tests \x1b[22m 2 failed | 1180 passed | 4 skipped (1186)\n");
    expect(sourced(`vitest_counts ${log}`).stdout.trim()).toBe("passed=1180 failed=2 skipped=4");
    expect(sourced(`vitest_counts ${join(scratch, "missing.log")}`).stdout.trim()).toBe("n/a");
  });
});

// Minimal reader for the `run:` steps of one job: single-line `run: cmd` or a `run: |` block.
function jobRuns(workflow: string, job: string): string[] {
  const lines = readFileSync(join(ROOT, ".github/workflows", workflow), "utf8").split("\n");
  const start = lines.findIndex((l) => l === `  ${job}:`);
  expect(start, `${workflow} has no job ${job}`).toBeGreaterThan(-1);
  const runs: string[] = [];
  for (let i = start + 1; i < lines.length && !/^ {0,2}\S/.test(lines[i]); i++) {
    const m = lines[i].match(/^(\s+)(?:- )?run:\s*(.*)$/);
    if (!m) continue;
    if (m[2] !== "|") {
      runs.push(m[2].trim());
      continue;
    }
    const block: string[] = [];
    for (i++; i < lines.length && (lines[i].trim() === "" || lines[i].search(/\S/) > m[1].length); i++) block.push(lines[i].trim());
    i--;
    runs.push(block.join("\n").trim());
  }
  return runs;
}

const arrayOf = (name: string) => {
  const r = sourced(`printf '%s\\n' "\${${name}[@]}"`);
  expect(r.status, r.stderr).toBe(0);
  return r.stdout.trimEnd().split("\n");
};

describe("ci-local.sh matches the CI workflows", () => {
  const db = jobRuns("db.yml", "db");
  const exportStep = db.find((r) => r.startsWith('eval "$(supabase status -o env)"'));

  it("runs exactly the db job's commands, in order", () => {
    expect(exportStep, "db.yml export step").toBeDefined();
    expect(arrayOf("CI_DB_RUN")).toEqual(db.filter((r) => r !== exportStep));
  });

  it("exports exactly the db job's test environment", () => {
    const pairs = [...exportStep!.matchAll(/^echo "([A-Z0-9_]+=[^"]*)"$/gm)].map((m) => m[1]);
    expect(pairs.length).toBeGreaterThan(0);
    expect(exportStep!.split("\n").filter((l) => l.startsWith("echo ")).length).toBe(pairs.length);
    expect(arrayOf("CI_DB_ENV")).toEqual(pairs);
  });

  it("runs exactly the unit job's commands, in order", () => {
    expect(arrayOf("CI_UNIT_RUN")).toEqual(jobRuns("unit-tests.yml", "unit"));
  });

  it("expects the same Supabase CLI version db.yml pins", () => {
    const yml = readFileSync(join(ROOT, ".github/workflows/db.yml"), "utf8");
    const pinned = yml.match(/supabase\/setup-cli@v\d+\s+with:\s+version:\s*(\S+)/)?.[1];
    expect(sourced('echo "$PINNED_SUPABASE_CLI"').stdout.trim()).toBe(pinned);
  });

  it("shares npm ci between the two jobs", () => {
    expect(arrayOf("CI_UNIT_RUN")[0]).toBe(arrayOf("CI_DB_RUN")[0]);
  });
});

// ---- stubbed end-to-end runs: a throwaway repo, fake docker/supabase/node/npm/npx on PATH ----

const SECRETS: Record<string, string> = {
  RESEND_API_KEY: "val-resend-api",
  RESEND_WEBHOOK_SECRET: "val-resend-hook",
  BUNNY_STREAM_API_KEY: "val-bunny-api",
  BUNNY_STREAM_WEBHOOK_SECRET: "val-bunny-hook",
  BUNNY_STREAM_CDN_REFERER: "val-bunny-ref",
  NEXT_PUBLIC_POSTHOG_KEY: "val-posthog",
  CRON_SECRET: "val-cron",
  STRIPE_SECRET_KEY: "val-stripe",
  SUPABASE_SECRET_KEY: "val-supabase-secret",
  WAIVER_AUDIT_HASH_SALT: "val-salt",
  AWS_SECRET_ACCESS_KEY: "val-aws",
  R2_SECRET_ACCESS_KEY: "val-r2",
  SENDGRID_API_KEY: "val-sendgrid",
  MAILGUN_API_KEY: "val-mailgun",
  SMTP_PASSWORD: "val-smtp",
  TWILIO_AUTH_TOKEN: "val-twilio",
  OPENAI_API_KEY: "val-openai",
  ANTHROPIC_API_KEY: "val-anthropic",
  GITHUB_TOKEN: "val-github",
  GH_TOKEN: "val-gh",
  UPSTASH_REDIS_REST_TOKEN: "val-upstash",
  NPM_TOKEN: "val-npm",
};

interface Harness {
  repo: string;
  stubs: string;
  logDir: string;
  sha: string;
  base: string;
  mark: (name: string, text?: string) => void;
  git: (...args: string[]) => string;
  calls: () => string[];
  envs: () => Record<string, string>;
}

function makeHarness(label: string, edit: (script: string) => string = (s) => s): Harness {
  const base = join(scratch, `h-${label}`);
  const repo = join(base, "repo");
  const stubs = join(base, "stubs");
  const record = join(base, "record");
  mkdirSync(join(repo, "scripts"), { recursive: true });
  mkdirSync(join(repo, "supabase"), { recursive: true });
  mkdirSync(stubs);
  mkdirSync(record);
  writeFileSync(join(repo, "scripts/ci-local.sh"), edit(readFileSync(join(ROOT, SCRIPT), "utf8")));
  writeFileSync(join(repo, "supabase/config.toml"), 'project_id = "stubbed-project"\n');
  writeFileSync(join(repo, "package.json"), "{}\n");
  const git = (...a: string[]) => {
    const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...a], { cwd: repo, encoding: "utf8" });
    expect(r.status, r.stderr).toBe(0);
    return r.stdout.trim();
  };
  git("init", "-q", "-b", "main");
  git("add", "-A");
  git("commit", "-q", "-m", "x");
  const sha = git("rev-parse", "HEAD");
  git("init", "-q", "--bare", "-b", "main", join(base, "origin.git"));
  git("remote", "add", "origin", join(base, "origin.git"));
  git("push", "-q", "origin", "main");
  const stub = [
    "#!/usr/bin/env bash",
    'name="$(basename "$0")"',
    'case "$name $1" in',
    `  "docker context") cat ${base}/docker-endpoint 2>/dev/null || echo unix:///var/run/docker.sock; exit 0 ;;`,
    `  "docker ps") [[ -e ${base}/docker-broken ]] && exit 1; cat ${base}/containers 2>/dev/null; exit 0 ;;`,
    `  "docker volume") cat ${base}/volumes 2>/dev/null; exit 0 ;;`,
    '  "docker "*) exit 0 ;;',
    "  \"node -v\") echo v22.0.0; exit 0 ;;",
    `  "supabase --version") cat ${base}/cli-version 2>/dev/null || echo 2.109.1; exit 0 ;;`,
    "esac",
    `echo "$name $*" >> ${record}/calls.log`,
    `{ echo "__CMD__=$name $*"; env; } > ${record}/$$.env`,
    `[[ "$name $1" == "npm ci" && -e ${base}/appear-during-npm-ci ]] && echo c1 > ${base}/containers`,
    `[[ "$name $1" == "supabase start" && -e ${base}/slow-start ]] && { : > ${base}/start-ready; exec sleep 20; }`,
    `[[ -e ${base}/fail && "$name $*" == "$(cat ${base}/fail)" ]] && exit 1`,
    `[[ "$name $1" == "supabase start" ]] && ls -l supabase/config.toml > ${base}/mode`,
    'case "$name $1" in',
    '  "supabase status")',
    '    printf \'%s\\n\' \'API_URL="http://127.0.0.1:54321"\' \'ANON_KEY="stub-anon"\' \'SERVICE_ROLE_KEY="stub-service"\' \\',
    '      \'JWT_SECRET="stub-jwt"\' \'DB_URL="postgresql://postgres:postgres@127.0.0.1:54322/postgres"\' ;;',
    `  "supabase stop") [[ -e ${base}/fail-stop ]] && exit 1; [[ -e ${base}/hang-stop ]] && sleep 30; [[ -e ${base}/slow-stop ]] && exec ${process.execPath} ${base}/slow-stop; touch ${base}/stop-finished ;;`,
    "esac",
    "exit 0",
  ].join("\n");
  for (const name of ["docker", "supabase", "node", "npm", "npx"]) {
    writeFileSync(join(stubs, name), stub, { mode: 0o755 });
  }
  return {
    repo,
    base,
    git,
    mark: (name, text = "") => writeFileSync(join(base, name), text),
    stubs,
    logDir: join(base, "logs"),
    sha,
    calls: () => (existsSync(join(record, "calls.log")) ? readFileSync(join(record, "calls.log"), "utf8").trim().split("\n") : []),
    envs: () => {
      const out: Record<string, string> = {};
      for (const f of readdirSync(record).filter((f) => f.endsWith(".env"))) {
        const text = readFileSync(join(record, f), "utf8");
        out[text.match(/^__CMD__=(.*)$/m)![1]] = text;
      }
      return out;
    },
  };
}

function runHarness(h: Harness, extra: Record<string, string> = {}) {
  const tmp = join(h.repo, "..", "tmp");
  mkdirSync(tmp, { recursive: true });
  const r = spawnSync("bash", [join(h.repo, SCRIPT), h.sha], {
    cwd: h.repo,
    env: { ...baseEnv(), ...SECRETS, PATH: `${h.stubs}:${process.env.PATH}`, TMPDIR: tmp, CI_LOCAL_LOG_DIR: h.logDir, ...extra },
    encoding: "utf8",
    timeout: 60_000,
  });
  return { ...r, out: r.stdout + r.stderr, tmp };
}

const quiet = (calls: string[]) => calls.filter((c) => !/^supabase (status|stop)\b/.test(c));

describe("ci-local.sh end to end against stubbed commands", () => {
  it("executes every workflow command, in order, and reports CLEAN only after cleanup", () => {
    const h = makeHarness("clean");
    const r = runHarness(h);
    expect(r.status, r.out).toBe(0);
    const db = jobRuns("db.yml", "db").filter((c) => !c.startsWith('eval "$(supabase status -o env)"'));
    const unit = jobRuns("unit-tests.yml", "unit").filter((c) => !db.includes(c));
    const expected = [...db, ...unit, "npx tsc --noEmit", "npm run lint"];
    expect(quiet(h.calls())).toEqual(expected.map((c) => c.replace(/^NODE_OPTIONS=\S+ /, "")));
    expect(r.stdout).toMatch(/cleanup\s+PASS/);
    expect(r.stdout).toContain("ci-local: CLEAN");
    expect(readFileSync(join(h.logDir, "summary.txt"), "utf8")).toMatch(/cleanup\s+PASS/);
    expect(h.calls()).toContain("supabase stop --no-backup");
    expect(readdirSync(r.tmp)).toEqual([]); // worktree and temp root removed
    // Supabase containers read mounted checkout files (the email template) as another user.
    expect(readFileSync(join(h.base, "mode"), "utf8")).toMatch(/^-rw-r--r--/);
    for (const log of readdirSync(h.logDir)) expect(statSync(join(h.logDir, log)).mode & 0o077, log).toBe(0);
  });

  it("refuses to run when an array gains an entry main() would not execute", () => {
    const h = makeHarness("drift", (s) => s.replace('  "npm run test:unit"\n)', '  "npm run test:unit"\n  "npm run extra-step"\n)'));
    const r = runHarness(h);
    expect(r.status).toBe(70);
    expect(r.stderr).toMatch(/out of sync/);
    expect(h.calls()).toEqual([]);
    expect(readdirSync(r.tmp)).toEqual([]);
  });

  it("executes an entry added to both the command and step tables", () => {
    const h = makeHarness("added", (s) =>
      s
        .replace('  "npm run test:unit"\n)', '  "npm run test:unit"\n  "npm run extra-step"\n)')
        .replace("CI_UNIT_STEPS=(npm-ci test-unit)", "CI_UNIT_STEPS=(npm-ci test-unit extra)")
        .replace(" test-unit typecheck lint cleanup)", " test-unit extra typecheck lint cleanup)"),
    );
    const r = runHarness(h);
    expect(h.calls()).toContain("npm run extra-step");
    expect(r.status, r.out).toBe(0);
  });

  it.each(["lint", "cleanup", "test-db", "test-unit"])(
    "refuses a new command that reuses the step name %s, which could hide its failure",
    (name) => {
      const h = makeHarness(`reuse-${name}`, (s) =>
        s
          .replace('  "npm run test:unit"\n)', '  "npm run test:unit"\n  "npm run extra-step"\n)')
          .replace("CI_UNIT_STEPS=(npm-ci test-unit)", `CI_UNIT_STEPS=(npm-ci test-unit ${name})`),
      );
      const r = runHarness(h);
      expect(r.status, r.out).toBe(70);
      expect(r.stderr).toMatch(/reuse a step name/);
      expect(h.calls()).toEqual([]);
      expect(readdirSync(r.tmp)).toEqual([]);
    },
  );

  it("exits non-zero and never prints CLEAN when stopping the stack fails", () => {
    const h = makeHarness("stopfail");
    writeFileSync(join(h.repo, "..", "fail-stop"), "");
    const r = runHarness(h);
    expect(r.status).not.toBe(0);
    expect(r.out).not.toContain("ci-local: CLEAN");
    expect(r.stdout).toMatch(/cleanup\s+FAIL/);
    expect(r.stderr).toMatch(/supabase stop failed/);
    expect(r.stderr).toMatch(/NOT CLEAN/);
    expect(readFileSync(join(h.logDir, "summary.txt"), "utf8")).toMatch(/cleanup\s+FAIL/);
  });

  it("gives steps only allowlisted variables, so Resend, Bunny and other third-party credentials never reach them", () => {
    const h = makeHarness("env");
    const r = runHarness(h);
    expect(r.status, r.out).toBe(0);
    const envs = Object.entries(h.envs());
    expect(envs.length).toBeGreaterThan(5);
    for (const [cmd, text] of envs) {
      for (const [name, value] of Object.entries(SECRETS)) {
        expect(text, `${cmd} saw ${name}`).not.toMatch(new RegExp(`^${name}=`, "m"));
        expect(text, `${cmd} saw the value of ${name}`).not.toContain(value);
      }
      expect(text).toMatch(/^PATH=/m);
      if (cmd !== "supabase status -o env" && cmd !== "supabase stop --no-backup") expect(text).toMatch(/^CI=true$/m);
    }
    const dbEnv = h.envs()["npm run test:db"];
    expect(dbEnv).toContain("SUPABASE_TEST_URL=http://127.0.0.1:54321");
    expect(h.envs()["npm run test:unit"]).not.toMatch(/^SUPABASE_(?!TELEMETRY_DISABLED=1$)/m);
    for (const value of Object.values(SECRETS)) expect(r.out).not.toContain(value);
  });
});

describe("ci-local.sh never reports CLEAN for a failed or skipped step", () => {
  const order = ["npm ci", "supabase start -x studio,imgproxy,edge-runtime,logflare,vector,realtime,supavisor", "supabase db reset", "supabase status -o env",
    "npm run test:db", "npm run db:types:check", "npm run test:unit", "npx tsc --noEmit", "npm run lint"];
  const steps = ["npm-ci", "supabase-start", "db-reset", "export-env", "test-db", "db-types-check", "test-unit", "typecheck", "lint"];

  it.each(order.map((cmd, i) => [steps[i], cmd]))("step %s failing is FAIL and NOT CLEAN, and cleanup still runs", (step, cmd) => {
    const h = makeHarness(`fail-${step}`);
    h.mark("fail", cmd);
    const r = runHarness(h);
    expect(r.status).toBe(1);
    expect(r.out).not.toContain("ci-local: CLEAN");
    expect(r.stdout).toMatch(new RegExp(`^  ${step}\\s+FAIL$`, "m"));
    if (step === "npm-ci") expect(r.stdout).toMatch(/^ {2}lint\s+SKIPPED$/m);
    if (["npm-ci", "supabase-start", "db-reset", "export-env"].includes(step)) expect(r.stdout).toMatch(/^ {2}test-db\s+SKIPPED$/m);
    expect(h.calls().includes("supabase stop --no-backup")).toBe(step !== "npm-ci");
    expect(readdirSync(r.tmp)).toEqual([]);
  });
});

describe("ci-local.sh leaves things it did not create alone", () => {
  const touchesStack = (h: Harness) => h.calls().filter((c) => /^supabase (start|db|stop)/.test(c));

  it.each([
    ["an existing container", "containers", "c1\n", /already exists/],
    ["a saved volume", "volumes", "v1\n", /saved local database volume/],
    ["a docker listing error", "docker-broken", "", /cannot be ruled out/],
    ["a remote docker daemon", "docker-endpoint", "ssh://somewhere\n", /only uses a local daemon/],
  ])("refuses %s without starting, resetting or stopping anything", (_label, file, text, message) => {
    const h = makeHarness(`existing-${file}`);
    h.mark(file, text);
    const r = runHarness(h);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(message);
    expect(h.calls()).toEqual([]);
    expect(readdirSync(r.tmp)).toEqual([]);
  });

  it("refuses a stack that another checkout starts while npm ci runs", () => {
    const h = makeHarness("appears");
    h.mark("appear-during-npm-ci");
    const r = runHarness(h);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/already exists/);
    expect(r.stdout).toMatch(/^ {2}supabase-start\s+FAIL$/m);
    expect(touchesStack(h)).toEqual([]);
  });

  it("keeps another worktree's registration when its folder is missing", () => {
    const h = makeHarness("prune");
    h.git("worktree", "add", "-q", "--detach", join(h.base, "other"));
    rmSync(join(h.base, "other"), { recursive: true });
    expect(runHarness(h).status).toBe(0);
    expect(h.git("worktree", "list", "--porcelain")).toContain(join(h.base, "other"));
  });

  it("refuses a log directory that already holds results, and accepts a relative one", () => {
    const h = makeHarness("logs");
    const relative = runHarness(h, { CI_LOCAL_LOG_DIR: "../rel-logs" });
    expect(relative.status, relative.out).toBe(0);
    const again = runHarness(h, { CI_LOCAL_LOG_DIR: "../rel-logs" });
    expect(again.status).toBe(1);
    expect(again.stderr).toMatch(/not empty/);
  });

  it("stops the stack and removes the worktree on Ctrl-C, even when Ctrl-C is pressed again", async () => {
    const h = makeHarness("signal");
    h.mark("slow-start");
    // Like a real CLI, this turns Ctrl-C back on even though it inherited it as ignored.
    h.mark("slow-stop", `const fs = require("node:fs");
      process.on("SIGINT", () => process.exit(1));
      fs.writeFileSync(${JSON.stringify(join(h.base, "stop-ready"))}, "");
      setTimeout(() => fs.writeFileSync(${JSON.stringify(join(h.base, "stop-finished"))}, ""), 1000);`);
    const tmp = join(h.base, "tmp");
    mkdirSync(tmp);
    const child = spawn("bash", [join(h.repo, SCRIPT), h.sha], {
      cwd: h.repo,
      env: { ...baseEnv(), PATH: `${h.stubs}:${process.env.PATH}`, TMPDIR: tmp, CI_LOCAL_LOG_DIR: h.logDir },
      detached: true,
      stdio: "ignore",
    });
    const exited = once(child, "exit");
    const ready = (name: string) => expect.poll(() => existsSync(join(h.base, name)), { timeout: 15_000 }).toBe(true);
    // Not when the call is logged: the stub still runs `env` then, and bash ignores a Ctrl-C whose child ended normally,
    // so the stub would go on and sleep for its full 20 seconds.
    await ready("start-ready");
    process.kill(-child.pid!, "SIGINT");
    await ready("stop-ready");
    process.kill(-child.pid!, "SIGINT");
    const [code] = await exited;
    expect(code).toBe(130);
    expect(existsSync(join(h.base, "stop-finished"))).toBe(true);
    expect(readdirSync(tmp)).toEqual([]);
  }, 40_000);
});

describe("ci-local.sh cleanup time limit", () => {
  it("kills a stuck supabase stop, still removes the worktree, and is NOT CLEAN", () => {
    const h = makeHarness("hang", (s) => s.replace("CLEANUP_LIMIT=180", "CLEANUP_LIMIT=1"));
    h.mark("hang-stop");
    const started = Date.now();
    const r = runHarness(h);
    expect(Date.now() - started).toBeLessThan(15_000);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/supabase stop failed/);
    expect(r.stdout).toMatch(/cleanup\s+FAIL/);
    expect(r.out).not.toContain("ci-local: CLEAN");
    expect(readdirSync(r.tmp)).toEqual([]);
  }, 40_000);
});

describe("ci-local.sh tests what CI would test", () => {
  it("refuses a sha that does not contain the current origin/main", () => {
    const h = makeHarness("behind");
    h.git("commit", "-q", "--allow-empty", "-m", "newer main");
    h.git("push", "-q", "origin", "main");
    const r = runHarness(h);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/does not contain the current origin\/main/);
    expect(h.calls()).toEqual([]);
    expect(readdirSync(r.tmp)).toEqual([]);
  });

  it("refuses when origin/main cannot be fetched", () => {
    const h = makeHarness("nofetch");
    rmSync(join(h.base, "origin.git"), { recursive: true });
    const r = runHarness(h);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/could not fetch origin main/);
  });

  it("refuses to run a copy of the script that differs from the sha's own", () => {
    const h = makeHarness("othercopy");
    writeFileSync(join(h.repo, SCRIPT), `${readFileSync(join(h.repo, SCRIPT), "utf8")}# edited\n`);
    const r = runHarness(h);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/run its own copy/);
    expect(h.calls()).toEqual([]);
    expect(readdirSync(r.tmp)).toEqual([]);
  });

  it("shows a Supabase CLI version warning on screen and in the summary", () => {
    const h = makeHarness("version");
    h.mark("cli-version", "1.0.0\n");
    const r = runHarness(h);
    expect(r.stderr).toMatch(/warning: supabase CLI 1\.0\.0 differs/);
    expect(readFileSync(join(h.logDir, "summary.txt"), "utf8")).toMatch(/warning:\s+supabase CLI 1\.0\.0/);
  });

  it("drops oddly named variables and exported functions too", () => {
    const h = makeHarness("odd");
    const r = runHarness(h, { "my-secret.token": "val-odd", "BASH_FUNC_npm%%": "() { echo val-function; }" });
    expect(r.status, r.out).toBe(0);
    for (const text of [r.out, ...Object.values(h.envs())]) expect(text).not.toMatch(/val-odd|val-function/);
  });
});

describe("ci-local.sh loopback parsing", () => {
  const check = (pair: string) =>
    spawnSync("bash", ["-c", `source ${SCRIPT}; check_loopback_pairs "$PAIR"`], { cwd: ROOT, env: { ...baseEnv(), PAIR: pair }, encoding: "utf8" });

  const refused: Array<[string, string]> = [
    ["disguised user-info", `SUPABASE_DB_URL=postgres://localhost@${HOSTED}/db`],
    ["disguised user-info with a port", `SUPABASE_DB_URL=postgres://localhost:80@${HOSTED}/db`],
    ["a loopback-looking prefix", `SUPABASE_DB_URL=postgres://user:${SECRET}@127.0.0.1.${HOSTED}`],
    ["https user-info", `NEXT_PUBLIC_SUPABASE_URL=https://localhost:443@${HOSTED}`],
    ["two @ signs", `SUPABASE_DB_URL=postgres://a@localhost@${HOSTED}/db`],
    ["host= override", `SUPABASE_DB_URL=postgres://localhost/db?host=${HOSTED}`],
    ["hostaddr= override", `SUPABASE_DB_URL=postgres://localhost/db?sslmode=disable&hostaddr=203.0.113.9`],
    ["service= override", `SUPABASE_DB_URL=postgres://localhost/db?service=${SECRET}`],
    ["servicefile= override", `SUPABASE_DB_URL=postgres://localhost/db?servicefile=/tmp/${SECRET}`],
    ["a percent-encoded host parameter", `SUPABASE_DB_URL=postgres://localhost/db?%68ost=${HOSTED}`],
    ["a percent-encoded service parameter", `SUPABASE_DB_URL=postgres://localhost/db?%73ervice=${SECRET}`],
    ["an upper-case override", `SUPABASE_DB_URL=postgres://localhost/db?HOSTADDR=203.0.113.9`],
    ["an override after an http query", `SUPABASE_URL=http://localhost:54321/?a=1&host=${HOSTED}`],
    ["a multi-host list", `SUPABASE_DB_URL=postgres://localhost,${HOSTED}/db`],
    ["a multi-host list with ports", `SUPABASE_DB_URL=postgres://localhost:5432,${HOSTED}:5432/db`],
    ["a non-numeric port", `SUPABASE_DB_URL=postgres://localhost:abc/db`],
    ["an empty port", `SUPABASE_DB_URL=postgres://localhost:/db`],
    ["a fragment", `SUPABASE_DB_URL=postgres://localhost/db#@${HOSTED}`],
    ["an unknown scheme", `SUPABASE_DB_URL=ftp://localhost/db`],
    ["a host with a path-like suffix", `SUPABASE_URL=http://localhost.${HOSTED}/`],
    ["a backslash trick", `SUPABASE_URL=http://localhost\\@${HOSTED}/`],
    ["a filesystem path outside PGHOST", `SUPABASE_DB_URL=/var/run/postgresql`],
    ["PGHOST naming a remote host", `PGHOST=${HOSTED}`],
    ["a PGHOST host list", `PGHOST=localhost,${HOSTED}`],
    ["PGHOSTADDR pointing elsewhere", `PGHOSTADDR=203.0.113.9`],
    ["a PGSERVICE", `PGSERVICE=${SECRET}`],
  ];
  it.each(refused)("refuses %s without printing the value", (_label, pair) => {
    const r = check(pair);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain(`refusing: ${pair.split("=")[0]} is not a loopback`);
    const text = r.stdout + r.stderr;
    for (const leak of [SECRET, HOSTED, "203.0.113.9"]) expect(text).not.toContain(leak);
  });

  const accepted: string[] = [
    "SUPABASE_TEST_URL=http://localhost:54321",
    "SUPABASE_TEST_URL=http://127.0.0.1",
    "SUPABASE_DB_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres",
    "NEXT_PUBLIC_SUPABASE_URL=http://[::1]:54321",
    "NEXT_PUBLIC_SUPABASE_URL=https://localhost",
    "SUPABASE_DB_URL=postgres://localhost/db?sslmode=disable",
    "SUPABASE_DB_URL=postgres://u:p%40ss@localhost:5432/postgres?application_name=x",
    "SUPABASE_LOCAL_DB_HOST=localhost",
    "SUPABASE_LOCAL_DB_HOST=127.0.0.1",
    "PGHOST=::1",
    "PGHOST=localhost",
    "PGHOST=/var/run/postgresql",
    "PGHOSTADDR=127.0.0.1",
    "SUPABASE_DB_URL=",
    "PGSERVICE=",
    "UNRELATED_VARIABLE=https://example.com",
  ];
  it.each(accepted)("accepts %s", (pair) => {
    const r = check(pair);
    expect(r.status, r.stderr).toBe(0);
  });
});
