import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

// Christian's rule for the Onzio assistant (docs/specs/onzio-assistant.md): it calls the app layer only, never the
// database. Form writes go through lib/signups/form-mutations.ts, the log through lib/signups/assistant-log-service.ts.

const ROOT = resolve(import.meta.dirname, "../..");
const DIRS = ["lib/assistant", "app/api/admin/signups/assistant"];
const files = DIRS.flatMap((dir) =>
  (readdirSync(resolve(ROOT, dir), { recursive: true, withFileTypes: true }))
    .filter((entry) => entry.isFile() && /\.tsx?$/.test(entry.name) && !entry.parentPath.includes("__tests__"))
    .map((entry) => relative(ROOT, join(entry.parentPath, entry.name))));
/** Source without comments, so prose never counts as a call. */
const code = (path: string) =>
  readFileSync(resolve(ROOT, path), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

describe("the assistant never reaches the database directly", () => {
  it("finds the engine and its four routes", () => {
    expect(files).toContain("lib/assistant/service.ts");
    expect(files.filter((path) => path.endsWith("/route.ts"))).toHaveLength(4);
  });

  it.each(files)("%s", (path) => {
    const text = code(path);
    expect(text, "imports a Supabase client").not.toMatch(/["'](?:@supabase\/|@\/lib\/supabase)/);
    expect(text, "calls the database").not.toMatch(/\.(?:rpc|from|schema)\s*\(/);
    // forms-service.ts also holds the raw RPC wrappers. Its reads are fine.
    expect(text, "calls a form RPC wrapper").not.toMatch(/\b(?:saveForm|changeFormLifecycle|restoreFormSnapshot)\b/);
  });

  it("keeps the routes on the engine alone: every form and log call is in lib/assistant/service.ts", () => {
    for (const path of files.filter((file) => file !== "lib/assistant/service.ts")) {
      expect(code(path), path).not.toMatch(/form-mutations|assistant-log-service|recordAssistantOutcome/);
    }
  });
});
