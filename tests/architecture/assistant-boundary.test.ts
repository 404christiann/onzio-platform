import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

// Christian's rule for the Onzio assistant (docs/specs/onzio-assistant.md): it calls the app layer only, never the
// database. Form writes go through lib/signups/form-mutations.ts, the log through lib/signups/assistant-log-service.ts.

const ROOT = resolve(import.meta.dirname, "../..");
const SCREENS = "components/admin/signups/assistant";
const DIRS = ["lib/assistant", "app/api/admin/signups/assistant", "app/admin/(protected)/signups/(builder)/assistant", SCREENS];
const files = DIRS.flatMap((dir) =>
  (readdirSync(resolve(ROOT, dir), { recursive: true, withFileTypes: true }))
    .filter((entry) => entry.isFile() && /\.tsx?$/.test(entry.name) && !entry.parentPath.includes("__tests__"))
    .map((entry) => relative(ROOT, join(entry.parentPath, entry.name))));
/** Source without comments, so prose never counts as a call. */
const code = (path: string) =>
  readFileSync(resolve(ROOT, path), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

describe("the assistant never reaches the database directly", () => {
  it("finds the engine and its five routes", () => {
    expect(files).toContain("lib/assistant/service.ts");
    expect(files.filter((path) => path.endsWith("/route.ts"))).toHaveLength(5);
  });

  it.each(files)("%s", (path) => {
    const text = code(path);
    expect(text, "imports a Supabase client").not.toMatch(/["'](?:@supabase\/|@\/lib\/supabase)/);
    expect(text, "calls the database").not.toMatch(/\.(?:rpc|from|schema)\s*\(/);
    // forms-service.ts also holds the raw RPC wrappers. Its reads are fine.
    expect(text, "calls a form RPC wrapper").not.toMatch(/\b(?:saveForm|changeFormLifecycle|restoreFormSnapshot)\b/);
  });

  it("gives the screens the engine's types and nothing that runs", () => {
    const screens = files.filter((path) => path.startsWith(SCREENS));
    expect(screens.length).toBeGreaterThan(5);
    for (const path of screens) {
      for (const line of code(path).match(/^import .*assistant\/service.*$|^import .*forms-service.*$/gm) ?? []) {
        expect(line, path).toMatch(/^import type /);
      }
      // Every request goes through signupsRequest, which reaches /api/admin/signups/** only.
      expect(code(path), path).not.toMatch(/\bfetch\s*\(/);
    }
  });

  it("keeps the AI's part away from everything that writes or reads, and its SDK on the server", () => {
    const chat = files.filter((path) => path.startsWith("lib/assistant/chat/"));
    expect(chat).toHaveLength(6);
    for (const path of chat) {
      expect(code(path), path).not.toMatch(/assistant\/service|form-mutations|assistant-log-service|data-client|console\./);
      // forms-service.ts is only there for the shape of a form.
      for (const line of code(path).match(/^import .*(?:-service).*$/gm) ?? []) expect(line, path).toMatch(/^import type /);
    }
    const everything = ["app", "components", "hooks", "lib"].flatMap((dir) =>
      readdirSync(resolve(ROOT, dir), { recursive: true, encoding: "utf8" }).filter((name) => /\.tsx?$/.test(name) && !name.includes("__tests__")).map((name) => join(dir, name)));
    const using = (pattern: RegExp) => everything.filter((path) => pattern.test(code(path)));
    expect(using(/^import (?!type ).*@anthropic-ai\/sdk/m)).toEqual(["lib/assistant/chat/model.ts"]);
    const running = (path: string) => (code(path).match(/^import (?!type ).*assistant\/chat\/.*$/gm) ?? []).length > 0;
    expect(using(/assistant\/chat\//).filter((path) => !path.startsWith("lib/assistant/chat/") && running(path)).sort())
      .toEqual(["app/api/admin/signups/assistant/chat/route.ts", "lib/assistant/converse.ts"]);
  });

  it("never logs or keeps what staff typed: the files that hold it log fixed codes only", () => {
    for (const path of ["lib/assistant/converse.ts", "app/api/admin/signups/assistant/chat/route.ts", "lib/signups/assistant-spend-service.ts"]) {
      const text = code(path);
      for (const line of text.match(/console\..*/g) ?? []) expect(line, path).toMatch(/console\.(?:error|warn)\((?:event\("|JSON\.stringify\(\{ event: ")/);
      expect(text, path).not.toMatch(/catch\s*\(/);
    }
    for (const path of files.filter((file) => file.startsWith(SCREENS))) expect(code(path), path).not.toMatch(/localStorage|sessionStorage|console\./);
  });

  it("keeps the routes on the engine alone: every form and log call is in lib/assistant/service.ts", () => {
    for (const path of files.filter((file) => file !== "lib/assistant/service.ts")) {
      expect(code(path), path).not.toMatch(/(?<!type .*)(?:form-mutations|assistant-log-service)|recordAssistantOutcome/);
    }
  });
});
