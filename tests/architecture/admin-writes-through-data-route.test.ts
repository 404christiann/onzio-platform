import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { posix, resolve } from "node:path";
import { describe, expect, it } from "vitest";

// Admin UI code (app/admin/**, components/admin/**) must not open its own browser Supabase client.
// Table writes go through createClient() from "@/lib/admin-client", which POSTs to /api/admin/data;
// that route checks the session and club role and calls revalidateClub (see
// tests/architecture/editor-routes-revalidate.test.ts). A direct browser client would bypass both.
// Storage uploads through the admin-client's .storage are fine: they do not import a banned module.
// Admin code may still load browser-client code indirectly: every local module (lib/, components/,
// hooks/, app/, ...) reachable from admin files through the import graph that imports a browser client
// (found dynamically, so a new helper or shared component is covered at once), and every allowlisted
// admin file, must make no insert/update/upsert/delete/rpc call.

const root = resolve(import.meta.dirname, "../..");
const ADMIN_DIRS = ["app/admin", "components/admin"];
// Admin UI files outside ADMIN_DIRS, imported by the protected admin layout
// (app/admin/(protected)/layout.tsx). They are graph roots so their imports and any writes are
// covered. Not allowlisted and not in the banned-import suite: AdminShell imports lib/supabase-browser
// for auth only (getUser / signOut). The "explicit root entries" suite checks each exists and makes no write calls.
const EXTRA_ROOTS = ["components/AdminShell.tsx"];

// Repo-relative module paths (no extension) of the browser clients. "@/lib/supabase" is matched exactly:
// lib/supabase-server.ts and lib/supabase-service-role.ts are not browser clients.
const BANNED_LOCAL = new Set(["lib/supabase-browser", "lib/supabase"]);
const BANNED_PACKAGE = "@supabase/supabase-js";
// @supabase/ssr is banned only for createBrowserClient; createServerClient (app/admin/auth/callback/route.ts) is server-side.
const SSR_PACKAGE = "@supabase/ssr";

// Files that import a banned module on purpose. Every entry needs a one-line reason; the tests below
// fail if an entry rots (file gone, no banned import any more, or table writes added).
const ALLOWLIST: Record<string, string> = {
  "app/admin/login/page.tsx":
    "uses lib/supabase-browser for auth only (signInWithOtp / verifyOtp); no table writes.",
  "components/admin/injury-report/CinematicInjuryReportEditor.tsx":
    "passes the lib/supabase schema client only to fetchInjuryPreviewRoster, a read; no table writes.",
};

// .from(...).insert/update/upsert/delete(, allowing whitespace and newlines between the links.
const TABLE_WRITE_RE = /\.from\(\s*[^)]*\)\s*\.\s*(?:insert|update|upsert|delete)\s*\(/;
const QUERY_WRITE_RE = /\.\s*(?:insert|update|upsert|delete|rpc)\s*\(/;

// Any .insert( .update( .upsert( .delete( .rpc( call, chained or not. Storage calls
// (.storage.from(..).upload/remove/list/move/copy/createSignedUrl...) are not in the list.
// It also matches Map/Set .delete( and read-only .rpc(; those go in WRITE_CALL_EXCEPTIONS, never in a looser regex.
const WRITE_METHODS = ["insert", "update", "upsert", "delete", "rpc"] as const;
type WriteMethod = (typeof WRITE_METHODS)[number];
const WRITE_CALL_RE = new RegExp(`\\.\\s*(${WRITE_METHODS.join("|")})\\s*\\(`, "g");

// The one sanctioned admin writer: lib/admin-client.ts writes only by fetch to /api/admin/data
// (and the storage/media routes). It imports lib/supabase-browser for the auth session, so it is
// excluded from the read-only helper set and checked on its own below.
const SANCTIONED_WRITER = "lib/admin-client.ts";

// Per file, per method: a write-looking call that is not a Supabase write. One-line reason each; the
// rot check fails if the file is no longer checked or the method no longer matches in it.
const WRITE_CALL_EXCEPTIONS: Record<string, Partial<Record<WriteMethod, string>>> = {};

// Imports that are not code modules and so have no file to follow.
const ASSET_IMPORT_RE = /\.(?:css|scss|sass|svg|png|jpe?g|gif|webp|avif|ico|json|md|txt|woff2?)$/i;

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(resolve(root, dir), { withFileTypes: true })) {
    const rel = `${dir}/${entry.name}`;
    if (entry.isDirectory()) out.push(...walk(rel));
    else if (/\.tsx?$/.test(entry.name)) out.push(rel);
  }
  return out.sort();
}

const read = (path: string) => readFileSync(resolve(root, path), "utf8");

type ImportRef = { specifier: string; clause: string };

