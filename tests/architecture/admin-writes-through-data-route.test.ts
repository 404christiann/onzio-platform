import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { posix, resolve } from "node:path";
import { describe, expect, it } from "vitest";

// Admin UI code (app/admin/**, components/admin/**) must not open its own browser Supabase client.
// Table writes go through createClient() from "@/lib/admin-client", which POSTs to /api/admin/data;
// that route checks the session and club role and calls revalidateClub (see
// tests/architecture/editor-routes-revalidate.test.ts). A direct browser client would bypass both.
// Admin code may still reach a direct write indirectly, e.g. components/Nav.tsx passing a browser client
// into a lib helper that calls .update on it. So every local module (lib/, components/, hooks/, app/, ...)
// reachable from admin files through the import graph is analyzed call by call; see "Write rule" below.
//
// This is static text analysis (a tokenizer, not a type checker). It does not cover a client reached in
// ways the tokenizer cannot see: computed property names (db[name](...)), eval / new Function, a client
// pulled out of an untyped container, a method detached from its receiver (const { update } = q), or a
// storage bucket handle the walk cannot follow back to a `.storage` link: one passed in on its own as a
// parameter (function f(bucket) { bucket.upload(...) }), a class field (this.bucket.upload(...)), an
// object property (deps.bucket.upload(...)), a destructured handle (const { bucket } = x), a handle
// returned by a helper (const bucket = getBucket(c)). Such a call cannot be told
// apart from el.remove() and is ignored. A handle saved in a local IS covered, through its initializer
// and through later plain assignments in the same scope (let bucket = null; bucket = c.storage.from("m")),
// through aliases, and through every branch of `?:` / `??` / `||` / `&&` (for `a && b` only b): it is
// walked back to its clients and flagged unless every branch is a client created in this file (see
// makeOriginExpander). A destructuring reassignment (`({ q } = other)`, `[bucket] = [...]`) is an
// assignment that is not an allowed origin, so it is flagged. A handle saved from a lowercase-rooted
// `x.from(...)` (`const { storage } = c; storage.from("m")`, a `storage` parameter) is storage-shaped
// and flagged.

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

// Write rule
// ----------
// The detector finds every call of a write method, reached by `.name(`, `?.name(`, `["name"](`,
// `['name'](`, `[`name`](`, with optional `!`, `?.(`, `<T>(` or `.call( / .apply( / .bind(` before the
// arguments. For each call it walks the receiver backwards (property links, call arguments, index
// access, `!`, `(x as T)` / `(await x)` parentheses) down to its root: an identifier, `this`, `new X`,
// or "<expr>" when the walk cannot follow the expression.
//
//   Write methods:   insert / update / upsert / delete / rpc.
//   Storage methods: upload / remove / move / copy / update / uploadToSignedUrl.
//
// Shape of a call:
//   "storage"  the receiver or one of its origin branches has a `.storage` link (any write or storage
//              method), or a storage-only method is called directly on `x.from(..)` at the call site
//              where x is not a capitalized name (`storage.from("b").upload()`, not
//              `Buffer.from(d).copy()`). A saved handle is storage-shaped through a `.storage` link or a
//              lowercase-rooted `x.from(...)` (`const { storage } = c; storage.from("m")`, a `storage`
//              parameter); `const buf = Buffer.from(d); buf.copy(t)` and
//              `const nodes = Array.from(x); nodes[0].remove()` have no shape.
//   "table"    a write method on a receiver or origin branch with a `.from` / `.schema` / `.rpc` link;
//              `rpc` is always table-shaped, whatever its receiver.
//   none       any other write-method call (Map/Set .delete, chart.update, an adapter's .insert).
//              Storage-only method names with no storage shape (el.remove(), arr.copy()) are ignored.
// Origins (see makeOriginExpander): a root identifier whose nearest binding is a `const` / `let` /
// `var` is replaced by every branch of its initializer and of each later plain assignment to that same
// binding (`name = rhs`): `a ? b : c` gives b and c, `a ?? b` / `a || b` give a and b, `a && b` gives only b,
// recursively and through aliases. This is used when some branch has a `.storage` / `.from` / `.schema` / `.rpc` link.
// So `let bucket; bucket = c.storage.from("m"); bucket.remove([p])`,
// `const h = x ? c.storage.from("a") : other; h.upload()` and
// `const bucket = c.storage.from("m"); const b = bucket; b.remove([p])` are storage-shaped, and
// `const q = c.from("t"); q.update({})` is table-shaped, whether or not `c` is traced. The nearest
// binding stops the walk: a parameter (of a function or of any arrow, expression-bodied included), a
// catch or for / for-of / for-in variable, or an inner `const` / `let` / `var`, even one with no
// storage initializer, so `(bucket) => bucket.remove()` and `for (const bucket of nodes) bucket.remove()`
// beside an outer `const bucket = c.storage.from("m")` have no shape. A bare parameter
// (`function f(bucket) { bucket.upload() }`) has nothing to walk and keeps no shape.
// When a receiver was replaced by its origins, it is traced (rule 1) only when EVERY origin branch,
// later assignments included, is traced; otherwise tracing uses the call-site receiver. The scoped
// exceptions always match the call-site receiver (`bucket`, `q`).
//
// A call is allowed only when one of these holds:
//   1. Traced: the receiver's root is a client created in this file, and this file imports no browser
//      client. A client is created in a file by calling a factory value-imported there:
//      createClient from lib/admin-client, createClient / createPublicClient from lib/supabase-server,
//      createServiceRoleClient from lib/supabase-service-role, createServerClient from @supabase/ssr.
//      The root is traced when it is
//        - the factory call itself: `createClient().from(..)`, `(await createClient()).from(..)`;
//        - a call of a file-local helper with no parameters whose whole body returns a traced chain:
//          `function serviceSchema() { return createServiceRoleClient().schema("onzio"); }` or
//          `const onzio = () => createServiceRoleClient().schema("onzio")`;
//        - an identifier that resolves, from the block it is used in outwards, to a `const` / `let` /
//          `var` whose every declarator of that name in that block is initialized by nothing but
//          `[await] <traced chain> [as T]`: `const supabase = await createClient()`,
//          `const db = supabase.schema("onzio")`, `const q = supabase.from("t")`.
//      Not traced: a parameter (of the enclosing function, or of any expression-bodied arrow in the
//      file with that name), a destructured name, a catch or loop variable, a name that is ever
//      assigned to, a class field (`this.client`), an imported client, a `declare`d or `any` value,
//      `a ?? createClient()`, `cond ? createClient() : other`, `wrap(createClient())`, and anything
//      else the walk cannot follow. Type-only imports create nothing. See "Bindings" below.
//   2. A "non-supabase" scoped exception names this file, this method and this exact receiver
//      expression (e.g. `pending`, `tabs.current`). It can only excuse a call with no shape: a
//      table- or storage-shaped call is never excused by it.
//   3. A "passed-in-admin-client" scoped exception names this file, this method, the shape and the
//      receiver's root identifier, for a table-shaped insert / update / upsert / delete or a
//      storage-shaped call. Only the files in PASSED_IN_ADMIN_CLIENT_FILES may have one.
//   4. An "admin-client-beside-browser-client" scoped exception, in an ALLOWLIST file only: see the
//      ScopedException type.
// Everything else fails, including a storage write on a client passed in as an argument, and a storage
// write through a local bucket handle (`const bucket = c.storage.from("m"); bucket.upload(..)`, or one
// assigned later, or `x ? a.storage.from() : b.storage.from()`, `a ?? b`, `a || b`, `a && b`) when ANY origin
// branch is not an admin / server client created in this file (a parameter, a browser client, any
// client in a file that imports a browser client, an `any`, a call result, an expression the walk
// cannot follow).
const WRITE_METHODS = ["insert", "update", "upsert", "delete", "rpc"] as const;
type WriteMethod = (typeof WRITE_METHODS)[number];
const STORAGE_WRITE_METHODS = ["upload", "remove", "move", "copy", "update", "uploadToSignedUrl"];
const WRITE_METHOD_SET: ReadonlySet<string> = new Set(WRITE_METHODS);
const DETECTED_METHODS: ReadonlySet<string> = new Set([...WRITE_METHODS, ...STORAGE_WRITE_METHODS]);
const TABLE_LINKS = new Set(["from", "schema", "rpc"]);

// The one sanctioned admin writer: lib/admin-client.ts writes only by fetch to /api/admin/data
// (and the storage/media routes). It imports lib/supabase-browser for the auth session, so it is
// excluded from the write-checked set and checked on its own below.
const SANCTIONED_WRITER = "lib/admin-client.ts";
const ADMIN_CLIENT_MODULE = "lib/admin-client";
// Factories whose call creates a client in the calling file. lib/admin-client's client POSTs to
// /api/admin/data (and the storage/media routes); the others are server-only, so a file calling one
// cannot be running in the admin's browser.
const CLIENT_FACTORIES: Record<string, string[]> = {
  [ADMIN_CLIENT_MODULE]: ["createClient"],
  "lib/supabase-server": ["createClient", "createPublicClient"],
  "lib/supabase-service-role": ["createServiceRoleClient"],
};
const SSR_FACTORIES = ["createServerClient"];

// Scoped exceptions (rules 2 and 3 above). `receiver` is the exact normalized receiver expression for
// "non-supabase" (root and property links, `()` for a call, `[]` for a computed index) and the root
// identifier for "passed-in-admin-client". The rot check fails if an entry no longer excuses a call.
//
// A third kind, "admin-client-beside-browser-client", exists for ALLOWLIST files only. Such a file
// imports a browser client, so rule 1 traces nothing in it; this kind excuses one storage-shaped call
// whose exact receiver is rooted at a lib/admin-client client created in that file.
type ScopedException =
  | { kind: "non-supabase"; receiver: string; method: WriteMethod; reason: string }
  | { kind: "passed-in-admin-client"; receiver: string; method: string; shape: "table" | "storage"; reason: string }
  | { kind: "admin-client-beside-browser-client"; receiver: string; method: string; reason: string };
type ExceptionTable = Record<string, ScopedException[]>;

const nonSupabase = (receiver: string, method: WriteMethod, reason: string): ScopedException => ({
  kind: "non-supabase",
  receiver,
  method,
  reason,
});
const passedInAdminClient = (
  receiver: string,
  method: string,
  shape: "table" | "storage",
  reason: string,
): ScopedException => ({ kind: "passed-in-admin-client", receiver, method, shape, reason });

// The only helpers allowed to write on a client passed in as an argument. Each types that parameter
// as ReturnType<typeof createClient> from a type-only lib/admin-client import, and every current
// caller passes createClient() from lib/admin-client (the /api/admin/data route).
const PASSED_IN_ADMIN_CLIENT_FILES = [
  "components/admin/roster/rose-city/rose-city-roster-save.ts",
  "lib/season-totals-save.ts",
];

const refMap = (ref: string) => `${ref} is a useRef(new Map()); not a Supabase client.`;
const refSet = (ref: string) => `${ref} is a useRef(new Set()); not a Supabase client.`;
const ROSTER_CLIENT =
  "`client` is the RosterClient parameter (ReturnType<typeof createClient>, type-only lib/admin-client import); callers pass createClient() from lib/admin-client.";

