import { existsSync, readdirSync, readFileSync } from "node:fs";
import { posix, resolve } from "node:path";
import { describe, expect, it } from "vitest";

// Admin UI code (app/admin/**, components/admin/**) must not open its own browser Supabase client.
// Table writes go through createClient() from "@/lib/admin-client", which POSTs to /api/admin/data;
// that route checks the session and club role and calls revalidateClub (see
// tests/architecture/editor-routes-revalidate.test.ts). A direct browser client would bypass both.
// Storage uploads through the admin-client's .storage are fine: they do not import a banned module.

const root = resolve(import.meta.dirname, "../..");
const ADMIN_DIRS = ["app/admin", "components/admin"];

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

// "@/lib/x" and relative "../../lib/x(.ts)(/index)" both become "lib/x".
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

const allFiles = ADMIN_DIRS.flatMap(walk);
const checkedFiles = allFiles.filter((path) => !(path in ALLOWLIST));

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