// Static imports, side-effect imports, re-exports, dynamic import() and require().
function importsOf(source: string): ImportRef[] {
  const refs: ImportRef[] = [];
  const fromRe = /\b(?:import|export)\s+([^;]*?)\s*from\s*["']([^"']+)["']/g;
  const bareRe = /\bimport\s*["']([^"']+)["']/g;
  const callRe = /\b(?:import|require)\s*\(\s*["']([^"']+)["']\s*\)/g;
  for (const m of source.matchAll(fromRe)) refs.push({ specifier: m[2], clause: m[1] });
  for (const m of source.matchAll(bareRe)) refs.push({ specifier: m[1], clause: "" });
  for (const m of source.matchAll(callRe)) refs.push({ specifier: m[1], clause: "*" });
  return refs;
}

// "@/lib/x" and relative "../../lib/x(.ts)(/index)" both become "lib/x" (any directory, not only lib/).
// Package imports return null.
function toRepoModule(file: string, specifier: string): string | null {
  let path: string;
  if (specifier.startsWith("@/")) path = specifier.slice(2);
  else if (specifier.startsWith(".")) path = posix.normalize(posix.join(posix.dirname(file), specifier));
  else return null;
  return path.replace(/\.(?:tsx?|jsx?|mjs|cjs)$/, "").replace(/\/index$/, "");
}

function bannedImports(file: string, source: string): string[] {
  const hits: string[] = [];
  for (const { specifier, clause } of importsOf(source)) {
    const local = toRepoModule(file, specifier);
    if (local !== null && BANNED_LOCAL.has(local)) hits.push(specifier);
    else if (specifier === BANNED_PACKAGE) hits.push(specifier);
    else if (specifier === SSR_PACKAGE && (clause === "*" || /\bcreateBrowserClient\b|\*\s+as\b/.test(clause))) {
      hits.push(`${specifier} (createBrowserClient)`);
    }
  }
  return hits;
}

// "dir/x" -> the file it loads: dir/x.ts, dir/x.tsx, dir/x/index.ts or dir/x/index.tsx.
function resolveModuleFile(module: string): string | null {
  for (const candidate of [`${module}.ts`, `${module}.tsx`, `${module}/index.ts`, `${module}/index.tsx`]) {
    const abs = resolve(root, candidate);
    if (existsSync(abs) && statSync(abs).isFile()) return candidate;
  }
  return null;
}

// Every local file reachable from the seeds (seeds included) through relative or "@/" imports, following
// every local edge transitively in any directory (lib/, components/, hooks/, app/, ...). Package and
// asset imports are skipped. Local code imports that resolve to no file are returned, so a resolver gap
// fails loudly instead of silently shrinking the checked set. The reached set stops import cycles.
function importClosure(seeds: string[]): { reached: string[]; unresolved: string[] } {
  const reached = new Set<string>(seeds);
  const unresolved: string[] = [];
  const queue = [...seeds];
  for (let i = 0; i < queue.length; i++) {
    const file = queue[i];
    for (const { specifier } of importsOf(read(file))) {
      const resolvedModule = toRepoModule(file, specifier);
      if (resolvedModule === null) continue;
      const target = resolveModuleFile(resolvedModule);
      if (target === null) {
        if (!ASSET_IMPORT_RE.test(specifier)) unresolved.push(`${file} -> ${specifier}`);
        continue;
      }
      if (reached.has(target)) continue;
      reached.add(target);
      queue.push(target);
    }
  }
  return { reached: [...reached].sort(), unresolved };
}

type WriteCall = { method: WriteMethod; line: number; text: string };

function writeCalls(source: string): WriteCall[] {
  return [...source.matchAll(WRITE_CALL_RE)].map((m) => {
    const line = source.slice(0, m.index).split("\n").length;
    return { method: m[1] as WriteMethod, line, text: source.split("\n")[line - 1].trim() };
  });
}

function unexemptedWriteCalls(path: string): string[] {
  const exempt = WRITE_CALL_EXCEPTIONS[path] ?? {};
  return writeCalls(read(path))
    .filter(({ method }) => !(method in exempt))
    .map(({ method, line, text }) => `${path}:${line} .${method}( -> ${text}`);
}

const allFiles = ADMIN_DIRS.flatMap(walk);
const checkedFiles = allFiles.filter((path) => !(path in ALLOWLIST));
const closure = importClosure([...allFiles, ...EXTRA_ROOTS]);
// Local modules admin code loads (any directory, roots included) that import a browser Supabase client
// themselves. lib/admin-client.ts is excluded and checked on its own below.
const browserClientModules = closure.reached.filter(
  (path) => path !== SANCTIONED_WRITER && bannedImports(path, read(path)).length > 0,
);
const browserClientLibHelpers = browserClientModules.filter((path) => path.startsWith("lib/"));
const readOnlyCheckedFiles = new Set([...browserClientModules, ...Object.keys(ALLOWLIST)]);