const WRITE_EXCEPTIONS: ExceptionTable = {
  "components/admin/AdminSectionRail.tsx": [nonSupabase("rowRefs.current", "delete", refMap("rowRefs"))],
  "components/admin/AdminTabs.tsx": [nonSupabase("tabRefs.current", "delete", refMap("tabRefs"))],
  "components/admin/ClassicAnalyticsPage.tsx": [
    nonSupabase("chart", "update", 'Chart.js instance (chartRef.current); chart.update("none") redraws it.'),
  ],
  "components/admin/club-settings/ClassicBranding.tsx": [nonSupabase("owned.current", "delete", refSet("owned"))],
  "components/admin/club-settings/rose-city/RoseCityBranding.tsx": [
    nonSupabase("owned.current", "delete", refSet("owned")),
  ],
  "components/admin/homepage/ClassicHomepageEditor.tsx": [
    nonSupabase("known.current", "delete", refMap("known")),
    nonSupabase("preparing.current", "delete", refSet("preparing")),
  ],
  "components/admin/homepage/HeroVideoControl.tsx": [
    nonSupabase("localThumbs", "delete", "module-level WeakMap of local thumbnails; not a Supabase client."),
  ],
  "components/admin/injury-report/CinematicInjuryReportEditor.tsx": [
    {
      kind: "admin-client-beside-browser-client",
      receiver: "createClient().storage.from()",
      method: "upload",
      reason:
        "upload through createClient() from lib/admin-client (its storage route); the file's lib/supabase import is the allowlisted read client and is not the receiver.",
    },
  ],
  "components/admin/news/NewsArticleFields.tsx": [
    nonSupabase("api", "update", "NewsFieldsApi prop; api.update patches the local editor draft."),
  ],
  "components/admin/programs/useProgramsEditor.ts": [
    nonSupabase("ownedUploads.current", "delete", refMap("ownedUploads")),
    nonSupabase("pendingPickers.current", "delete", refSet("pendingPickers")),
  ],
  "components/admin/roster/ClassicRosterPage.tsx": [
    nonSupabase("next", "delete", "a new Set(current) copy inside a state updater; not a Supabase client."),
  ],
  "components/admin/roster/rose-city/RoseCityRosterPage.tsx": [
    nonSupabase("next", "delete", "a new Set(current) copy inside a state updater; not a Supabase client."),
  ],
  "components/admin/roster/rose-city/rose-city-roster-save.ts": [
    passedInAdminClient("client", "insert", "table", `players insert. ${ROSTER_CLIENT}`),
    passedInAdminClient("client", "update", "table", `players update. ${ROSTER_CLIENT}`),
    passedInAdminClient("client", "upsert", "table", `season seed table upsert. ${ROSTER_CLIENT}`),
    passedInAdminClient("client", "upload", "storage", `roster photo upload (uploadRosterPhoto). ${ROSTER_CLIENT}`),
  ],
  "components/admin/schedule/rose-city/rose-city-schedule-save.ts": [
    nonSupabase("api", "insert", "MatchesApi adapter; RoseCityScheduleEditor builds it on createClient() from lib/admin-client."),
    nonSupabase("api", "update", "MatchesApi adapter; RoseCityScheduleEditor builds it on createClient() from lib/admin-client."),
  ],
  "components/admin/shop/ClassicShopPageEditor.tsx": [
    nonSupabase("ownedUploads.current", "delete", refMap("ownedUploads")),
    nonSupabase("cleanupInFlight.current", "delete", refSet("cleanupInFlight")),
  ],
  "components/admin/sponsors/ClassicSponsorsPage.tsx": [
    nonSupabase("ownedUploads.current", "delete", refSet("ownedUploads")),
  ],
  "components/admin/sponsors/classic-sponsors-save.ts": [
    nonSupabase("writer", "insert", "SponsorWriter adapter; ClassicSponsorsPage/RoseCitySponsorsEditor build it on lib/admin-client."),
    nonSupabase("writer", "update", "SponsorWriter adapter; ClassicSponsorsPage/RoseCitySponsorsEditor build it on lib/admin-client."),
  ],
  "components/admin/sponsors/rose-city/RoseCitySponsorsEditor.tsx": [
    nonSupabase("ownedUploads.current", "delete", refSet("ownedUploads")),
  ],
  "components/admin/standings/useStandingsEditor.ts": [
    nonSupabase("dropped.current", "delete", refSet("dropped")),
    nonSupabase("owned.current", "delete", refSet("owned")),
  ],
  "components/admin/stats/CombinedStatsPage.tsx": [nonSupabase("tabs.current", "delete", refMap("tabs"))],
  "components/admin/stats/StatsWorkspace.tsx": [
    nonSupabase("next", "delete", "a new Set(previous) copy inside a state updater; not a Supabase client."),
  ],
  "components/admin/stats/rose-city/RoseCityStatsPage.tsx": [nonSupabase("tabs.current", "delete", refMap("tabs"))],
  "components/admin/tryouts/ClassicTryoutsPageEditor.tsx": [
    nonSupabase("uploads.current", "delete", refSet("uploads")),
  ],
  "components/admin/ui/AdminPhotoManager.tsx": [
    nonSupabase("undoToastIds.current", "delete", refSet("undoToastIds")),
    nonSupabase("undoSlots.current", "delete", refSet("undoSlots")),
  ],
  "components/admin/ui/AdminToast.tsx": [
    nonSupabase("actions.current", "delete", refMap("actions")),
    nonSupabase("exitTimers.current", "delete", refSet("exitTimers")),
  ],
  "components/admin/ui/UnsavedGuardDialog.tsx": [
    nonSupabase("registrations.current", "delete", refMap("registrations")),
  ],
  "components/admin/ui/useAnimatedList.ts": [
    nonSupabase("leaving.current", "delete", refMap("leaving")),
    nonSupabase("movement.current", "delete", refMap("movement")),
  ],
  "components/telemetry/logo-seen.ts": [
    nonSupabase("dwelling", "delete", "new Map<Element, Timer>() of dwell timers; not a Supabase client."),
    nonSupabase("visible", "delete", "new Set<Element>() of visible logos; not a Supabase client."),
  ],
  "lib/academy-page-scroll-lock.ts": [
    nonSupabase("lock.owners", "delete", "the Set of owners on a ScrollLock; not a Supabase client."),
    nonSupabase("academyScrollLocks", "delete", "module-level WeakMap<Document, ScrollLock>; not a Supabase client."),
  ],
  "lib/club-route-change.ts": [
    nonSupabase("waiting", "delete", "module-level Map of route-change timers; not a Supabase client."),
    nonSupabase("detached", "delete", "module-level Map of route-change timers; not a Supabase client."),
    nonSupabase("started", "delete", "module-level Map of started route changes; not a Supabase client."),
    nonSupabase("shown", "delete", "module-level Map of pending route changes; not a Supabase client."),
    nonSupabase("listeners", "delete", "module-level Set of subscribers; not a Supabase client."),
  ],
  "lib/homepage-editor/hero-video-upload.ts": [
    nonSupabase("listeners", "delete", "new Set of subscribers in the upload controller; not a Supabase client."),
  ],
  "lib/homepage-editor/recovery-storage.ts": [
    nonSupabase("drafts", "delete", "IndexedDB object store (tx.objectStore) of local drafts; not a Supabase client."),
    nonSupabase("cursor", "delete", "IndexedDB cursor over local draft files; not a Supabase client."),
  ],
  "lib/homepage-editor/useHomepageEditor.ts": [
    nonSupabase("pendingUploadCleanup.current", "delete", refSet("pendingUploadCleanup")),
    nonSupabase("cleanupTasks.current", "delete", refMap("cleanupTasks")),
    nonSupabase("uploading.current", "delete", refSet("uploading")),
    nonSupabase("uploadTasks.current", "delete", refMap("uploadTasks")),
  ],
  "lib/season-totals-save.ts": [
    passedInAdminClient(
      "supabase",
      "upsert",
      "table",
      "player/goalkeeper season stats and adjustments upserts; `supabase` is the AdminClient parameter (ReturnType<typeof createClient>, type-only lib/admin-client import); callers pass createClient() from lib/admin-client.",
    ),
  ],
};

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

// typeOnly: the import binds no runtime value (import type / export type, every named binding marked
// `type`, or typeof import("...")). It is still followed in the import graph and still counts as a
// banned import, but it never provides a client factory.
type ImportRef = { specifier: string; clause: string; typeOnly: boolean };

// `{ type A, type B as C }` with every binding type-only. A default or namespace binding is a value.
function allNamedBindingsTypeOnly(clause: string): boolean {
  const named = clause.match(/^\{([^}]*)\}$/);
  if (!named) return false;
  const bindings = named[1].split(",").map((b) => b.trim()).filter(Boolean);
  return bindings.length > 0 && bindings.every((b) => /^type\s/.test(b));
}

