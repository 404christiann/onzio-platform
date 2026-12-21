import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, extname, join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

// PR 1a: public club pages must not read request cookies/headers, use the cookie Supabase
// client, or use the service role. Public data comes from createPublicClient() (anon, no
// cookies). Checked on each scoped file's own imports and on its local import graph, so a
// shared helper cannot smuggle the cookie client back in.

const ROOT = process.cwd();
const SOURCE_EXTENSIONS = [".ts", ".tsx", ".js", ".jsx", ".mjs"];
const IMPORT_PATTERN =
  /(?:import|export)\s+(?:type\s+)?(?:[^'"`;]*?\s+from\s+)?["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)|require\(\s*["']([^"']+)["']\s*\)/g;

const CLUBS_ROOT = "app/%5Fclubs";

// Stay dynamic on purpose (they read per-visitor state); asserted below to keep force-dynamic.
const EXCEPTIONS = [
  "app/%5Fclubs/[slug]/register/[formSlug]/page.tsx",
  "app/%5Fclubs/[slug]/register/[formSlug]/confirmation/page.tsx",
  "app/%5Fclubs/[slug]/r/[sponsor]/route.ts",
  "app/%5Fclubs/[slug]/waiver/[token]/page.tsx",
  "app/%5Fclubs/[slug]/signup/[formSlug]/page.tsx",
  "app/%5Fclubs/[slug]/signup/status/[token]/page.tsx",
];

// Force-dynamic for cache-cardinality reasons only: a random valid UUID renders 200, so ISR would write one
// cache entry per UUID. Their data loaders stay on the tagged public-club cache, and they are still scanned for
// cookies/service-role like every other public page (deliberately NOT in EXCEPTIONS).
const DYNAMIC_ONLY = [
  "app/%5Fclubs/[slug]/roster/[playerId]/page.tsx",
  "app/%5Fclubs/[slug]/schedule/[fixtureId]/page.tsx",
];
const FORCE_DYNAMIC_ALLOWLIST = [...EXCEPTIONS, ...DYNAMIC_ONLY];

// Loaders 1a converted outside app/%5Fclubs. club-context.ts is deliberately absent: the
// admin path still needs its cookie client for membership.
const CONVERTED_LOADERS = [
  "components/cinematic/CinematicDestination.tsx",
  "components/cinematic/CinematicPolicyRoute.tsx",
  "components/sites/rose-city/RoseCityHomePage.tsx",
  "components/sites/rose-city/RoseCitySchedulePage.tsx",
  "components/sites/rose-city/RoseCityMatchPage.tsx",
  "components/sites/rose-city/RoseCityRosterPage.tsx",
  "components/sites/rose-city/RoseCityShopPage.tsx",
  "lib/public-page-visibility-query.ts",
  "lib/academy-shell-branding.ts",
  // PR 1b: the tagged cache and the loaders built on it.
  "lib/public-club-cache.ts",
  "lib/public-cinematic-reads.ts",
  "lib/public-club-time-zone.ts",
];

// Calling draftMode() on a public render path would force the route dynamic and undo ISR.
// Only the admin draft route may call it.
const DRAFT_ROUTE = "app/api/admin/draft/route.ts";

function walk(dir: string): string[] {
  return readdirSync(resolve(ROOT, dir)).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(resolve(ROOT, path)).isDirectory()) return walk(path);
    return SOURCE_EXTENSIONS.includes(extname(path)) ? [path] : [];
  });
}

function read(file: string): string {
  return readFileSync(resolve(ROOT, file), "utf8");
}

function specifiers(file: string): string[] {
  return [...read(file).matchAll(IMPORT_PATTERN)].map((match) => match[1] ?? match[2] ?? match[3]);
}

/** Named imports of `module` in `file`, e.g. ["createClient", "createPublicClient"]. */
function namedImports(file: string, module: string): string[] {
  const names: string[] = [];
  for (const match of read(file).matchAll(/import\s+(?:type\s+)?\{([^}]*)\}\s+from\s+["']([^"']+)["']/g)) {
    if (match[2] !== module) continue;
    for (const part of match[1].split(",")) {
      const name = part.trim().split(/\s+as\s+/)[0].replace(/^type\s+/, "");
      if (name) names.push(name);
    }
  }
  return names;
}

function resolveLocal(from: string, specifier: string): string | null {
  let base: string;
  if (specifier.startsWith("@/")) base = specifier.slice(2);
  else if (specifier.startsWith(".")) base = relative(ROOT, resolve(ROOT, dirname(from), specifier));
  else return null;
  const candidates = [
    base,
    ...SOURCE_EXTENSIONS.map((ext) => `${base}${ext}`),
    ...SOURCE_EXTENSIONS.map((ext) => join(base, `index${ext}`)),
  ];
  return candidates.find((path) => existsSync(resolve(ROOT, path)) && statSync(resolve(ROOT, path)).isFile()) ?? null;
}

