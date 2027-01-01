import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { branchMigrations, classifyMigrationChanges, compareMigrations, DUPLICATE_MESSAGE, EDITED_MESSAGE, NOT_APPLIED_MESSAGE, parseApplied } from "../../scripts/check-migrations-applied.mjs";

const root = process.cwd();
const SCRIPT = resolve(root, "scripts/check-migrations-applied.mjs");
const WORKFLOW_FILE = readFileSync(resolve(root, ".github/workflows/migration-gate.yml"), "utf8");
// The header comment names the forbidden commands; only the steps must be free of them.
const WORKFLOW = WORKFLOW_FILE.split("\n").filter((line) => !line.trimStart().startsWith("#")).join("\n");

function runGate(input: string, args: string[]) {
  try {
    const stdout = execFileSync("node", [SCRIPT, ...args], { input, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] });
    return { status: 0, stdout };
  } catch (error) {
    const failed = error as { status: number; stdout: string; stderr: string };
    return { status: failed.status, stdout: failed.stdout, stderr: failed.stderr };
  }
}

/** The applied list as the Management API returns it, from file names. */
const applied = (...files: string[]) => JSON.stringify(branchMigrations(files));

/** Runs the production comparison with a branch that holds the given migration files. */
function compareBranch(files: string[], list: string) {
  const directory = mkdtempSync(join(tmpdir(), "migration-gate-branch-"));
  try {
    for (const file of files) writeFileSync(join(directory, file), "select 1;\n");
    return runGate(list, ["--applied", directory]);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

describe("production migration gate", () => {
  it("passes when every branch migration is applied to production", () => {
    const files = ["20261124120000_a.sql", "20261125000000_b.sql"];
    expect(compareMigrations(branchMigrations(files), branchMigrations(files))).toEqual({ duplicates: [], localOnly: [], renamed: [], remoteOnly: [] });
    expect(compareBranch(files, applied(...files)).status).toBe(0);
  });

  it("fails with the exact message when the branch adds a migration production does not have", () => {
    const result = compareBranch(["20261124120000_a.sql", "20261126000000_b.sql"], applied("20261124120000_a.sql"));
    expect(result.status).toBe(1);
    expect(result.stdout).toContain("Not applied to production: 20261126000000_b");
    expect(result.stderr?.trim()).toBe("apply to prod first (needs christian's go), then re-run");
    expect(NOT_APPLIED_MESSAGE).toBe("apply to prod first (needs christian's go), then re-run");
  });

  it("fails when two files in the branch share a version, even an applied one", () => {
    const result = compareBranch(["20261124120000_a.sql", "20261124120000_other.sql"], applied("20261124120000_a.sql"));
    expect(result.status).toBe(1);
    expect(result.stdout).toContain("Used by more than one file: 20261124120000");
    expect(result.stderr?.trim()).toBe(DUPLICATE_MESSAGE);
  });

  it("fails when production applied that version from a different file", () => {
    const result = compareBranch(["20261124120000_mine.sql"], applied("20261124120000_theirs.sql"));
    expect(result.status).toBe(1);
    expect(result.stdout).toContain("20261124120000_mine (production has 20261124120000_theirs)");
    expect(result.stderr?.trim()).toBe(DUPLICATE_MESSAGE);
  });

  it("matches a production entry without a recorded name on its version", () => {
    for (const entry of [{ version: "20261124120000" }, { version: "20261124120000", name: "" }, { version: "20261124120000", name: null }]) {
      expect(compareBranch(["20261124120000_a.sql"], JSON.stringify([entry])).status).toBe(0);
    }
  });

  it("only warns when production has a migration the branch lacks", () => {
    const result = compareBranch(["20261124120000_a.sql"], applied("20261124120000_a.sql", "20261127000000_b.sql"));
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("::warning");
    expect(result.stdout).toContain("20261127000000");
  });

  it("refuses an empty or unexpected production list instead of passing", () => {
    for (const bad of ["", "[]", "{}", '{"message":"Forbidden"}', "<html>", "[{}]", '[{"version":1}]', '[{"version":"x"}]', "[null]"]) {
      expect(() => parseApplied(bad), bad).toThrow();
      expect(compareBranch([], bad).status, bad).toBe(1);
    }
  });

  it("refuses a migration file without a version instead of leaving it out", () => {
    expect(branchMigrations(["20261124120000_a.sql", "README.md"])).toEqual([{ version: "20261124120000", name: "a" }]);
    for (const file of ["add_table.sql", "2026_short.sql", "20261124120000.sql"]) {
      expect(() => branchMigrations([file]), file).toThrow(/no version/);
    }
  });

  it("refuses to run without a mode", () => {
    expect(runGate(applied("20261124120000_a.sql"), []).status).toBe(1);
  });

  it("the workflow is read-only, and only the step that reads the list gets secrets", () => {
    for (const write of ["db push", "migration repair", "migration up", "db reset", "db query", "migration squash", "supabase link"]) {
      expect(WORKFLOW).not.toContain(write);
    }
    // One request, a plain GET: no method, body or upload option.
    expect(WORKFLOW.match(/\bcurl\b/g)).toHaveLength(1);
    expect(WORKFLOW).toContain('"https://api.supabase.com/v1/projects/$SUPABASE_PROJECT_REF/database/migrations"');
    expect(WORKFLOW).not.toMatch(/--request|-X |--data|--json|--form|--upload-file/);
    expect(WORKFLOW).not.toMatch(/projects\/[a-z]{20}\b/);
    const step = WORKFLOW.slice(WORKFLOW.indexOf("- name: Read the production"), WORKFLOW.indexOf("- name: Compare branch"));
    const names = (text: string) => [...text.matchAll(/secrets\.(\w+)/g)].map((match) => match[1]).sort();
    expect(names(WORKFLOW)).toEqual(["MIGRATION_LIST_TOKEN", "SUPABASE_PROJECT_REF"]);
    expect(names(step)).toEqual(names(WORKFLOW));
  });

  it("uses only GitHub's own actions, pinned to a commit", () => {
    const uses = [...WORKFLOW.matchAll(/uses: (\S+)/g)].map((match) => match[1]);
    expect(uses.length).toBeGreaterThan(0);
    for (const action of uses) expect(action).toMatch(/^actions\/[\w-]+@[0-9a-f]{40}$/);
  });

  it("passes a pull request that changes no migration, without needing secrets", () => {
    expect(classifyMigrationChanges("")).toEqual({ added: [], edited: [] });
    const result = runGate("", ["--changes"]);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("changed=false");
  });

  it("marks a pull request that adds a migration for the production check", () => {
    const diff = "A\0supabase/migrations/20261126000000_new.sql\0";
    expect(classifyMigrationChanges(diff)).toEqual({ added: ["supabase/migrations/20261126000000_new.sql"], edited: [] });
    const result = runGate(diff, ["--changes"]);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("changed=true");
  });

  it("fails a pull request that edits or deletes an existing migration, even one production already has", () => {
    for (const diff of ["M\0supabase/migrations/20261124120000_hero_video_poster.sql\0", "D\0supabase/migrations/20261124120000_hero_video_poster.sql\0"]) {
      expect(classifyMigrationChanges(diff).edited).toHaveLength(1);
      const result = runGate(diff, ["--changes"]);
      expect(result.status, diff).toBe(1);
      expect(result.stderr?.trim()).toBe(EDITED_MESSAGE);
    }
  });

  it("reads a non-ASCII migration name as itself, from real git -z output", () => {
    const repo = mkdtempSync(join(tmpdir(), "migration-gate-"));
    try {
      const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" });
      git("init", "-q");
      git("-c", "user.email=t@example.test", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "base");
      mkdirSync(join(repo, "supabase/migrations"), { recursive: true });
      const name = "supabase/migrations/20261126000000_caf\u00e9.sql";
      writeFileSync(join(repo, name), "select 1;\n");
      git("add", ".");
      git("-c", "user.email=t@example.test", "-c", "user.name=t", "commit", "-q", "-m", "add");
      // Without -z git quotes the name ("supabase/migrations/...caf\303\251.sql"), which a line parser misses.
      expect(git("diff", "--no-renames", "--name-status", "HEAD~1", "HEAD", "--", "supabase/migrations")).toContain('"supabase/');
      const diff = git("diff", "--no-renames", "--name-status", "-z", "HEAD~1", "HEAD", "--", "supabase/migrations");
      expect(classifyMigrationChanges(diff)).toEqual({ added: [name], edited: [] });
      expect(runGate(diff, ["--changes"]).stdout).toContain("changed=true");
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  it("fails on diff output it cannot parse instead of reading it as no change", () => {
    for (const bad of [
      'A\t"supabase/migrations/20261126000000_caf\\303\\251.sql"\n',
      "A\0supabase/migrations/one.sql\0M\0",
      'A\0"supabase/migrations/quoted.sql"\0',
      "R100\0supabase/migrations/old.sql\0",
      "A\0docs/not-a-migration.md\0",
    ]) {
      expect(() => classifyMigrationChanges(bad), JSON.stringify(bad)).toThrow(/unparseable/);
      expect(runGate(bad, ["--changes"]).status, JSON.stringify(bad)).toBe(1);
    }
  });

  it("fails, not passes, when a migration is added and a production secret is missing", () => {
    const step = WORKFLOW.slice(WORKFLOW.indexOf("- name: Read the production"), WORKFLOW.indexOf("- name: Compare branch"));
    for (const secret of ["MIGRATION_LIST_TOKEN", "SUPABASE_PROJECT_REF"]) {
      expect(step).toContain(`[ -n "$${secret}" ] || missing="$missing ${secret}"`);
    }
    expect(step).toContain("exit 1");
    // Every production step depends on the migration diff, never on whether secrets happen to be set.
    expect(WORKFLOW.match(/if: steps\.changes\.outputs\.changed == 'true'/g)).toHaveLength(2);
  });

  it("runs on every pull request so it can be required, and skips only fork pull requests", () => {
    expect(WORKFLOW).not.toMatch(/paths:/);
    expect(WORKFLOW).toContain("github.event.pull_request.head.repo.full_name == github.repository");
  });
});