// Static imports, side-effect imports, re-exports, dynamic import() and require().
function importsOf(source: string): ImportRef[] {
  const refs: ImportRef[] = [];
  const fromRe = /\b(?:import|export)\s+([^;]*?)\s*from\s*["']([^"']+)["']/g;
  const bareRe = /\bimport\s*["']([^"']+)["']/g;
  const callRe = /(\btypeof\s+)?\b(?:import|require)\s*\(\s*["']([^"']+)["']\s*\)/g;
  for (const m of source.matchAll(fromRe)) {
    const clause = m[1];
    refs.push({ specifier: m[2], clause, typeOnly: /^type\s/.test(clause) || allNamedBindingsTypeOnly(clause) });
  }
  for (const m of source.matchAll(bareRe)) refs.push({ specifier: m[1], clause: "", typeOnly: false });
  for (const m of source.matchAll(callRe)) refs.push({ specifier: m[2], clause: "*", typeOnly: m[1] !== undefined });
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

// Local names of the client factories this file value-imports (see CLIENT_FACTORIES), e.g.
// `import { createClient as admin } from "@/lib/admin-client"` gives "admin". Empty when the file also
// imports a banned browser client: such a file gets no traced client at all. Type-only imports
// (import type, `{ type createClient }`, export type ... from, typeof import("...")), namespace and
// dynamic imports provide nothing.
// With "admin-client-only" it instead returns the lib/admin-client factories alone and ignores the
// banned-import rule; only the "admin-client-beside-browser-client" exception uses that.
function importedClientFactories(file: string, source: string, mode: "all" | "admin-client-only" = "all"): Set<string> {
  const names = new Set<string>();
  if (mode === "all" && bannedImports(file, source).length > 0) return names;
  for (const { specifier, clause, typeOnly } of importsOf(source)) {
    if (typeOnly) continue;
    const local = toRepoModule(file, specifier);
    if (mode === "admin-client-only" && local !== ADMIN_CLIENT_MODULE) continue;
    const exported = local !== null ? CLIENT_FACTORIES[local] : specifier === SSR_PACKAGE ? SSR_FACTORIES : undefined;
    const named = clause.match(/\{([^}]*)\}/);
    if (!exported || !named) continue;
    for (const binding of named[1].split(",").map((b) => b.trim())) {
      const m = binding.match(/^([\w$]+)(?:\s+as\s+([\w$]+))?$/);
      if (m && m[1] !== "type" && exported.includes(m[1])) names.add(m[2] ?? m[1]);
    }
  }
  return names;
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

// ---------------------------------------------------------------------------------------------------
// Tokenizer. Comments are dropped; string, template and regex literals become single tokens, so text
// inside them is never read as code. A template's ${...} parts are tokenized as code, wrapped in a
// synthetic ( ) pair placed before the template token. JSX text is not understood: an apostrophe pair
// or `//` in JSX text on one line is read as a string or comment up to the end of that line at most.
// ---------------------------------------------------------------------------------------------------
type Tok = { k: "id" | "str" | "tpl" | "dtpl" | "num" | "re" | "p"; v: string; pos: number };

const PUNCT3 = new Set(["...", "===", "!==", "??=", "||=", "&&=", "**="]);
const PUNCT2 = new Set(["?.", "=>", "==", "!=", "??", "||", "&&", "+=", "-=", "*=", "/=", "%=", "|=", "&=", "^=", "++", "--"]);
// A `/` after one of these starts a regex literal; after anything else it is division or JSX.
const REGEX_AFTER_PUNCT = new Set([
  "(", ",", "=", ":", "[", "!", "&", "|", "?", "{", ";", "=>", "==", "===", "!=", "!==", "??", "||", "&&", "+", "-", "*", "%", "~", "^", "...",
]);
const REGEX_AFTER_WORD = new Set(["return", "typeof", "case", "void", "in", "of", "delete", "throw", "yield", "await"]);

function tokenize(src: string): Tok[] {
  const toks: Tok[] = [];
  const n = src.length;

  const regexEnd = (start: number): number => {
    let inClass = false;
    for (let j = start + 1; j < n; j++) {
      const c = src[j];
      if (c === "\n") return -1;
      if (c === "\\") j++;
      else if (inClass) inClass = c !== "]";
      else if (c === "[") inClass = true;
      else if (c === "/") {
        j++;
        while (j < n && /[a-z]/i.test(src[j])) j++;
        return j;
      }
    }
    return -1;
  };

  const regexAllowed = (): boolean => {
    const last = toks.at(-1);
    if (!last) return true;
    if (last.k === "p") return REGEX_AFTER_PUNCT.has(last.v);
    return last.k === "id" && REGEX_AFTER_WORD.has(last.v);
  };

  // Tokenizes from i. Inside a template substitution it stops at the `}` that closes it.
  const run = (start: number, inSubstitution: boolean): number => {
    let i = start;
    let depth = 0;
    while (i < n) {
      const ch = src[i];
      const next = src[i + 1];
      if (ch === "/" && next === "/") {
        const nl = src.indexOf("\n", i);
        i = nl < 0 ? n : nl;
      } else if (ch === "/" && next === "*") {
        const end = src.indexOf("*/", i + 2);
        i = end < 0 ? n : end + 2;
      } else if (/\s/.test(ch)) {
        i++;
      } else if (/[A-Za-z_$]/.test(ch)) {
        let j = i + 1;
        while (j < n && /[\w$]/.test(src[j])) j++;
        toks.push({ k: "id", v: src.slice(i, j), pos: i });
        i = j;
      } else if (/[0-9]/.test(ch)) {
        let j = i + 1;
        while (j < n && /[\w.]/.test(src[j])) j++;
        toks.push({ k: "num", v: src.slice(i, j), pos: i });
        i = j;
      } else if (ch === '"' || ch === "'") {
        let j = i + 1;
        while (j < n && src[j] !== ch && src[j] !== "\n") j += src[j] === "\\" ? 2 : 1;
        if (j < n && src[j] === ch) {
          toks.push({ k: "str", v: src.slice(i + 1, j), pos: i });
          i = j + 1;
        } else {
          // No closing quote on this line (an apostrophe in JSX text): not a string.
          toks.push({ k: "p", v: ch, pos: i });
          i++;
        }
      } else if (ch === "`") {
        i = template(i);
      } else {
        if (ch === "/" && regexAllowed()) {
          const end = regexEnd(i);
          if (end > 0) {
            toks.push({ k: "re", v: src.slice(i, end), pos: i });
            i = end;
            continue;
          }
        }
        if (inSubstitution && ch === "{") depth++;
        if (inSubstitution && ch === "}") {
          if (depth === 0) return i;
          depth--;
        }
        const three = src.slice(i, i + 3);
        const two = src.slice(i, i + 2);
        const optionalChain = two === "?." && !/[0-9]/.test(src[i + 2] ?? "");
        const v = PUNCT3.has(three) ? three : PUNCT2.has(two) && (two !== "?." || optionalChain) ? two : ch;
        toks.push({ k: "p", v, pos: i });
        i += v.length;
      }
    }
    return n;
  };

  const template = (start: number): number => {
    let text = "";
    let dynamic = false;
    let j = start + 1;
    while (j < n && src[j] !== "`") {
      if (src[j] === "\\") {
        text += src.slice(j, j + 2);
        j += 2;
      } else if (src[j] === "$" && src[j + 1] === "{") {
        dynamic = true;
        toks.push({ k: "p", v: "(", pos: j });
        j = run(j + 2, true);
        toks.push({ k: "p", v: ")", pos: Math.min(j, n - 1) });
        j++;
      } else {
        text += src[j];
        j++;
      }
    }
    toks.push({ k: dynamic ? "dtpl" : "tpl", v: dynamic ? "" : text, pos: start });
    return j + 1;
  };

  run(0, false);
  return toks;
}

// Tokens plus bracket structure: match[i] is the partner of a ( [ { or ) ] } token (-1 if unmatched),
// parent[i] is the index of the innermost open bracket around token i (-1 at the top level).
type Lexed = { toks: Tok[]; match: number[]; parent: number[]; line: (i: number) => number; lines: string[] };

const CLOSERS: Record<string, string> = { ")": "(", "]": "[", "}": "{" };

function lex(source: string): Lexed {
  const toks = tokenize(source);
  const match = new Array<number>(toks.length).fill(-1);
  const parent = new Array<number>(toks.length).fill(-1);
  const stack: number[] = [];
  toks.forEach((t, i) => {
    parent[i] = stack.at(-1) ?? -1;
    if (t.k !== "p") return;
    if (t.v === "(" || t.v === "[" || t.v === "{") stack.push(i);
    else if (t.v in CLOSERS) {
      let s = stack.length - 1;
      while (s >= 0 && toks[stack[s]].v !== CLOSERS[t.v]) s--;
      if (s < 0) return;
      const open = stack[s];
      stack.length = s;
      match[open] = i;
      match[i] = open;
      parent[i] = stack.at(-1) ?? -1;
    }
  });
  const lineStarts = [0];
  for (let i = 0; i < source.length; i++) if (source[i] === "\n") lineStarts.push(i + 1);
  const line = (i: number): number => {
    const pos = toks[i].pos;
    let lo = 0;
    let hi = lineStarts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (lineStarts[mid] <= pos) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  };
  return { toks, match, parent, line, lines: source.split("\n") };
}

const isP = (t: Tok | undefined, ...vs: string[]): boolean => t !== undefined && t.k === "p" && vs.includes(t.v);
const isWord = (t: Tok | undefined, ...vs: string[]): boolean => t !== undefined && t.k === "id" && vs.includes(t.v);

// Words that can stand before `(` or an identifier without being a callee or a value.
const NON_VALUE_WORDS = new Set([
  "await", "return", "typeof", "void", "new", "delete", "in", "of", "instanceof", "yield", "throw", "case", "else", "do",
  "if", "for", "while", "switch", "with", "catch", "const", "let", "var", "function", "class", "import", "export",
  "default", "as", "satisfies", "extends", "async",
]);
// Tokens an expression can end with, so a following `(` is a call and a following `[` an index.
const endsValue = (t: Tok | undefined): boolean =>
  t !== undefined && ((t.k === "id" && !NON_VALUE_WORDS.has(t.v)) || isP(t, ")", "]", "!"));

// From a `>` at index b, the index of the `<` that opens the generic argument list, or -1.
function genericOpenBefore({ toks }: Lexed, b: number): number {
  let depth = 0;
  for (let j = b; j >= 0 && b - j < 80; j--) {
    if (isP(toks[j], ">")) depth++;
    else if (isP(toks[j], "<") && --depth === 0) return j;
    else if (isP(toks[j], ";")) return -1;
  }
  return -1;
}

// From a `<` at index k, the index just past the matching `>`, or -1.
function genericCloseAfter({ toks }: Lexed, k: number): number {
  let depth = 0;
  for (let j = k; j < toks.length && j - k < 80; j++) {
    if (isP(toks[j], "<")) depth++;
    else if (isP(toks[j], ">") && --depth === 0) return j + 1;
    else if (isP(toks[j], ";")) return -1;
  }
  return -1;
}

// A receiver chain: its root, then the links applied to it in source order.
type Link = { t: "prop"; name: string } | { t: "call" } | { t: "index" };
type Chain = { rootKind: "ident" | "this" | "new" | "unknown"; rootName: string; links: Link[]; start: number };

// The chain whose last token is toks[end], walked backwards to its root.
function chainEndingAt(lx: Lexed, end: number): Chain {
  const { toks, match, parent } = lx;
  const links: Link[] = [];
  let j = end;
  const unknown = (start: number): Chain => ({ rootKind: "unknown", rootName: "<expr>", links, start });
  for (;;) {
    const t = toks[j];
    if (!t) return unknown(Math.max(j, 0));
    if (isP(t, "!")) {
      j--;
    } else if (isP(t, ")")) {
      const open = match[j];
      if (open < 0) return unknown(j);
      let b = open - 1;
      if (isP(toks[b], "?.")) b--;
      if (isP(toks[b], ">")) {
        const lt = genericOpenBefore(lx, b);
        if (lt > 0 && toks[lt - 1].k === "id") b = lt - 1;
      }
      if (endsValue(toks[b])) {
        links.unshift({ t: "call" });
        j = b;
        continue;
      }
      // A parenthesized expression: (x), (x as T), (await x). Anything else is not followed.
      let s = open + 1;
      while (isWord(toks[s], "await")) s++;
      let innerEnd = j - 1;
      for (let a = s; a < j; a++) {
        if (parent[a] === open && isWord(toks[a], "as", "satisfies")) {
          innerEnd = a - 1;
          break;
        }
      }
      if (innerEnd < s) return unknown(open);
      const inner = chainEndingAt(lx, innerEnd);
      if (inner.rootKind === "unknown" || inner.start !== s) return unknown(open);
      return { rootKind: inner.rootKind, rootName: inner.rootName, links: [...inner.links, ...links], start: open };
    } else if (isP(t, "]")) {
      const open = match[j];
      if (open < 0) return unknown(j);
      const key = toks[open + 1];
      if (j - open === 2 && (key.k === "str" || key.k === "tpl")) links.unshift({ t: "prop", name: key.v });
      else links.unshift({ t: "index" });
      let b = open - 1;
      if (isP(toks[b], "?.")) b--;
      if (!endsValue(toks[b])) return unknown(open); // an array literal, not an index access
      j = b;
    } else if (t.k === "id") {
      if (isP(toks[j - 1], ".", "?.")) {
        links.unshift({ t: "prop", name: t.v });
        j -= 2;
      } else if (t.v === "this") {
        return { rootKind: "this", rootName: "this", links, start: j };
      } else if (NON_VALUE_WORDS.has(t.v)) {
        return unknown(j);
      } else if (isWord(toks[j - 1], "new")) {
        return { rootKind: "new", rootName: `new ${t.v}`, links, start: j - 1 };
      } else {
        return { rootKind: "ident", rootName: t.v, links, start: j };
      }
    } else {
      return unknown(j);
    }
  }
}

const receiverText = (chain: Chain): string =>
  chain.rootName + chain.links.map((l) => (l.t === "prop" ? `.${l.name}` : l.t === "call" ? "()" : "[]")).join("");

// ---------------------------------------------------------------------------------------------------
// Bindings. Which names a file binds, and where, so a receiver's root identifier can be resolved to
// the declaration it refers to. Blocks ({ ... }) are the scopes; -1 is the file's top level.
//   declared   const / let / var names per block. A site is the name token of a declarator that has
//              an initializer, or -1 (destructured, no initializer, loop variable): never traced.
//   params     parameter names (and catch variables) per function body block.
//   fileWide   names bound in a way the scope walk does not model: parameters of an arrow function
//              with an expression body (and of function types), assignment targets (`x = ..`,
//              `x += ..`, `x++`, JSX `x={..}`, class fields), destructuring assignments, class / enum /
//              namespace names. Such a name is never traced anywhere in the file.
//   imported   import bindings.
//   functions  `function name` declarations.
//   scopes     token ranges that bind names without a block of their own: the parameters of an
//              expression-bodied arrow (from its parameter list to the end of its body) and the
//              variables of a for / for-in / for-of head (from the `(` to the end of the loop body).
//              Only makeOriginExpander reads these; for tracing those names stay fileWide / -1 sites.
//   patternGroups  the `{` / `[` tokens of destructuring patterns.
// Every doubtful case is resolved towards "bound", which can only turn a traced receiver into a
// flagged one.
// ---------------------------------------------------------------------------------------------------
type NameScope = { names: Set<string>; start: number; end: number };
type Bindings = {
  declared: Map<number, Map<string, number[]>>;
  params: Map<number, Set<string>>;
  fileWide: Set<string>;
  imported: Set<string>;
  functions: Map<string, number[]>;
  scopes: NameScope[];
  patternGroups: Set<number>;
};

const ASSIGNMENT = ["=", "+=", "-=", "*=", "/=", "%=", "|=", "&=", "^=", "??=", "||=", "&&=", "**=", "++", "--"];
const CONTROL_WORDS = ["if", "for", "while", "switch", "with"];
const DECLARATION_WORDS = ["const", "let", "var"];

// The blocks around token j, innermost first, ending with -1 (the top level).
function enclosingBlocks({ toks, parent }: Lexed, j: number): number[] {
  const blocks: number[] = [];
  for (let p = parent[j]; p >= 0; p = parent[p]) if (toks[p].v === "{") blocks.push(p);
  blocks.push(-1);
  return blocks;
}

// From k, the index of the first token directly inside bracket `level` that is one of `stops`, or the
// index where that level ends. Nested brackets are skipped; with `angles`, so is anything in <...>.
function scanLevel({ toks, match, parent }: Lexed, k: number, level: number, stops: string[], angles: boolean): number {
  let angle = 0;
  let m = k;
  while (m < toks.length && parent[m] === level) {
    const t = toks[m];
    if (isP(t, "(", "[", "{")) {
      if (match[m] < 0) return m;
      m = match[m] + 1;
      continue;
    }
    if (angle === 0 && isP(t, ...stops)) return m;
    if (angles && isP(t, "<")) angle++;
    else if (angles && isP(t, ">") && angle > 0) angle--;
    m++;
  }
  return m;
}

// The names bound by a parameter list or destructuring pattern between toks[open] and toks[close].
// Type annotations and default values are skipped; `{ key: name }` binds name, not key.
function boundNames(lx: Lexed, open: number, close: number, objectPattern: boolean, groups: Set<number>): string[] {
  const { toks, match } = lx;
  const names: string[] = [];
  let k = open + 1;
  while (k < close) {
    const t = toks[k];
    if (isP(t, "{", "[")) {
      groups.add(k);
      if (match[k] < 0) break;
      names.push(...boundNames(lx, k, match[k], t.v === "{", groups));
      k = match[k] + 1;
    } else if (isP(t, "(")) {
      k = match[k] < 0 ? close : match[k] + 1;
    } else if (isP(t, ":") && !objectPattern) {
      k = scanLevel(lx, k + 1, open, [",", "="], true);
    } else if (isP(t, "=")) {
      k = scanLevel(lx, k + 1, open, [","], false);
    } else if (t.k === "id" && !isP(toks[k - 1], ".", "?.")) {
      if (objectPattern && isP(toks[k + 1], ":")) k += 2;
      else {
        if (t.v !== "this") names.push(t.v);
        k++;
      }
    } else {
      k++;
    }
  }
  return names;
}

// For a `(` token: the body block its parameters are scoped to, "file" when the list is a parameter
// list with no block body (expression-bodied arrow, function type), or null when it is not a
// parameter list (call arguments, a condition, a parenthesized expression).
function parameterScope({ toks, match }: Lexed, open: number): number | "file" | null {
  const close = match[open];
  const before = toks[open - 1];
  const after = toks[close + 1];
  const blockAt = (k: number): number | "file" => (isP(toks[k], "{") ? k : "file");
  if (isWord(before, "catch")) return blockAt(close + 1);
  if (isWord(before, ...CONTROL_WORDS)) return null;
  if (isP(after, "=>")) return blockAt(close + 2);
  if (isP(after, "{")) return close + 1;
  if (!isP(after, ":")) return null;
  // `(a): T => ..` and `f(a): T { .. }` are parameter lists; `c ? f(a) : b` is not.
  let angle = 0;
  for (let k = close + 2; k < toks.length; k++) {
    const t = toks[k];
    if (isP(t, "=>")) return blockAt(k + 1);
    if (isP(t, "<")) angle++;
    else if (isP(t, ">") && angle > 0) angle--;
    else if (isP(t, "(", "[") || (isP(t, "{") && angle > 0)) {
      if (match[k] < 0) return "file";
      k = match[k];
    } else if (isP(t, "{")) {
      // A `{` right after a return type is the body, unless it is itself a type literal.
      if (match[k] < 0) return "file";
      return isP(toks[match[k] + 1], "=>", "{") ? "file" : k;
    } else if (angle === 0 && isP(t, ";", ",", ")", "]", "}")) return null;
  }
  return null;
}

// For a `(` that opens an arrow function's parameter list, the index of its `=>` (after an optional
// return type), or -1.
function arrowAfterParams({ toks, match }: Lexed, open: number): number {
  const close = match[open];
  if (isP(toks[close + 1], "=>")) return close + 1;
  if (!isP(toks[close + 1], ":")) return -1;
  let angle = 0;
  for (let k = close + 2; k < toks.length; k++) {
    const t = toks[k];
    if (angle === 0 && isP(t, "=>")) return k;
    if (isP(t, "<")) angle++;
    else if (isP(t, ">") && angle > 0) angle--;
    else if (isP(t, "(", "[") || (isP(t, "{") && angle > 0)) {
      if (match[k] < 0) return -1;
      k = match[k];
    } else if (angle === 0 && isP(t, "{", ";", ",", ")", "]", "}", "=")) return -1;
  }
  return -1;
}

const endsOperand = (t: Tok | undefined): boolean =>
  endsValue(t) || isP(t, "}") || (t !== undefined && ["str", "tpl", "dtpl", "num", "re"].includes(t.k));

// The index of the last token of the expression that starts at toks[s]: it runs, at the bracket level
// of toks[s], up to a `;` or `,`, the bracket that closes that level, a word on a new line after a
// complete operand (the next statement, with no semicolon), or with `stopAtAssign` a bare `=`.
function expressionEnd(lx: Lexed, s: number, stopAtAssign: boolean): number {
  const { toks, match, parent } = lx;
  const level = parent[s];
  let m = s;
  while (m < toks.length && parent[m] === level) {
    const t = toks[m];
    if (isP(t, ";", ",") || (stopAtAssign && isP(t, "="))) break;
    if (m > s && t.k === "id" && lx.line(m) > lx.line(m - 1) && endsOperand(toks[m - 1]) && !isWord(t, "as", "satisfies")) {
      break;
    }
    if (isP(t, "(", "[", "{")) {
      if (match[m] < 0) break;
      m = match[m] + 1;
    } else {
      m++;
    }
  }
  return m - 1;
}

function collectBindings(lx: Lexed): Bindings {
  const { toks, match, parent } = lx;
  const bindings: Bindings = {
    declared: new Map(),
    params: new Map(),
    fileWide: new Set(),
    imported: new Set(),
    functions: new Map(),
    scopes: [],
    patternGroups: new Set(),
  };
  const patternGroups = bindings.patternGroups;
  const declaratorNames = new Set<number>();

  const declare = (block: number, name: string, site: number) => {
    const names = bindings.declared.get(block) ?? new Map<string, number[]>();
    bindings.declared.set(block, names);
    names.set(name, [...(names.get(name) ?? []), site]);
  };
  const bindParams = (names: string[], scope: number | "file") => {
    if (scope === "file") names.forEach((name) => bindings.fileWide.add(name));
    else {
      const set = bindings.params.get(scope) ?? new Set<string>();
      bindings.params.set(scope, set);
      names.forEach((name) => set.add(name));
    }
  };
  // `const a = .., { b } = .., c: T = ..`: every declarator after the keyword at toks[kw]. Returns the
  // names declared.
  const declarators = (kw: number): string[] => {
    const level = parent[kw];
    const block = enclosingBlocks(lx, kw)[0];
    const declaredNames: string[] = [];
    let k = kw + 1;
    for (;;) {
      const t = toks[k];
      let after: number;
      if (isP(t, "{", "[") && match[k] > k) {
        patternGroups.add(k);
        for (const name of boundNames(lx, k, match[k], t.v === "{", patternGroups)) {
          declare(block, name, -1);
          declaredNames.push(name);
        }
        after = match[k] + 1;
      } else if (t !== undefined && t.k === "id" && !NON_VALUE_WORDS.has(t.v)) {
        declaratorNames.add(k);
        after = k + 1;
        if (isP(toks[after], "!")) after++;
        if (isP(toks[after], ":")) after = scanLevel(lx, after + 1, level, ["=", ",", ";"], true);
        declare(block, t.v, isP(toks[after], "=") ? k : -1);
        declaredNames.push(t.v);
      } else {
        return declaredNames;
      }
      // Find the `,` that starts the next declarator, if any.
      let m = after;
      let next = -1;
      while (m < toks.length && parent[m] === level) {
        const cur = toks[m];
        if (isP(cur, ";")) break;
        if (isP(cur, ",")) {
          next = m + 1;
          break;
        }
        // No semicolon: a word on a new line after a complete operand starts the next statement.
        if (cur.k === "id" && lx.line(m) > lx.line(m - 1) && endsOperand(toks[m - 1])) break;
        if (isP(cur, "(", "[", "{")) {
          if (match[m] < 0) break;
          m = match[m] + 1;
        } else {
          m++;
        }
      }
      if (next < 0) return declaredNames;
      k = next;
    }
  };

  // A loop head `for ( [await] const x of ..)`: its variables are scoped to the loop.
  const loopScope = (kw: number, names: string[]) => {
    const open = parent[kw];
    if (open < 0 || !isP(toks[open], "(") || match[open] < open) return;
    if (!isWord(toks[open - 1], "for") && !(isWord(toks[open - 1], "await") && isWord(toks[open - 2], "for"))) return;
    const close = match[open];
    let end = toks.length - 1;
    if (isP(toks[close + 1], "{")) end = match[close + 1] >= 0 ? match[close + 1] : end;
    else if (close + 1 < toks.length) end = expressionEnd(lx, close + 1, false);
    bindings.scopes.push({ names: new Set(names), start: open, end });
  };
  // The parameters of an expression-bodied arrow, scoped from `start` to the end of its body.
  const arrowScope = (names: string[], start: number, arrow: number) => {
    if (arrow + 1 >= toks.length || isP(toks[arrow + 1], "{")) return;
    bindings.scopes.push({ names: new Set(names), start, end: expressionEnd(lx, arrow + 1, true) });
  };

  toks.forEach((t, i) => {
    const prev = toks[i - 1];
    const next = toks[i + 1];
    if (t.k === "id") {
      if (isP(prev, ".", "?.")) return;
      if (DECLARATION_WORDS.includes(t.v)) {
        if (!isWord(prev, "as")) loopScope(i, declarators(i));
      } else if (t.v === "function") {
        if (next?.k === "id") bindings.functions.set(next.v, [...(bindings.functions.get(next.v) ?? []), i]);
      } else if (t.v === "class" || t.v === "enum" || t.v === "namespace") {
        if (next?.k === "id") bindings.fileWide.add(next.v);
      } else if (t.v === "import") {
        if (isP(next, ".", "(")) return; // import.meta, import("...")
        for (let k = i + 1; k < toks.length && toks[k].k !== "str" && !isP(toks[k], ";"); k++) {
          if (toks[k].k === "id" && !["type", "as", "from"].includes(toks[k].v)) bindings.imported.add(toks[k].v);
        }
      } else if (isP(next, "=>")) {
        bindParams([t.v], isP(toks[i + 2], "{") ? i + 2 : "file");
        arrowScope([t.v], i, i + 1);
      } else if (isP(next, ...ASSIGNMENT) && !declaratorNames.has(i) && !NON_VALUE_WORDS.has(t.v)) {
        bindings.fileWide.add(t.v);
      }
    } else if (isP(t, "(") && match[i] > i) {
      const scope = parameterScope(lx, i);
      if (scope !== null) {
        const names = boundNames(lx, i, match[i], false, patternGroups);
        bindParams(names, scope);
        if (scope === "file") {
          const arrow = arrowAfterParams(lx, i);
          if (arrow >= 0) arrowScope(names, i, arrow);
        }
      }
    } else if (isP(t, "{", "[") && match[i] > i && !patternGroups.has(i) && isP(toks[match[i] + 1], "=") && !endsValue(prev)) {
      // A destructuring assignment: `({ a } = x)`, `[a, b] = x`.
      bindParams(boundNames(lx, i, match[i], t.v === "{", patternGroups), "file");
      patternGroups.add(i);
    }
  });
  return bindings;
}

// The index of the last token of the chain that starts at toks[s], or -1 if no chain starts there.
function chainEndFrom(lx: Lexed, s: number): number {
  const { toks, match } = lx;
  let e: number;
  if (isP(toks[s], "(")) e = match[s];
  else if (toks[s]?.k === "id" && !NON_VALUE_WORDS.has(toks[s].v)) e = s;
  else return -1;
  while (e >= 0) {
    const n1 = toks[e + 1];
    const n2 = toks[e + 2];
    if (isP(n1, "!") && lx.line(e + 1) === lx.line(e)) e += 1;
    else if (isP(n1, ".", "?.") && n2?.k === "id") e += 2;
    else if (isP(n1, "?.") && isP(n2, "(", "[")) e = match[e + 2];
    else if (isP(n1, "(", "[")) e = match[e + 1];
    else break;
  }
  return e;
}

// True when the expression ending at toks[e] is the whole initializer: nothing follows it but a
// terminator, a line break before the next statement, or a cast.
function endsInitializer(lx: Lexed, e: number): boolean {
  const { toks } = lx;
  const after = toks[e + 1];
  if (after === undefined || isP(after, ";", ",", ")", "}", "]")) return true;
  if (isWord(after, "as", "satisfies")) {
    // A cast keeps the value; `as T ?? other` does not.
    for (let m = e + 2; m < toks.length && lx.line(m) === lx.line(e + 1) && !isP(toks[m], ";"); m++) {
      if (isP(toks[m], "??", "||", "&&", "?")) return false;
    }
    return true;
  }
  return after.k === "id" && lx.line(e + 1) > lx.line(e);
}

const hasProp = (chain: Chain, names: ReadonlySet<string>): boolean =>
  chain.links.some((l) => l.t === "prop" && names.has(l.name));
const STORAGE_LINK: ReadonlySet<string> = new Set(["storage"]);

// The origins of a receiver chain. A root identifier is resolved, from where it is used outwards, to
// its nearest binding: a parameter (of a function, a method, a block-bodied or expression-bodied
// arrow), a catch variable, a for / for-in / for-of variable or a `const` / `let` / `var` in a nearer
// block stops the walk there, whether or not that binding has an initializer. When the nearest binding
// is a `const` / `let` / `var`, its origins are collected from
//   - every declarator initializer of that name in that block, and
//   - every assignment `name = rhs` (also `??=` / `||=` / `&&=`) whose own nearest binding is that
//     same declaration.
// Each right-hand side is walked into branches: `a ? b : c` gives b and c, `a ?? b` / `a || b` give a
// and b, `a && b` gives only b, `(x)`, `await x` and `x as T` give x, recursively; `null` / `undefined` (and a declarator with
// no initializer) give nothing; a branch of the form `<chain>` rooted at a local alias is expanded the
// same way; anything else is kept as it is (a call result such as `getBucket(c)`) or as "<expr>" when
// it is not a chain at all (an arrow, `a + b`, an object literal). So
//   const storage = c.storage; let bucket = null; bucket = flag ? storage.from("a") : other;
// gives `bucket` the branches `c.storage.from()` and `other`.
// The expansion is used only when some branch has a `.storage`, `.from`, `.schema` or `.rpc` link (a
// bare lowercase-rooted `x.from(...)` counts, so a `storage` parameter's saved handle is expanded and flagged);
// otherwise the chain is returned unchanged (`expanded` false). Assignments before the use (by token
// position, not control flow) give `branches`, which decide the shape; assignments after it give
// `later`, which add no shape but must also be allowed origins for the call to be traced.
// Not followed (the chain is left as it is, so a storage-only method on it has no shape): a class field
// (`this.bucket`), an object property (`deps.bucket`), a destructured handle declaration (`const { bucket } = x`; a
// destructuring reassignment is flagged instead), a handle returned by a helper
// (`const bucket = getBucket(c)`), and a bare parameter on its own.
type Origin = { branches: Chain[]; later: Chain[]; expanded: boolean };

function makeOriginExpander(lx: Lexed, bindings: Bindings): (chain: Chain) => Origin {
  const { toks, match, parent } = lx;
  const expanding = new Set<number>();
  const unknownAt = (start: number): Chain => ({ rootKind: "unknown", rootName: "<expr>", links: [], start });

  const declaredSites = new Set<number>();
  for (const names of bindings.declared.values()) {
    for (const sites of names.values()) for (const site of sites) if (site >= 0) declaredSites.add(site);
  }
  // `name = rhs` (and `??=` / `||=` / `&&=`), by name: the index of the name token. Not a declarator,
  // a property, a destructuring pattern or a parameter default.
  const assignments = new Map<string, number[]>();
  toks.forEach((t, i) => {
    if (t.k !== "id" || NON_VALUE_WORDS.has(t.v) || isP(toks[i - 1], ".", "?.") || declaredSites.has(i)) return;
    if (!isP(toks[i + 1], "=", "??=", "||=", "&&=")) return;
    const p = parent[i];
    if (p >= 0 && (bindings.patternGroups.has(p) || isP(toks[p], "["))) return;
    if (p >= 0 && isP(toks[p], "(") && match[p] > p && parameterScope(lx, p) !== null) return;
    assignments.set(t.v, [...(assignments.get(t.v) ?? []), i]);
  });
  // Names (re)bound by a destructuring ASSIGNMENT, `({ q } = other)` or `[bucket] = [other]`: the value
  // is not followed, so each is an unknown origin and fails every-branch tracing closed. Declarations
  // (`const { a } = x`), index expressions (`x[i] = v`) and parameter lists are not assignments.
  const destructured = new Map<string, number[]>();
  toks.forEach((t, i) => {
    if (t.k !== "id" || NON_VALUE_WORDS.has(t.v) || isP(toks[i - 1], ".", "?.") || declaredSites.has(i)) return;
    let outer = -1;
    for (let p = parent[i]; p >= 0 && isP(toks[p], "{", "[") && match[p] > p; p = parent[p]) {
      if (isP(toks[p], "[") && endsValue(toks[p - 1])) break;
      if (isP(toks[match[p] + 1], "=")) outer = p;
    }
    if (outer < 0 || isWord(toks[outer - 1], "const", "let", "var")) return;
    destructured.set(t.v, [...(destructured.get(t.v) ?? []), i]);
  });

  type Binding = { kind: "declared"; block: number; sites: number[] } | { kind: "other" };
  const other: Binding = { kind: "other" };
  const bindingAt = (name: string, at: number): Binding => {
    for (const block of enclosingBlocks(lx, at)) {
      // An arrow or loop scope inside this block that contains `at` is nearer than the block itself.
      if (bindings.scopes.some((sc) => sc.start > block && sc.start <= at && at <= sc.end && sc.names.has(name))) {
        return other;
      }
      if (bindings.params.get(block)?.has(name)) return other;
      const sites = bindings.declared.get(block)?.get(name);
      if (sites) return { kind: "declared", block, sites };
    }
    return other;
  };

  // The branches of the expression toks[start..end]; null for `null` / `undefined`.
  const leaves = (start: number, end: number): (Chain | null)[] => {
    let s = start;
    while (s <= end && isWord(toks[s], "await")) s++;
    if (s > end) return [unknownAt(start)];
    const top: number[] = [];
    for (let m = s; m <= end; ) {
      top.push(m);
      m = isP(toks[m], "(", "[", "{") && match[m] > m ? match[m] + 1 : m + 1;
    }
    if (top.some((m) => isP(toks[m], "=>"))) return [unknownAt(s)];
    const q = top.find((m) => isP(toks[m], "?"));
    if (q !== undefined) {
      let depth = 0;
      for (const m of top) {
        if (m <= q) continue;
        if (isP(toks[m], "?")) depth++;
        else if (isP(toks[m], ":")) {
          if (depth === 0) return [...leaves(q + 1, m - 1), ...leaves(m + 1, end)];
          depth--;
        }
      }
      return [unknownAt(s)];
    }
    // `a ?? b`, `a || b` give both; in `a && b` only b can be the value used (a is the falsy case).
    const ors = top.filter((m) => isP(toks[m], "??", "||", "&&"));
    if (ors.length > 0) {
      const out: (Chain | null)[] = [];
      let from = s;
      for (const m of [...ors, end + 1]) {
        if (!(m <= end && isP(toks[m], "&&"))) out.push(...leaves(from, m - 1));
        from = m + 1;
      }
      return out;
    }
    const cast = top.find((m) => isWord(toks[m], "as", "satisfies"));
    const e = cast !== undefined ? cast - 1 : end;
    if (e < s) return [unknownAt(s)];
    if (isP(toks[s], "(") && match[s] === e) return leaves(s + 1, e - 1);
    if (s === e && isWord(toks[s], "null", "undefined")) return [null];
    if (chainEndFrom(lx, s) !== e) return [unknownAt(s)];
    const chain = chainEndingAt(lx, e);
    return [chain.start === s ? chain : unknownAt(s)];
  };

  const rhsLeaves = (s: number): (Chain | null)[] =>
    s < 0 || s >= toks.length ? [unknownAt(Math.max(s, 0))] : leaves(s, expressionEnd(lx, s, false));

  const initializerStart = (site: number): number => {
    let eq = site + 1;
    if (isP(toks[eq], "!")) eq++;
    if (isP(toks[eq], ":")) eq = scanLevel(lx, eq + 1, parent[site], ["=", ",", ";"], true);
    return isP(toks[eq], "=") ? eq + 1 : -1;
  };

  const expand = (chain: Chain): Origin => {
    const same: Origin = { branches: [chain], later: [], expanded: false };
    if (chain.rootKind !== "ident") return same;
    const binding = bindingAt(chain.rootName, chain.start);
    if (binding.kind !== "declared") return same;
    const sources: { key: number; s: number; before: boolean }[] = [];
    for (const site of binding.sites) if (site >= 0) sources.push({ key: site, s: initializerStart(site), before: true });
    for (const a of assignments.get(chain.rootName) ?? []) {
      const at = bindingAt(chain.rootName, a);
      if (at.kind === "declared" && at.block === binding.block) sources.push({ key: a, s: a + 2, before: a < chain.start });
    }
    const branches: Chain[] = [];
    const later: Chain[] = [];
    for (const a of destructured.get(chain.rootName) ?? []) {
      const at = bindingAt(chain.rootName, a);
      if (at.kind === "declared" && at.block === binding.block) later.push(unknownAt(a));
    }
    for (const { key, s, before } of sources) {
      if (expanding.has(key)) continue;
      expanding.add(key);
      for (const leaf of rhsLeaves(s)) {
        if (leaf === null) continue;
        const inner = expand(leaf);
        (before ? branches : later).push(...inner.branches);
        later.push(...inner.later);
      }
      expanding.delete(key);
    }
    if (!branches.some((o) => hasProp(o, STORAGE_LINK) || hasProp(o, TABLE_LINKS) || endsInBareFrom(o))) return same;
    const extend = (o: Chain): Chain => ({ ...o, links: [...o.links, ...chain.links] });
    return { branches: branches.map(extend), later: later.map(extend), expanded: true };
  };
  return expand;
}

// True when the call-site receiver ends in `x.from(..)` and x is not a capitalized name (Buffer.from,
// Array.from, Uint8Array.from are not Supabase storage).
function endsInBareFrom(chain: Chain): boolean {
  const n = chain.links.length;
  if (n < 2) return false;
  const from = chain.links[n - 2];
  if (chain.links[n - 1].t !== "call" || from.t !== "prop" || from.name !== "from") return false;
  const before = n >= 3 ? chain.links[n - 3] : undefined;
  const name = before ? (before.t === "prop" ? before.name : "") : chain.rootKind === "ident" ? chain.rootName : "";
  return !/^[A-Z]/.test(name);
}

// Rule 1 of the write rule: is this chain rooted at a client created in this file?
// A root identifier is resolved, from the block it is used in outwards, to the nearest binding:
//   - a parameter or a fileWide name: not traced;
//   - const / let / var: a "value" when every declarator of that name in that block is initialized by
//     nothing but `[await] <traced chain> [as T]`; a "factory" when every one is
//     `[async] () => <traced chain>` (or `() => { return <traced chain>; }`); otherwise not traced;
//   - a `function name() { return <traced chain>; }` declared once, with no parameters: a "factory";
//   - an import: a "factory" when it is one of `factories`, otherwise not traced;
//   - anything else (a global, an undeclared name): not traced.
// A chain is traced when its root is a "value", or a "factory" that is called first.
function makeTracer(lx: Lexed, bindings: Bindings, factories: Set<string>): (chain: Chain) => boolean {
  const { toks, match, parent } = lx;
  type Kind = "value" | "factory" | null;
  const declarationKinds = new Map<number, Kind | "pending">();
  const functionKinds = new Map<number, boolean | "pending">();

  const traced = (chain: Chain): boolean => {
    if (chain.rootKind !== "ident") return false;
    const kind = resolve(chain.rootName, chain.start);
    return kind === "value" || (kind === "factory" && chain.links[0]?.t === "call");
  };

  // `<traced chain>` starting at toks[s] (after any `await`), returning its last token or -1.
  const tracedChainFrom = (start: number): number => {
    let s = start;
    while (isWord(toks[s], "await")) s++;
    const e = chainEndFrom(lx, s);
    if (e < 0) return -1;
    const chain = chainEndingAt(lx, e);
    return chain.start === s && traced(chain) ? e : -1;
  };

  const endsStatement = (e: number): boolean => endsInitializer(lx, e);

  // `{ return [await] <traced chain>; }` with nothing else in the block at toks[open].
  const returnsTracedChain = (open: number): boolean => {
    if (!isP(toks[open], "{") || match[open] < 0 || !isWord(toks[open + 1], "return")) return false;
    const e = tracedChainFrom(open + 2);
    if (e < 0) return false;
    return (isP(toks[e + 1], ";") ? e + 2 : e + 1) === match[open];
  };

  const declarationKind = (site: number): Kind => {
    const known = declarationKinds.get(site);
    if (known !== undefined) return known === "pending" ? null : known;
    declarationKinds.set(site, "pending");
    let eq = site + 1;
    if (isP(toks[eq], "!")) eq++;
    if (isP(toks[eq], ":")) eq = scanLevel(lx, eq + 1, parent[site], ["=", ",", ";"], true);
    let kind: Kind = null;
    if (isP(toks[eq], "=")) {
      const e = tracedChainFrom(eq + 1);
      if (e >= 0 && endsStatement(e)) kind = "value";
      else {
        let open = eq + 1;
        if (isWord(toks[open], "async")) open++;
        if (isP(toks[open], "(") && match[open] === open + 1) {
          let arrow = open + 2;
          if (isP(toks[arrow], ":")) arrow = scanLevel(lx, arrow + 1, parent[site], ["=>", ";", ","], true);
          if (isP(toks[arrow], "=>")) {
            if (isP(toks[arrow + 1], "{")) {
              if (returnsTracedChain(arrow + 1)) kind = "factory";
            } else {
              const end = tracedChainFrom(arrow + 1);
              if (end >= 0 && endsStatement(end)) kind = "factory";
            }
          }
        }
      }
    }
    declarationKinds.set(site, kind);
    return kind;
  };

  // `function name() [: T] { return <traced chain>; }` at toks[fn] (the `function` word).
  const functionIsFactory = (fn: number): boolean => {
    const known = functionKinds.get(fn);
    if (known !== undefined) return known === true;
    functionKinds.set(fn, "pending");
    let result = false;
    if (isP(toks[fn + 2], "(") && match[fn + 2] === fn + 3) {
      let body = fn + 4;
      for (let steps = 0; steps < 40 && toks[body] !== undefined && !isP(toks[body], "{", ";"); steps++) body++;
      result = returnsTracedChain(body);
    }
    functionKinds.set(fn, result);
    return result;
  };

  const resolve = (name: string, at: number): Kind => {
    if (bindings.fileWide.has(name)) return null;
    for (const block of enclosingBlocks(lx, at)) {
      if (bindings.params.get(block)?.has(name)) return null;
      const sites = bindings.declared.get(block)?.get(name);
      if (sites) {
        const kinds = sites.map((site) => (site < 0 ? null : declarationKind(site)));
        if (kinds.every((kind) => kind === "value")) return "value";
        return kinds.every((kind) => kind === "factory") ? "factory" : null;
      }
    }
    const fns = bindings.functions.get(name);
    if (fns) return fns.length === 1 && functionIsFactory(fns[0]) ? "factory" : null;
    return bindings.imported.has(name) && factories.has(name) ? "factory" : null;
  };

  return traced;
}

type WriteCall = {
  method: string;
  line: number;
  text: string;
  receiver: string; // normalized receiver expression, e.g. `db.from()` or `chartRef.current`
  rootKind: Chain["rootKind"];
  root: string;
  shape: "table" | "storage" | null;
  // The receiver's origin branches (makeOriginExpander), joined by " | ", when it was walked back
  // through local declarations / assignments, e.g. `bucket` from `const bucket = c.storage.from("media")`
  // has origin `c.storage.from()`. Undefined otherwise.
  origin?: string;
  traced: boolean;
  // Rooted at a lib/admin-client client created in this file, judged as if the file imported no
  // browser client. Only the "admin-client-beside-browser-client" exception reads this.
  adminClient: boolean;
};

// True when a call's arguments start at toks[k]: `(`, `!(`, `?.(`, `<T>(`, `.call(`, `.apply(`, `.bind(`.
function callStartsAt(lx: Lexed, k: number): boolean {
  const { toks } = lx;
  let i = k;
  while (isP(toks[i], "!")) i++;
  if (isP(toks[i], "<")) {
    const past = genericCloseAfter(lx, i);
    if (past < 0) return false;
    i = past;
  }
  if (isP(toks[i], "?.")) i++;
  if (isP(toks[i], "(")) return true;
  return isP(toks[i], ".", "?.") && isWord(toks[i + 1], "call", "apply", "bind") && isP(toks[i + 2], "(");
}

// Every write-method call in the source, plus every storage-shaped storage-method call, each with its
// receiver, shape and whether its root is a client created in this file. See "Write rule".
function analyzeWrites(file: string, source: string): WriteCall[] {
  const lx = lex(source);
  const { toks, match } = lx;
  const bindings = collectBindings(lx);
  const isTraced = makeTracer(lx, bindings, importedClientFactories(file, source));
  const isAdminClient = makeTracer(lx, bindings, importedClientFactories(file, source, "admin-client-only"));
  const expandOrigin = makeOriginExpander(lx, bindings);
  const calls: WriteCall[] = [];
  toks.forEach((t, i) => {
    let method: string;
    let receiverEnd: number;
    let after: number;
    if (isP(t, ".", "?.") && toks[i + 1]?.k === "id") {
      method = toks[i + 1].v;
      receiverEnd = i - 1;
      after = i + 2;
    } else if (isP(t, "[") && match[i] === i + 2 && (toks[i + 1].k === "str" || toks[i + 1].k === "tpl")) {
      method = toks[i + 1].v;
      receiverEnd = isP(toks[i - 1], "?.") ? i - 2 : i - 1;
      after = i + 3;
      if (!endsValue(toks[receiverEnd])) return;
    } else {
      return;
    }
    if (!DETECTED_METHODS.has(method) || !callStartsAt(lx, after)) return;
    const chain = chainEndingAt(lx, receiverEnd);
    // Shape is read from the call-site chain and the receiver's origins (a saved bucket handle or query
    // builder walked back to every initializer / assignment branch). When the receiver was expanded,
    // it is traced only if every origin branch (later assignments included) is traced; exceptions
    // still match the call-site receiver.
    const origin = expandOrigin(chain);
    const shapeChains = origin.expanded ? [chain, ...origin.branches] : [chain];
    const isWrite = WRITE_METHOD_SET.has(method);
    let shape: WriteCall["shape"] = null;
    if (shapeChains.some((c) => hasProp(c, STORAGE_LINK)) || (!isWrite && (endsInBareFrom(chain) || (origin.expanded && origin.branches.some(endsInBareFrom))))) {
      shape = "storage";
    } else if (isWrite && (method === "rpc" || shapeChains.some((c) => hasProp(c, TABLE_LINKS)))) shape = "table";
    if (!isWrite && shape === null) return;
    const all = [...origin.branches, ...origin.later];
    const line = lx.line(i);
    calls.push({
      method,
      line,
      text: lx.lines[line - 1].trim(),
      receiver: receiverText(chain),
      rootKind: chain.rootKind,
      root: chain.rootName,
      shape,
      origin: origin.expanded ? origin.branches.map(receiverText).join(" | ") : undefined,
      traced: origin.expanded ? all.every(isTraced) : isTraced(chain),
      adminClient: origin.expanded ? all.every(isAdminClient) : isAdminClient(chain),
    });
  });
  return calls;
}

// Write-method calls only (any receiver), for the checks that allow none at all.
const writeCalls = (source: string) =>
  analyzeWrites("fixture.ts", source)
    .filter((call) => WRITE_METHOD_SET.has(call.method))
    .map(({ method, line, text }) => ({ method, line, text }));

function excuses(entry: ScopedException, call: WriteCall): boolean {
  if (entry.method !== call.method) return false;
  if (entry.kind === "non-supabase") return call.shape === null && entry.receiver === call.receiver;
  if (entry.kind === "admin-client-beside-browser-client") {
    return call.shape === "storage" && call.adminClient && entry.receiver === call.receiver;
  }
  return call.shape === entry.shape && call.method !== "rpc" && call.rootKind === "ident" && entry.receiver === call.root;
}

// Calls that break the write rule: not traced and not excused by a scoped exception for this file.
function flaggedWrites(file: string, source: string, exceptions: ExceptionTable = WRITE_EXCEPTIONS): WriteCall[] {
  const entries = exceptions[file] ?? [];
  return analyzeWrites(file, source).filter((call) => !call.traced && !entries.some((entry) => excuses(entry, call)));
}

const describeCall = (path: string, call: WriteCall) =>
  `${path}:${call.line} receiver=${call.receiver}${call.origin ? ` (origin ${call.origin})` : ""} .${call.method}( [${call.shape ?? "no supabase shape"}] -> ${call.text}`;

const flaggedIn = (path: string): string[] => flaggedWrites(path, read(path)).map((call) => describeCall(path, call));

const allFiles = ADMIN_DIRS.flatMap(walk);
const checkedFiles = allFiles.filter((path) => !(path in ALLOWLIST));
const closure = importClosure([...allFiles, ...EXTRA_ROOTS]);
// Local modules admin code loads (any directory, roots included) that import a browser Supabase client
// themselves. lib/admin-client.ts is excluded and checked on its own below. Used for discovery sanity
// checks; the write check covers every reached module.
const browserClientModules = closure.reached.filter(
  (path) => path !== SANCTIONED_WRITER && bannedImports(path, read(path)).length > 0,
);
const browserClientLibHelpers = browserClientModules.filter((path) => path.startsWith("lib/"));
// Every reached module except SANCTIONED_WRITER. No file is skipped as a whole any more: a file that
// creates its own admin or server client is still analyzed call by call.
const writeCheckedModules = closure.reached.filter((path) => path !== SANCTIONED_WRITER);
const writeCheckedFiles = new Set([...writeCheckedModules, ...Object.keys(ALLOWLIST), ...EXTRA_ROOTS]);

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
});