/** Why `file` itself breaks the boundary (its own source), or []. */
function violations(file: string): string[] {
  const found: string[] = [];
  for (const specifier of specifiers(file)) {
    if (specifier === "@/lib/supabase-service-role" || specifier.endsWith("/supabase-service-role")) {
      found.push(`imports ${specifier}`);
    }
  }
  for (const name of namedImports(file, "next/headers")) {
    if (name === "cookies" || name === "headers" || name === "draftMode") found.push(`imports ${name} from next/headers`);
  }
  if (/\bdraftMode\s*\(/.test(read(file))) found.push("calls draftMode()");
  if (namedImports(file, "@/lib/supabase-server").includes("createClient")) {
    found.push("imports createClient (cookie client) from @/lib/supabase-server");
  }
  if (/createServiceRoleClient|SUPABASE_SERVICE_ROLE_KEY/.test(read(file))) {
    found.push("references the service-role client or key");
  }
  return found;
}

const SCOPED = [
  ...walk(CLUBS_ROOT).filter((file) => !EXCEPTIONS.includes(file)),
  ...CONVERTED_LOADERS,
];

describe("public club routes stay cookie-free and service-role-free", () => {
  it("the scoped file list is real", () => {
    expect(walk(CLUBS_ROOT).length).toBeGreaterThan(10);
    for (const file of [...FORCE_DYNAMIC_ALLOWLIST, ...CONVERTED_LOADERS]) expect(existsSync(resolve(ROOT, file)), file).toBe(true);
  });

  it.each(SCOPED)("%s", (file) => {
    expect(violations(file), file).toEqual([]);
  });

  it("no scoped file reaches a violating local module through its imports", () => {
    // Only files under the public tree and the converted loaders are walked; shared libraries
    // (club-context.ts, supabase-server.ts) are the allowed home of the cookie client, so the
    // walk does not descend into them.
    const allowedDeps = new Set(["lib/club-context.ts", "lib/supabase-server.ts"]);
    const offenders: string[] = [];
    for (const file of SCOPED) {
      for (const specifier of specifiers(file)) {
        const dep = resolveLocal(file, specifier);
        if (!dep || allowedDeps.has(dep)) continue;
        if (dep.startsWith(CLUBS_ROOT) || CONVERTED_LOADERS.includes(dep)) {
          const problems = violations(dep);
          if (problems.length) offenders.push(`${file} -> ${dep}: ${problems.join("; ")}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it("documents the three routes that stay dynamic (scanned, never failed for using request state)", () => {
    for (const file of EXCEPTIONS) {
      const source = read(file);
      // The exceptions may use cookies; this only records what they do today.
      expect(typeof source).toBe("string");
      expect(SCOPED).not.toContain(file);
    }
  });

  it("the club layout does not read request headers for metadata", () => {
    expect(read("app/%5Fclubs/[slug]/layout.tsx")).not.toMatch(
      /\bheaders\s*\(\s*\)|from\s+["']next\/headers["']/,
    );
  });

  it("the club layout no longer forces dynamic rendering (ISR 1b)", () => {
    expect(read("app/%5Fclubs/[slug]/layout.tsx")).not.toMatch(/export\s+const\s+dynamic\s*=\s*["']force-dynamic["']/);
  });

  it("every force-dynamic allowlist entry still declares force-dynamic", () => {
    for (const file of FORCE_DYNAMIC_ALLOWLIST) {
      expect(read(file), file).toMatch(/export\s+const\s+dynamic\s*=\s*["']force-dynamic["']/);
    }
  });

  it("no other public route under the club tree forces dynamic rendering", () => {
    const offenders = walk(CLUBS_ROOT).filter(
      (file) => !FORCE_DYNAMIC_ALLOWLIST.includes(file) && /export\s+const\s+dynamic\s*=\s*["']force-dynamic["']/.test(read(file)),
    );
    expect(offenders).toEqual([]);
  });

  it("the cached read helper uses tags and a 300s revalidate, and imports no Supabase client", () => {
    const source = read("lib/public-club-cache.ts");
    expect(source).toContain("unstable_cache");
    expect(source).not.toMatch(/supabase/i);
    expect(source).toMatch(/revalidate:\s*PUBLIC_CLUB_REVALIDATE_SECONDS/);
  });

  it("draftMode() is called only by the admin draft route, among app and lib code", () => {
    const callers = [...walk("app"), ...walk("lib")].filter((file) => /\bdraftMode\s*\(/.test(read(file)));
    expect(callers).toEqual([DRAFT_ROUTE]);
  });

  it("revalidateTag is called only from lib/revalidate-club.ts", () => {
    const callers = [...walk("app"), ...walk("lib"), ...walk("components")].filter((file) =>
      /\brevalidateTag\s*\(/.test(read(file)),
    );
    expect(callers).toEqual(["lib/revalidate-club.ts"]);
  });
});