describe("admin file discovery", () => {
  it("finds admin files, including ones that write through lib/admin-client", () => {
    expect(allFiles.length).toBeGreaterThan(0);
    expect(checkedFiles.length).toBeGreaterThan(0);
    const viaAdminClient = allFiles.filter((path) =>
      importsOf(read(path)).some(({ specifier }) => toRepoModule(path, specifier) === "lib/admin-client"),
    );
    expect(viaAdminClient.length).toBeGreaterThan(0);
  });
});

describe("banned-import detector", () => {
  const file = "components/admin/roster/Example.tsx";
  it.each([
    ['import { createClient } from "@/lib/supabase-browser";'],
    ['import { supabase } from "@/lib/supabase";'],
    ["import { supabase } from '../../../lib/supabase';"],
    ['import { createClient } from "../../../lib/supabase-browser.ts";'],
    ['import { createBrowserClient } from "@supabase/ssr";'],
    ['import * as ssr from "@supabase/ssr";'],
    ['import { createClient } from "@supabase/supabase-js";'],
    ['import type { SupabaseClient } from "@supabase/supabase-js";'],
    ['export { supabase } from "@/lib/supabase";'],
    ['const mod = await import("@/lib/supabase-browser");'],
  ])("flags %s", (source) => {
    expect(bannedImports(file, source)).not.toEqual([]);
  });

  it.each([
    ['import { createClient } from "@/lib/admin-client";'],
    ['import { createClient } from "@/lib/supabase-server";'],
    ['import { createServiceRoleClient } from "@/lib/supabase-service-role";'],
    ['import { createServerClient } from "@supabase/ssr";'],
    ['import { fetchActiveSeason } from "@/lib/queries";'],
    ['import { thing } from "./supabase";'],
  ])("allows %s", (source) => {
    expect(bannedImports(file, source)).toEqual([]);
  });

  it("detects multi-line table writes", () => {
    expect(TABLE_WRITE_RE.test('db\n  .from("players")\n  .update({ hometown })')).toBe(true);
    expect(TABLE_WRITE_RE.test('db.storage.from("media").upload(path, file)')).toBe(false);
  });
});

describe("write-call detector", () => {
  it.each([
    ['db.from("players").update({ hometown })', "update"],
    ['db\n  .from("players")\n  .delete()\n  .eq("id", id)', "delete"],
    ['client.schema("onzio").from("t").insert([row])', "insert"],
    ['db.from("t") . upsert ({ id })', "upsert"],
    ['supabase.rpc("save_about_editor", { payload })', "rpc"],
    ['supabase\n  .rpc("x")', "rpc"],
    ["export const _x = (c: any) => c.from(\"t\").update({});", "update"],
    // Not a Supabase write, matched on purpose: such a hit needs a WRITE_CALL_EXCEPTIONS entry.
    ["seen.delete(key)", "delete"],
  ])("flags %s", (source, method) => {
    expect(writeCalls(source).map((call) => call.method)).toEqual([method]);
  });

  it.each([
    ['db.storage.from("media").upload(path, file)'],
    ['db.storage.from("media").remove([path])'],
    ['db.from("players").select("*").eq("id", id)'],
    ["const update = (patch: Patch) => patch;"],
    ["function insert(row: Row) {}"],
    ["supabase.auth.updateUser({ email })"],
    ["node.insertBefore(child, ref)"],
    ["rpcCall(\"x\")"],
    ["row.deleted_at(now)"],
    ["// update the roster"],
  ])("allows %s", (source) => {
    expect(writeCalls(source)).toEqual([]);
  });

  it("reports the line of each call", () => {
    expect(writeCalls('const a = 1;\nconst b = 2;\ndb.from("t").insert({})')).toEqual([
      { method: "insert", line: 3, text: 'db.from("t").insert({})' },
    ]);
  });
});

describe("import closure discovery", () => {
  it("resolves every relative and @/ code import reachable from admin code", () => {
    expect(closure.unresolved, "these imports resolve to no file; fix resolveModuleFile").toEqual([]);
  });

  it("follows non-lib imports out of admin code (HomepageEditor -> components/Nav)", () => {
    expect(closure.reached).toContain("components/Nav.tsx");
  });

  it("reaches the sanctioned writer and finds the known browser-client lib helpers", () => {
    expect(closure.reached).toContain(SANCTIONED_WRITER);
    expect(browserClientModules).not.toContain(SANCTIONED_WRITER);
    expect(browserClientLibHelpers).toContain("lib/queries.ts");
    expect(browserClientLibHelpers).toContain("lib/admin-dashboard-data.ts");
    expect(browserClientLibHelpers.length).toBeGreaterThanOrEqual(6);
  });
});

