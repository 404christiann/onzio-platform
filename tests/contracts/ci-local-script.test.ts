import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

// scripts/ci-local.sh stands in for the CI db and unit jobs during a GitHub Actions outage.
// These tests pin its early exits (nothing created, nothing secret printed) and that the
// commands it runs are still the `run:` steps of the two workflows. None of them need docker.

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

  it("runs every array entry it is checked against", () => {
    const body = readFileSync(join(ROOT, SCRIPT), "utf8");
    for (const i of [0, 1, 2, 3, 4]) expect(body).toContain(`"\${CI_DB_RUN[${i}]}"`);
    expect(body).toContain('"${CI_UNIT_RUN[1]}"');
    expect(arrayOf("CI_UNIT_RUN")[0]).toBe(arrayOf("CI_DB_RUN")[0]); // npm ci runs once for both jobs
  });
});