describe("write-call detector", () => {
  it.each([
    ['db.from("players").update({ hometown })', "update"],
    ['db\n  .from("players")\n  .delete()\n  .eq("id", id)', "delete"],
    ['client.schema("onzio").from("t").insert([row])', "insert"],
    ['db.from("t") . upsert ({ id })', "upsert"],
    ['supabase.rpc("save_about_editor", { payload })', "rpc"],
    ['supabase\n  .rpc("x")', "rpc"],
    ['export const _x = (c: any) => c.from("t").update({});', "update"],
    // Not a Supabase write, matched on purpose: such a hit needs a scoped WRITE_EXCEPTIONS entry.
    ["seen.delete(key)", "delete"],
  ])("finds %s", (source, method) => {
    expect(writeCalls(source).map((call) => call.method)).toEqual([method]);
  });

  it.each([
    ['db.from("players").select("*").eq("id", id)'],
    ["const update = (patch: Patch) => patch;"],
    ["function insert(row: Row) {}"],
    ["const api = { update(patch: Patch) { return patch; }, delete: (id: string) => id };"],
    ["supabase.auth.updateUser({ email })"],
    ["node.insertBefore(child, ref)"],
    ['rpcCall("x")'],
    ["row.deleted_at(now)"],
    ['// db.from("t").update({})'],
    ['/* db.from("t").update({}) */'],
    ['const label = "db.from(t).update({})";'],
    ["const label = `call .update( to save`;"],
    ["const re = /\\.update\\(/;"],
    ["el.remove(); list.copy(); file.move(1);"],
  ])("ignores %s", (source) => {
    expect(analyzeWrites("fixture.ts", source)).toEqual([]);
  });

  it("reports the line, receiver and shape of each call", () => {
    expect(analyzeWrites("fixture.ts", 'const a = 1;\nconst b = 2;\ndb.from("t").insert({})')).toEqual([
      {
        method: "insert",
        line: 3,
        text: 'db.from("t").insert({})',
        receiver: "db.from()",
        rootKind: "ident",
        root: "db",
        shape: "table",
        traced: false,
        adminClient: false,
      },
    ]);
    expect(analyzeWrites("fixture.ts", "(db as any)\n  .schema('onzio')\n  .from('t')\n  .delete()")).toMatchObject([
      { method: "delete", line: 4, receiver: "db.schema().from()", root: "db", shape: "table" },
    ]);
    expect(analyzeWrites("fixture.ts", "this.client.from('t').update({})")).toMatchObject([
      { receiver: "this.client.from()", rootKind: "this", shape: "table", traced: false },
    ]);
    expect(analyzeWrites("fixture.ts", "timers.current.delete(id)")).toMatchObject([
      { receiver: "timers.current", root: "timers", shape: null },
    ]);
    expect(analyzeWrites("fixture.ts", 'c.storage.from("b").upload(p, f)')).toMatchObject([
      { method: "upload", receiver: "c.storage.from()", shape: "storage" },
    ]);
  });

  it("reads code inside a template substitution", () => {
    expect(analyzeWrites("fixture.ts", 'const s = `${await db.from("t").delete()}`;')).toMatchObject([
      { method: "delete", receiver: "db.from()", shape: "table" },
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

  it("write-checks every reached module except the sanctioned writer", () => {
    expect(writeCheckedModules).toContain("components/Nav.tsx");
    expect(writeCheckedModules).not.toContain(SANCTIONED_WRITER);
    expect(writeCheckedModules.length).toBe(closure.reached.length - 1);
  });
});

// Fixture sources run through the real detector (flaggedWrites). None of these are repo files.
const flaggedText = (source: string, file = "lib/example.ts", exceptions: ExceptionTable = {}) =>
  flaggedWrites(file, source, exceptions).map((call) => `${call.receiver}.${call.method}`);

const ADMIN_IMPORT = 'import { createClient } from "@/lib/admin-client";\n';
const SERVER_IMPORT = 'import { createClient } from "@/lib/supabase-server";\n';

describe("client created in this file (write rule 1)", () => {
  it.each([
    [`${ADMIN_IMPORT}const db = createClient();\ndb.from("t").update({});`],
    ['import { createClient } from "../lib/admin-client";\nconst db = createClient();\ndb.from("t").update({});'],
    [`${SERVER_IMPORT}const db = await createClient();\ndb.from("t").update({});`],
    ['import { createPublicClient } from "@/lib/supabase-server";\nconst db = createPublicClient();\ndb.from("t").delete();'],
    ['import { createServiceRoleClient } from "@/lib/supabase-service-role";\nconst db = createServiceRoleClient();\ndb.from("t").insert({});'],
    ['import { createServerClient } from "@supabase/ssr";\nconst db = createServerClient(url, key, { cookies });\ndb.from("t").upsert({});'],
    // A value binding alongside type-only ones is still a value import.
    ['import { type Row, createClient } from "@/lib/admin-client";\nconst db = createClient();\ndb.from("t").update({});'],
    // An aliased factory.
    ['import { createClient as admin } from "@/lib/admin-client";\nawait admin().from("t").update({});'],
    // The factory call itself as the root.
    [`${ADMIN_IMPORT}await createClient().from("t").update({});`],
    [`${SERVER_IMPORT}await (await createClient()).from("t").update({});`],
    [`${SERVER_IMPORT}(await createClient()).rpc("x");`],
    // Aliases of a traced client: schema client, query builder, cast, typed declaration.
    [`${ADMIN_IMPORT}const supabase = createClient();\nconst db = supabase.schema("onzio");\nawait db.from("t").insert({});`],
    [`${ADMIN_IMPORT}const supabase = createClient();\nconst q = supabase.from("t");\nawait q.update({}).eq("id", 1);`],
    [`${ADMIN_IMPORT}const db = createClient() as any;\ndb.from("t").update({});`],
    [`${ADMIN_IMPORT}const db: Client = createClient();\n(db as any).from("t").update({});`],
    [`${ADMIN_IMPORT}const supabase = createClient()\nconst { data, error } = await supabase.from("t").update({}).select()`],
    // The same name declared twice, each time from a factory.
    [`${ADMIN_IMPORT}function a() { const db = createClient(); return db.from("t").update({}); }\nfunction b() { const db = createClient(); return db.from("t").delete(); }`],
    // Storage on an in-file admin client goes through lib/admin-client's storage route.
    [`${ADMIN_IMPORT}const db = createClient();\nawait db.storage.from("media").upload(path, file);`],
  ])("allows %s", (source) => {
    expect(flaggedText(source)).toEqual([]);
  });

  it.each([
    // No client import: writes on an injected client (the lib/zz-save.ts shape).
    ['export async function save(db: Db) { await db.from("players").update({ hometown }); }'],
    ['import { fetchActiveSeason } from "@/lib/queries";\ndb.from("t").delete();'],
    // A banned browser client voids every factory in the file.
    [`${ADMIN_IMPORT}import { createClient as b } from "@/lib/supabase-browser";\nconst db = createClient();\ndb.from("t").update({});`],
    [`${SERVER_IMPORT}import { supabase } from "@/lib/supabase";\nconst db = await createClient();\ndb.from("t").update({});`],
    ['import { createServerClient, createBrowserClient } from "@supabase/ssr";\nconst db = createServerClient(u, k, o);\ndb.from("t").update({});'],
    [`${ADMIN_IMPORT}import { supabase } from "@/lib/supabase";\nsupabase.from("t").update({});`],
    // Type-only imports prove a parameter type, not the runtime client.
    ['import type { createClient } from "@/lib/admin-client";\nclient.from("t").update({});'],
    ['import { type createClient } from "@/lib/admin-client";\nconst client = createClient();\nclient.from("t").update({});'],
    ['type C = ReturnType<typeof import("@/lib/admin-client").createClient>;\nclient.from("t").update({});'],
    ['export type { AdminClient } from "@/lib/admin-client";\nclient.from("t").update({});'],
    ['import type { createClient } from "@/lib/supabase-server";\nclient.from("t").update({});'],
    ['import { type createServerClient } from "@supabase/ssr";\nclient.from("t").update({});'],
    // lib/admin-client-like names are not lib/admin-client.
    ['import { createClient } from "@/lib/admin-client-helpers";\nconst db = createClient();\ndb.from("t").update({});'],
    // The factory is imported but this receiver was not created from it.
    [`${ADMIN_IMPORT}const db = getClient();\ndb.from("t").update({});`],
    [`${ADMIN_IMPORT}const db = deps.client ?? createClient();\ndb.from("t").update({});`],
    [`${ADMIN_IMPORT}const db = createClient() ?? other;\ndb.from("t").update({});`],
    [`${ADMIN_IMPORT}const db = flag ? createClient() : other;\ndb.from("t").update({});`],
    [`${ADMIN_IMPORT}const db = createClient;\ndb.from("t").update({});`],
    [`${ADMIN_IMPORT}const db = wrap(createClient());\ndb.from("t").update({});`],
    // A traced name that is also bound another way anywhere in the file is not traced.
    [`${ADMIN_IMPORT}let db = createClient();\ndb = other;\ndb.from("t").update({});`],
    [`${ADMIN_IMPORT}const db = createClient();\nfunction f(db: any) { return db.from("t").update({}); }`],
    [`${ADMIN_IMPORT}const db = createClient();\nconst g = (db) => db.from("t").update({});`],
    [`${ADMIN_IMPORT}const db = createClient();\nconst h = db => db.from("t").update({});`],
    [`${ADMIN_IMPORT}const db = createClient();\nfunction f({ db }: Props) { return db.from("t").update({}); }`],
    [`${ADMIN_IMPORT}const db = createClient();\nfunction f() { const { db } = ctx; return db.from("t").update({}); }`],
    [`${ADMIN_IMPORT}const db = createClient();\nfunction f() { const db = ctx.client; return db.from("t").update({}); }`],
    [`${ADMIN_IMPORT}const db = createClient();\ntry { run(); } catch (db) { db.from("t").update({}); }`],
    // A shadowed factory name.
    [`${ADMIN_IMPORT}function f(createClient: any) { return createClient().from("t").update({}); }`],
    // Class fields and \`this\` are not traced.
    [`${ADMIN_IMPORT}class S { client = createClient(); save() { return this.client.from("t").update({}); } }`],
    // A namespace import is not followed.
    ['import * as admin from "@/lib/admin-client";\nadmin.createClient().from("t").update({});'],
  ])("flags %s", (source) => {
    expect(flaggedText(source)).not.toEqual([]);
  });
});

describe("probe: Low 1, a passed-in client in a file that creates its own client", () => {
  it("server client: flags the write on the parameter, allows the write on the in-file client", () => {
    const source = [
      'import { createClient } from "@/lib/supabase-server";',
      "export async function run() {",
      "  const db = await createClient();",
      '  await db.from("players").update({});',
      "}",
      'function save(client: any) { return client.from("players").update({}); }',
    ].join("\n");
    const flagged = flaggedWrites("lib/example.ts", source);
    expect(flagged.map((call) => `${call.line}:${call.receiver}.${call.method}`)).toEqual(["6:client.from().update"]);
    expect(analyzeWrites("lib/example.ts", source).map((call) => [call.line, call.traced])).toEqual([
      [4, true],
      [6, false],
    ]);
  });

  it("admin client: flags the write on the parameter, allows the write on the in-file client", () => {
    const source = [
      '"use client";',
      'import { createClient } from "@/lib/admin-client";',
      "export function Editor() {",
      "  const supabase = createClient();",
      '  const onSave = async () => { await supabase.from("players").update({ hometown }).eq("id", id); };',
      "  return <button onClick={onSave}>Save</button>;",
      "}",
      'export async function saveWith(db: any) { await db.from("players").update({ hometown }); }',
    ].join("\n");
    expect(flaggedText(source, "components/admin/Example.tsx")).toEqual(["db.from().update"]);
  });

  it("flags a parameter that shares its name with an in-file client, in its own function only", () => {
    const source = [
      'import { createClient } from "@/lib/admin-client";',
      'export async function a() { const supabase = createClient(); await supabase.from("t").insert({}); }',
      'export async function b(supabase: any) { await supabase.from("t").insert({}); }',
      "export async function c(",
      "  supabase: ReturnType<typeof createClient>,",
      "  id: string,",
      "): Promise<void> {",
      '  await supabase.from("t").delete().eq("id", id);',
      "}",
      'export const d = async ({ supabase }: Deps) => { await supabase.from("t").upsert({}); };',
    ].join("\n");
    expect(flaggedWrites("lib/example.ts", source).map((call) => `${call.line}:${call.receiver}.${call.method}`)).toEqual([
      "3:supabase.from().insert",
      "8:supabase.from().delete",
      "10:supabase.from().upsert",
    ]);
  });

  it("flags a parameter that shadows an outer in-file client", () => {
    const source = [
      'import { createClient } from "@/lib/admin-client";',
      "export function Editor() {",
      "  const supabase = createClient();",
      '  const ok = async () => { await supabase.from("t").update({}); };',
      '  const shadowed = async (supabase: any) => { await supabase.from("t").update({}); };',
      '  function inner(supabase: any) { return supabase.from("t").delete(); }',
      '  const viaLoop = async (all: any[]) => { for (const supabase of all) await supabase.from("t").insert({}); };',
      "}",
    ].join("\n");
    expect(flaggedWrites("lib/example.ts", source).map((call) => call.line)).toEqual([5, 6, 7]);
  });

  it("traces a file-local helper with no parameters, and nothing looser", () => {
    const service = 'import { createServiceRoleClient } from "@/lib/supabase-service-role";\n';
    const helper = 'function serviceSchema() {\n  return createServiceRoleClient().schema("onzio");\n}\n';
    expect(flaggedText(`${service}${helper}await serviceSchema().rpc("fn");`)).toEqual([]);
    expect(flaggedText(`${service}${helper}const db = serviceSchema();\nawait db.from("t").update({});`)).toEqual([]);
    expect(flaggedText(`${service}const onzio = () => createServiceRoleClient().schema("onzio");\nawait onzio().rpc("fn");`)).toEqual([]);
    // A helper that takes a parameter, or does anything but return the chain, is not a factory.
    expect(
      flaggedText(`${service}function pick(c: any) { return c ?? createServiceRoleClient(); }\nawait pick(x).rpc("fn");`),
    ).toEqual(["pick().rpc"]);
    expect(
      flaggedText(`${service}function make() { const c = other(); return c; }\nawait make().from("t").delete();`),
    ).toEqual(["make().from().delete"]);
    expect(flaggedText(`${service}const make = (c: any) => c;\nawait make(x).from("t").delete();`)).toEqual([
      "make().from().delete",
    ]);
    // The helper is not a client until it is called.
    expect(flaggedText(`${service}${helper}await serviceSchema.rpc("fn");`)).toEqual(["serviceSchema.rpc"]);
  });

  it("flags this.client, a default import, an `any` and an untraceable expression", () => {
    expect(flaggedText(`${ADMIN_IMPORT}class S { save() { return this.client.from("t").update({}); } }`)).toEqual([
      "this.client.from().update",
    ]);
    expect(flaggedText(`${ADMIN_IMPORT}import db from "./db";\ndb.from("t").update({});`)).toEqual(["db.from().update"]);
    expect(flaggedText(`${ADMIN_IMPORT}declare const db: any;\ndb.from("t").update({});`)).toEqual(["db.from().update"]);
    expect(flaggedText(`${ADMIN_IMPORT}(a || b).from("t").update({});`)).toEqual(["<expr>.from().update"]);
    expect(flaggedText(`${ADMIN_IMPORT}clients[0].from("t").update({});`)).toEqual(["clients[].from().update"]);
    expect(flaggedText(`${ADMIN_IMPORT}getClient().from("t").update({});`)).toEqual(["getClient().from().update"]);
  });
});

describe("probe: Low 2, a scoped exception excuses only its receiver", () => {
  const file = "lib/example-route-change.ts";
  const exceptions: ExceptionTable = {
    [file]: [nonSupabase("pending", "delete", "Map of pending route changes.")],
  };
  const source = [
    "const pending = new Map<string, () => void>();",
    "export function settle(id: string, db: unknown) {",
    "  pending.delete(id);",
    '  return (db as any).from("players").delete();',
    "}",
  ].join("\n");

  it("flags the table delete and keeps pending.delete excused", () => {
    expect(flaggedWrites(file, source, exceptions).map((call) => `${call.line}:${call.receiver}.${call.method}`)).toEqual([
      "4:db.from().delete",
    ]);
  });

  it("flags both without the exception", () => {
    expect(flaggedText(source, file)).toEqual(["pending.delete", "db.from().delete"]);
  });

  it("does not excuse another receiver, another method or another file", () => {
    expect(flaggedText("listeners.delete(id);", file, exceptions)).toEqual(["listeners.delete"]);
    expect(flaggedText("pending.current.delete(id);", file, exceptions)).toEqual(["pending.current.delete"]);
    expect(flaggedText("pending.update(id);", file, exceptions)).toEqual(["pending.update"]);
    expect(flaggedText("pending.delete(id);", "lib/other.ts", exceptions)).toEqual(["pending.delete"]);
  });

  it("never lets a non-supabase exception excuse a table- or storage-shaped call", () => {
    const wide: ExceptionTable = {
      [file]: [
        nonSupabase("pending", "delete", "x"),
        nonSupabase("pending.from()", "delete", "x"),
        nonSupabase("pending.schema().from()", "delete", "x"),
        nonSupabase("pending", "rpc", "x"),
        nonSupabase("pending.storage.from()", "update", "x"),
      ],
    };
    expect(flaggedText('pending.from("players").delete();', file, wide)).toEqual(["pending.from().delete"]);
    expect(flaggedText('pending.schema("onzio").from("players").delete();', file, wide)).toEqual([
      "pending.schema().from().delete",
    ]);
    expect(flaggedText('pending.rpc("x");', file, wide)).toEqual(["pending.rpc"]);
    expect(flaggedText('pending.storage.from("b").update("p", f);', file, wide)).toEqual(["pending.storage.from().update"]);
  });

  it("a passed-in-admin-client exception excuses only table writes on its root and method", () => {
    const table: ExceptionTable = { [file]: [passedInAdminClient("client", "update", "table", "x")] };
    expect(flaggedText('client.from("t").update({});', file, table)).toEqual([]);
    expect(flaggedText('client.schema("onzio").from("t").update({});', file, table)).toEqual([]);
    expect(flaggedText('client.from("t").delete();', file, table)).toEqual(["client.from().delete"]);
    expect(flaggedText('other.from("t").update({});', file, table)).toEqual(["other.from().update"]);
    expect(flaggedText('this.client.from("t").update({});', file, table)).toEqual(["this.client.from().update"]);
    expect(flaggedText('client.storage.from("b").update("p", f);', file, table)).toEqual(["client.storage.from().update"]);
    expect(flaggedText('client.storage.from("b").upload("p", f);', file, table)).toEqual(["client.storage.from().upload"]);
    expect(flaggedText("client.update({});", file, table)).toEqual(["client.update"]);
    expect(flaggedText('client.rpc("fn");', file, { [file]: [passedInAdminClient("client", "rpc", "table", "x")] })).toEqual([
      "client.rpc",
    ]);
  });

  it("a storage-shaped passed-in-admin-client exception excuses only that storage method on its root", () => {
    const storage: ExceptionTable = { [file]: [passedInAdminClient("client", "upload", "storage", "x")] };
    expect(flaggedText('client.storage.from("b").upload("p", f);', file, storage)).toEqual([]);
    expect(flaggedText('client.storage.from("b").remove(["p"]);', file, storage)).toEqual(["client.storage.from().remove"]);
    expect(flaggedText('other.storage.from("b").upload("p", f);', file, storage)).toEqual(["other.storage.from().upload"]);
    expect(flaggedText('client.from("t").update({});', file, storage)).toEqual(["client.from().update"]);
  });

  it("admin-client-beside-browser-client excuses only an in-file admin client's storage call", () => {
    const entry: ScopedException = {
      kind: "admin-client-beside-browser-client",
      receiver: "createClient().storage.from()",
      method: "upload",
      reason: "x",
    };
    const imports = `${ADMIN_IMPORT}import { supabase } from "@/lib/supabase";\n`;
    const upload = 'await createClient().storage.from("b").upload("p", f);';
    // The browser-client import voids rule 1, so without the entry the upload is flagged.
    expect(flaggedText(`${imports}${upload}`, file)).toEqual(["createClient().storage.from().upload"]);
    expect(flaggedText(`${imports}${upload}`, file, { [file]: [entry] })).toEqual([]);
    // Not the browser client, not a table write, not a passed-in client, not another receiver.
    expect(flaggedText(`${imports}await supabase.storage.from("b").upload("p", f);`, file, { [file]: [entry] })).toEqual([
      "supabase.storage.from().upload",
    ]);
    expect(flaggedText(`${imports}await createClient().from("t").update({});`, file, { [file]: [entry] })).toEqual([
      "createClient().from().update",
    ]);
    expect(
      flaggedText(`${imports}function up(createClient: any) { return createClient().storage.from("b").upload("p", f); }`, file, {
        [file]: [entry],
      }),
    ).toEqual(["createClient().storage.from().upload"]);
    expect(
      flaggedText(`import { createClient } from "@/lib/supabase-browser";\n${upload}`, file, { [file]: [entry] }),
    ).toEqual(["createClient().storage.from().upload"]);
  });
});

describe("probe: bracket access, template keys and optional chaining", () => {
  it.each([
    ['db["update"]({})', "db.update"],
    ["db['update']({})", "db.update"],
    ["db[`update`]({})", "db.update"],
    ['db.from("t")["delete"]()', "db.from().delete"],
    ["db['from'](\"t\")['delete']()", "db.from().delete"],
    ["db[`from`]('t')[`upsert`]({})", "db.from().upsert"],
    ['db?.from("t")?.update({})', "db.from().update"],
    ['db?.["from"]("t")?.["insert"]({})', "db.from().insert"],
    ['db.from("t").update?.({})', "db.from().update"],
    ['db!.from("t")!.update({})', "db.from().update"],
    ['db.from<Row>("t").update({})', "db.from().update"],
    ['db.from("t").update<Row>({})', "db.from().update"],
    ['db.from("t").update.call(q, {})', "db.from().update"],
    ['db["rpc"]("fn")', "db.rpc"],
    ['db?.rpc("fn")', "db.rpc"],
    ['(db as any)["schema"]("onzio")["from"]("t")["delete"]()', "db.schema().from().delete"],
    ['db\n  ?.from("t")\n  ?.[\n    "update"\n  ]({})', "db.from().update"],
  ])("flags %s", (source, expected) => {
    expect(flaggedText(source)).toEqual([expected]);
  });
});

describe("probe: storage writes on a passed-in client", () => {
  it.each([
    ['function up(c: any) { return c.storage.from("b").upload("p", f); }', "c.storage.from().upload"],
    ['function rm(c: any) { return c.storage.from("b").remove(["p"]); }', "c.storage.from().remove"],
    ['function mv(c: any) { return c.storage.from("b").move("a", "b"); }', "c.storage.from().move"],
    ['function cp(c: any) { return c.storage.from("b").copy("a", "b"); }', "c.storage.from().copy"],
    ['function re(c: any) { return c.storage.from("b").update("p", f); }', "c.storage.from().update"],
    ['function up(c: any) { return c["storage"]["from"]("b")["upload"]("p", f); }', "c.storage.from().upload"],
    ['function up(c: any) { return c?.storage?.from("b")?.upload("p", f); }', "c.storage.from().upload"],
    ['function up(storage: any) { return storage.from("b").upload("p", f); }', "storage.from().upload"],
    ['function up(this: any) { return this.client.storage.from("b").upload("p", f); }', "this.client.storage.from().upload"],
  ])("flags %s", (source, expected) => {
    expect(flaggedText(`${ADMIN_IMPORT}${source}`)).toEqual([expected]);
  });

  it("allows the same calls on a client created in the file from lib/admin-client", () => {
    const source = [
      'import { createClient } from "@/lib/admin-client";',
      "export async function upload(file: File) {",
      "  const supabase = createClient();",
      '  await supabase.storage.from("club-assets").upload(path, file, { upsert: true });',
      '  await supabase.storage.from("club-assets").remove([old]);',
      '  await createClient().storage.from("club-assets").move(a, b);',
      "  const storage = createClient();",
      '  await storage.storage.from("club-assets").update(path, file);',
      "}",
    ].join("\n");
    expect(flaggedText(source)).toEqual([]);
  });

  it("flags a passed-in client's storage write even next to an in-file admin client", () => {
    const source = [
      'import { createClient } from "@/lib/admin-client";',
      "const supabase = createClient();",
      'export const ok = () => supabase.storage.from("b").upload("p", f);',
      'export const bad = (c: any) => c.storage.from("b").upload("p", f);',
    ].join("\n");
    expect(flaggedText(source)).toEqual(["c.storage.from().upload"]);
  });
});

describe("probe: storage writes through a saved bucket handle", () => {
  const originOf = (source: string, file = "lib/example.ts") =>
    flaggedWrites(file, source, {}).map((call) => `${call.receiver}.${call.method} <- ${call.origin} [${call.shape}]`);

  it("flags upload through a handle from a passed-in client", () => {
    const source = `${ADMIN_IMPORT}function up(c: any) { const bucket = c.storage.from("media"); return bucket.upload("p", f); }`;
    expect(originOf(source)).toEqual(["bucket.upload <- c.storage.from() [storage]"]);
    expect(analyzeWrites("lib/example.ts", source)).toMatchObject([
      { method: "upload", receiver: "bucket", root: "bucket", shape: "storage", traced: false },
    ]);
  });

  it.each([
    [`${ADMIN_IMPORT}import { supabase } from "@/lib/supabase";\nconst bucket = createClient().storage.from("media");\nawait bucket.upload("p", f);`],
    [`${ADMIN_IMPORT}import { createClient as b } from "@/lib/supabase-browser";\nconst bucket = createClient().storage.from("media");\nawait bucket.upload("p", f);`],
    ['import { createBrowserClient } from "@supabase/ssr";\nconst bucket = createBrowserClient(u, k).storage.from("media");\nawait bucket.upload("p", f);'],
  ])("flags upload through a handle in a file that imports a browser client: %s", (source) => {
    expect(flaggedText(source)).toEqual(["bucket.upload"]);
  });

  it.each([
    ['function rm(c: any) { const bucket = c.storage.from("media"); return bucket.remove(["p"]); }', "bucket.remove"],
    ['function mv(c: any) { const bucket = c.storage.from("media"); return bucket.move("a", "b"); }', "bucket.move"],
    ['function cp(c: any) { const bucket = c.storage.from("media"); return bucket.copy("a", "b"); }', "bucket.copy"],
    ['function re(c: any) { const bucket = c.storage.from("media"); return bucket.update("p", f); }', "bucket.update"],
    ['function su(c: any) { const bucket = c.storage.from("media"); return bucket.uploadToSignedUrl("p", t, f); }', "bucket.uploadToSignedUrl"],
    ['function up(c: any) { const bucket = c.storage.from("media"); return bucket?.upload("p", f); }', "bucket.upload"],
    ['function rm(c: any) { const bucket = c.storage.from("media"); return bucket["remove"](["p"]); }', "bucket.remove"],
    ['function up(c: any) { const bucket = c.storage.from("media"); const b = bucket; return b.upload("p", f); }', "b.upload"],
    ['function up(c: any) { const storage = c.storage; const bucket = storage.from("media"); return bucket.upload("p", f); }', "bucket.upload"],
    ['function up(c: any) { const bucket = (c as any).storage.from("media") as Bucket; return bucket.upload("p", f); }', "bucket.upload"],
    ['function up(c: any) { let bucket = c.storage.from("a"); bucket = c.storage.from("b"); return bucket.upload("p", f); }', "bucket.upload"],
  ])("flags %s", (source, expected) => {
    expect(flaggedText(`${ADMIN_IMPORT}${source}`)).toEqual([expected]);
  });

  it("allows the LeagueLogoUpload and StadiumEditor patterns (in-file lib/admin-client client)", () => {
    const leagueLogo = [
      ADMIN_IMPORT,
      "export async function uploadLogo(path: string, file: File) {",
      '  const storage = createClient().storage.from("league-logos");',
      "  await storage.upload(path, file, { upsert: false });",
      "}",
    ].join("\n");
    const stadium = [
      ADMIN_IMPORT,
      "export async function uploadArtwork(file: File) {",
      '  const client = createClient(), bucket = client.storage.from("homepage-artwork");',
      '  const result = await bucket.upload("stadium/" + crypto.randomUUID(), file);',
      "  return result;",
      "}",
    ].join("\n");
    expect(flaggedText(leagueLogo, "components/admin/Example.tsx")).toEqual([]);
    expect(flaggedText(stadium, "components/admin/Example.tsx")).toEqual([]);
    expect(analyzeWrites("components/admin/Example.tsx", leagueLogo)).toMatchObject([
      { receiver: "storage", origin: "createClient().storage.from()", shape: "storage", traced: true },
    ]);
    expect(analyzeWrites("components/admin/Example.tsx", stadium)).toMatchObject([
      { receiver: "bucket", origin: "client.storage.from()", shape: "storage", traced: true },
    ]);
  });

  it("gives a saved query builder its table shape without changing which calls are flagged", () => {
    expect(analyzeWrites("lib/example.ts", 'function f(c: any) { const q = c.from("t"); return q.update({}); }')).toMatchObject([
      { receiver: "q", origin: "c.from()", shape: "table", traced: false },
    ]);
    expect(flaggedText(`${ADMIN_IMPORT}const supabase = createClient();\nconst q = supabase.from("t");\nawait q.update({});`)).toEqual([]);
  });

  it("still ignores DOM removes and a bucket handle passed in on its own (documented limitation)", () => {
    expect(analyzeWrites("lib/example.ts", "node.remove(); link.remove();")).toEqual([]);
    expect(analyzeWrites("lib/example.ts", "const node = document.createElement('a'); node.remove();")).toEqual([]);
    expect(analyzeWrites("lib/example.ts", 'function f(bucket: any) { return bucket.upload("p", f); }')).toEqual([]);
    // A parameter shadows an outer handle of the same name.
    expect(
      analyzeWrites("lib/example.ts", 'const bucket = c.storage.from("m");\nfunction f(bucket: any) { return bucket.remove(["p"]); }'),
    ).toEqual([]);
  });

  it.each([
    ['let bucket: any = null; bucket = c.storage.from("media"); return bucket.upload("p", f);', "bucket.upload"],
    ['let bucket; bucket = c.storage.from("media"); return bucket.remove(["p"]);', "bucket.remove"],
    ['const h = x ? c.storage.from("a") : c.storage.from("b"); return h.upload("p", f);', "h.upload"],
    ['const h = c.storage.from("a") ?? other.storage.from("b"); return h.upload("p", f);', "h.upload"],
    ['const h = other.storage.from("a") || c.storage.from("b"); return h.upload("p", f);', "h.upload"],
    ['const h = x ? createClient().storage.from("a") : c.storage.from("b"); return h.upload("p", f);', "h.upload"],
  ])("flags a later-assigned or branched handle from a passed-in client: %s", (body, expected) => {
    const source = `${ADMIN_IMPORT}function up(c: any, x: boolean, other: any, f: File) { ${body} }`;
    expect(flaggedText(source)).toEqual([expected]);
    expect(analyzeWrites("lib/example.ts", source).map((call) => call.shape)).toEqual(["storage"]);
  });

  it.each([
    ['let q = createClient().from("teams");\n({ q } = other);\nawait q.update({ name: "x" });', "q.update", "table"],
    ['let bucket = createClient().storage.from("league-logos");\n[bucket] = [other.storage.from("league-logos")];\nawait bucket.upload(p, f);', "bucket.upload", "storage"],
    ['const { storage } = c;\nconst b = storage.from("m");\nawait b.upload(p, f);', "b.upload", "storage"],
    ['const h = x && c.storage.from("b");\nawait h.upload(p, f);', "h.upload", "storage"],
  ])("flags destructuring reassignment, destructured storage and && handles: %s", (body, expected, shape) => {
    const source = `${ADMIN_IMPORT}async function up(c: any, x: boolean, other: any, p: string, f: File) {\n${body}\n}`;
    expect(flaggedText(source)).toEqual([expected]);
    expect(analyzeWrites("lib/example.ts", source).map((call) => call.shape)).toEqual([shape]);
  });

  it("flags a storage parameter's saved handle", () => {
    const source = `${ADMIN_IMPORT}async function up(storage: any, p: string, f: File) { const b = storage.from("m"); await b.upload(p, f); }`;
    expect(flaggedText(source)).toEqual(["b.upload"]);
  });

  it("keeps a handle traced when an && guard sits in front of an in-file admin client", () => {
    const source = [
      ADMIN_IMPORT,
      "export async function upload(path: string, file: File, x: boolean) {",
      '  const h = x && createClient().storage.from("a");',
      "  if (h) await h.upload(path, file);",
      "}",
    ].join("\n");
    expect(flaggedText(source, "components/admin/Example.tsx")).toEqual([]);
  });

  it("allows a later-assigned handle when every assignment is an in-file admin client", () => {
    const source = [
      ADMIN_IMPORT,
      "export async function upload(path: string, file: File) {",
      "  let bucket = null;",
      '  bucket = createClient().storage.from("media");',
      "  await bucket.upload(path, file);",
      "}",
    ].join("\n");
    expect(flaggedText(source, "components/admin/Example.tsx")).toEqual([]);
    expect(analyzeWrites("components/admin/Example.tsx", source)).toMatchObject([
      { receiver: "bucket", shape: "storage", traced: true },
    ]);
  });

  it("allows a ternary or ?? handle when every branch is an in-file admin client", () => {
    const ternary = [
      ADMIN_IMPORT,
      "export async function upload(path: string, file: File, x: boolean) {",
      '  const h = x ? createClient().storage.from("a") : createClient().storage.from("b");',
      "  await h.upload(path, file);",
      "}",
    ].join("\n");
    const coalesce = [
      ADMIN_IMPORT,
      "export async function upload(path: string, file: File) {",
      '  const h = createClient().storage.from("a") ?? createClient().storage.from("b");',
      "  await h.upload(path, file);",
      "}",
    ].join("\n");
    expect(flaggedText(ternary, "components/admin/Example.tsx")).toEqual([]);
    expect(flaggedText(coalesce, "components/admin/Example.tsx")).toEqual([]);
    expect(analyzeWrites("components/admin/Example.tsx", ternary)).toMatchObject([
      { receiver: "h", shape: "storage", traced: true },
    ]);
  });

  it.each([
    ["const buf = Buffer.from(d); buf.copy(t);"],
    ["const nodes = Array.from(x); nodes[0].remove();"],
    ["Array.from(list.children)[0].remove();"],
    ['const bucket = c.storage.from("media");\nconst gone = (bucket) => bucket.remove();\ngone(nodes);'],
    ['const bucket = c.storage.from("media");\nfor (const bucket of nodes) bucket.remove();'],
    ['const bucket = c.storage.from("media");\nfunction inner(bucket: Element) { bucket.remove(); }'],
    ['const bucket = c.storage.from("media");\n{ const bucket = document.createElement("a"); bucket.remove(); }'],
  ])("does not give a storage shape to Buffer/Array.from or a shadowed handle: %s", (source) => {
    expect(analyzeWrites("lib/example.ts", `${ADMIN_IMPORT}${source}`).filter((call) => call.shape === "storage")).toEqual([]);
    expect(flaggedText(`${ADMIN_IMPORT}${source}`)).toEqual([]);
  });

  it("pins remaining handle limits: class field, object property, helper return, destructured name", () => {
    const sources = [
      "class E { bucket = c.storage.from('m'); up(f: File) { return this.bucket.upload('p', f); } }",
      "function up(deps: any, f: File) { return deps.bucket.upload('p', f); }",
      "function getBucket(c: any) { return c.storage.from('m'); }\nfunction up(c: any, f: File) { const bucket = getBucket(c); return bucket.upload('p', f); }",
      "function up(x: any, f: File) { const { bucket } = x; return bucket.upload('p', f); }",
    ];
    for (const source of sources) {
      expect(analyzeWrites("lib/example.ts", `${ADMIN_IMPORT}${source}`)).toEqual([]);
      expect(flaggedText(`${ADMIN_IMPORT}${source}`)).toEqual([]);
    }
  });
});

describe("probe: calls that must not be flagged", () => {
  const file = "components/admin/Example.tsx";
  const exceptions: ExceptionTable = {
    [file]: [
      nonSupabase("seen", "delete", "Map built with new Map() in this file."),
      nonSupabase("chart", "update", "Chart.js instance."),
    ],
  };

  it("Map .delete and chart.update pass with their scoped exceptions", () => {
    const source = [
      "const seen = new Map<string, number>();",
      "seen.delete(key);",
      "const chart = new Chart(canvas, config);",
      'chart.update("none");',
    ].join("\n");
    expect(flaggedText(source, file, exceptions)).toEqual([]);
    // Without the exceptions the same calls are reported, so each stays a reviewed, named entry.
    expect(flaggedText(source, file)).toEqual(["seen.delete", "chart.update"]);
  });

  it.each([
    ['db.from("players").select("*").eq("id", id)'],
    ["supabase.auth.updateUser({ email })"],
    ["await supabase.auth.signOut()"],
    ['db.storage.from("media").list(prefix)'],
    ['db.storage.from("media").getPublicUrl(path)'],
    ['db.storage.from("media").createSignedUrl(path, 60)'],
    ["node.remove(); link.remove();"],
    ["items.copyWithin(0, 1); el.insertAdjacentHTML(pos, html);"],
    ["const update = useCallback((patch: Patch) => setDraft(patch), []);\nupdate({ a: 1 });"],
    ["<input onChange={(e) => update({ title: e.target.value })} />"],
  ])("ignores %s", (source) => {
    expect(flaggedText(source, file)).toEqual([]);
  });

  it("rpc stays a write method whatever its receiver, and is never excused as non-supabase", () => {
    expect(flaggedText('supabase.rpc("read_only_fn")', file)).toEqual(["supabase.rpc"]);
    expect(flaggedText('supabase.rpc("fn")', file, { [file]: [nonSupabase("supabase", "rpc", "x")] })).toEqual([
      "supabase.rpc",
    ]);
  });
});

describe("local modules that admin code loads make no unexcused write calls", () => {
  // Admin code imports these (directly or through other local modules, in any directory). A write
  // here must be on a client the same file created from lib/admin-client or a server-only client
  // (see "Write rule"); a write on any other receiver could run in the admin's browser on a browser
  // client (the file's own or one passed in) and bypass /api/admin/data.
  it.each(writeCheckedModules)("%s", (path) => {
    expect(
      flaggedIn(path),
      `${path} is loaded by admin UI code; each insert/update/upsert/delete/rpc and storage write must be on a client created in this file by createClient() from "@/lib/admin-client" (or a server-only client)`,
    ).toEqual([]);
  });
});

describe("allowlisted admin files make no write calls", () => {
  it.each(Object.keys(ALLOWLIST))("%s", (path) => {
    expect(
      flaggedIn(path),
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
      flaggedIn(path),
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

describe("scoped write exceptions", () => {
  it("every entry has a reason, is in a checked file, and still excuses a call", () => {
    const problems: string[] = [];
    for (const [path, entries] of Object.entries(WRITE_EXCEPTIONS)) {
      if (!writeCheckedFiles.has(path)) {
        problems.push(`${path}: no longer a module admin code loads; remove its exceptions`);
        continue;
      }
      const untraced = analyzeWrites(path, read(path)).filter((call) => !call.traced);
      const seen = new Set<string>();
      for (const entry of entries) {
        const id = `${path} ${entry.kind} ${entry.receiver}.${entry.method}(`;
        if (!entry.reason.trim()) problems.push(`${id}: needs a one-line reason`);
        if (seen.has(id)) problems.push(`${id}: listed twice`);
        seen.add(id);
        if (!untraced.some((call) => excuses(entry, call))) problems.push(`${id}: excuses no call any more; remove it`);
      }
    }
    expect(problems).toEqual([]);
  });

  const filesWithKind = (kind: ScopedException["kind"]) =>
    Object.entries(WRITE_EXCEPTIONS)
      .filter(([, entries]) => entries.some((entry) => entry.kind === kind))
      .map(([path]) => path)
      .sort();

  it("only the permitted helpers write on a passed-in client", () => {
    expect(filesWithKind("passed-in-admin-client")).toEqual([...PASSED_IN_ADMIN_CLIENT_FILES].sort());
  });

  it("only allowlisted files use admin-client-beside-browser-client", () => {
    for (const path of filesWithKind("admin-client-beside-browser-client")) {
      expect(Object.keys(ALLOWLIST), `${path} is not an ALLOWLIST file`).toContain(path);
    }
  });

  it("the permitted helpers import lib/admin-client and no browser client", () => {
    for (const path of PASSED_IN_ADMIN_CLIENT_FILES) {
      const adminClientImports = importsOf(read(path)).filter(
        ({ specifier }) => toRepoModule(path, specifier) === ADMIN_CLIENT_MODULE,
      );
      expect(adminClientImports.length, `${path} no longer imports lib/admin-client`).toBeGreaterThan(0);
      expect(bannedImports(path, read(path)), `${path} imports a browser client`).toEqual([]);
    }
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
      analyzeWrites(path, source)
        .filter((call) => call.shape === "table")
        .map((call) => describeCall(path, call)),
      `${path} writes a table; move the write to a file that imports only "@/lib/admin-client"`,
    ).toEqual([]);
  });
});

describe("lib/queries stays read-only", () => {
  // Admin files import read helpers from lib/queries, which uses the browser client internally.
  // That is safe only while lib/queries.ts never writes.
  it("lib/queries.ts has no insert/update/upsert/delete/rpc or storage write calls", () => {
    const hits = analyzeWrites("lib/queries.ts", read("lib/queries.ts")).map((call) => describeCall("lib/queries.ts", call));
    expect(hits, "lib/queries.ts must stay read-only").toEqual([]);
  });
});