describe("local modules that admin code loads and that import a browser client stay read-only", () => {
  // Admin code imports these (directly or through other local modules, in any directory), and they reach
  // Supabase with a browser client. A write here would run in the admin's browser and bypass /api/admin/data.
  it.each(browserClientModules)("%s", (path) => {
    expect(
      unexemptedWriteCalls(path),
      `${path} is loaded by admin UI code and imports a browser Supabase client, so it must not insert/update/upsert/delete/rpc; move the write to createClient() from "@/lib/admin-client"`,
    ).toEqual([]);
  });
});

describe("allowlisted admin files make no write calls", () => {
  it.each(Object.keys(ALLOWLIST))("%s", (path) => {
    expect(
      unexemptedWriteCalls(path),
      `${path} is allowlisted to import a browser Supabase client, so it must not insert/update/upsert/delete/rpc; move the write to createClient() from "@/lib/admin-client"`,
    ).toEqual([]);
  });
});

describe("explicit root entries make no write calls", () => {
  it.each(EXTRA_ROOTS)("%s exists", (path) => {
    expect(existsSync(resolve(root, path)), `${path} no longer exists; remove it from EXTRA_ROOTS`).toBe(true);
  });

  it.each(EXTRA_ROOTS)("%s", (path) => {
    expect(
      unexemptedWriteCalls(path),
      `${path} is admin UI code that imports a browser Supabase client, so it must not insert/update/upsert/delete/rpc; move the write to createClient() from "@/lib/admin-client"`,
    ).toEqual([]);
  });
});

describe("sanctioned writer", () => {
  it(`${SANCTIONED_WRITER} writes only through fetch to /api/admin/data, never a direct table call`, () => {
    const source = read(SANCTIONED_WRITER);
    expect(source).toContain('fetch("/api/admin/data"');
    expect(
      writeCalls(source).map(({ method, line, text }) => `${SANCTIONED_WRITER}:${line} .${method}( -> ${text}`),
      `${SANCTIONED_WRITER} must send writes to /api/admin/data, not call the Supabase client directly`,
    ).toEqual([]);
  });
});

describe("write-call exceptions", () => {
  it("every entry has a reason, is a checked file, and still matches", () => {
    const problems: string[] = [];
    for (const [path, methods] of Object.entries(WRITE_CALL_EXCEPTIONS)) {
      if (!readOnlyCheckedFiles.has(path)) {
        problems.push(`${path}: no longer a checked browser-client module or allowlisted file; remove its exception`);
        continue;
      }
      const matched = new Set(writeCalls(read(path)).map((call) => call.method));
      for (const [method, reason] of Object.entries(methods)) {
        if (!reason?.trim()) problems.push(`${path} .${method}(: needs a one-line reason`);
        if (!matched.has(method as WriteMethod)) problems.push(`${path} no longer calls .${method}(; remove the exception`);
      }
    }
    expect(problems).toEqual([]);
  });
});

describe("admin UI code does not import a browser Supabase client", () => {
  it.each(checkedFiles)("%s", (path) => {
    expect(
      bannedImports(path, read(path)),
      `${path} imports a browser Supabase client; write through createClient() from "@/lib/admin-client" instead`,
    ).toEqual([]);
  });
});

describe("browser-client allowlist", () => {
  const entries = Object.entries(ALLOWLIST);

  it.each(entries)("%s has a reason", (_path, reason) => {
    expect(reason.trim().length).toBeGreaterThan(0);
  });

  it.each(entries)("%s exists, still imports a banned module, and has no table writes", (path) => {
    expect(existsSync(resolve(root, path)), `${path} no longer exists; remove it from the allowlist`).toBe(true);
    const source = read(path);
    expect(
      bannedImports(path, source).length,
      `${path} no longer imports a browser Supabase client; remove it from the allowlist`,
    ).toBeGreaterThan(0);
    expect(
      TABLE_WRITE_RE.test(source),
      `${path} writes a table through .from(...); move the write to "@/lib/admin-client"`,
    ).toBe(false);
  });
});

describe("lib/queries stays read-only", () => {
  // Admin files import read helpers from lib/queries, which uses the browser client internally.
  // That is safe only while lib/queries.ts never writes.
  it("lib/queries.ts has no .insert/.update/.upsert/.delete/.rpc( calls", () => {
    const source = read("lib/queries.ts");
    const hits = [...source.matchAll(new RegExp(QUERY_WRITE_RE.source, "g"))].map(
      (m) => `line ${source.slice(0, m.index).split("\n").length}: ${m[0]}`,
    );
    expect(hits, "lib/queries.ts must stay read-only").toEqual([]);
  });
});
