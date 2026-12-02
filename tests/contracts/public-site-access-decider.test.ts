import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { accessFor, publicAccessFor, type AccessRpcClient } from "@/lib/club-access";

// Club access (public site visibility, indexing, the admin billing lock, admin
// editing) is decided in exactly one place: the SQL decider behind
// onzio.club_public_access / onzio.club_access. lib/club-access.ts is its only
// TS reader (publicAccessFor / accessFor). This test fails if a second decider
// (a slug list, another RPC reader, a literal mapping of public_access to
// visible/hidden) shows up.

const ROOT = process.cwd();
const SKIP_DIRS = new Set(["node_modules", ".next", ".git", "coverage", "test-results", "playwright-report"]);

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (SKIP_DIRS.has(entry)) continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.(ts|tsx|mjs)$/.test(entry)) out.push(full);
  }
  return out;
}

const rel = (file: string) => relative(ROOT, file).split("\\").join("/");
const read = (file: string) => readFileSync(file, "utf8");
const THIS_FILE = "tests/contracts/public-site-access-decider.test.ts";
const DECIDER = "lib/club-access.ts";
const allFiles = ["app", "lib", "components", "scripts", "tests", "packages"]
  .flatMap((dir) => { try { return walk(join(ROOT, dir)); } catch { return []; } })
  .concat(join(ROOT, "middleware.ts"));
const isTestFile = (path: string) => /(^|\/)__tests__\//.test(path) || /\.test\.(ts|tsx|mjs)$/.test(path);
const isGeneratedTypes = (path: string) => path.startsWith("lib/db-types") || path.startsWith("lib/database.generated");
const productionFiles = allFiles.filter((f) => /^(app|lib|components)\//.test(rel(f)) || rel(f) === "middleware.ts");
// Scanned for RPC callers: app, lib, components, packages and middleware.ts, minus tests and generated types.
const rpcScanFiles = allFiles
  .filter((f) => /^(app|lib|components|packages)\//.test(rel(f)) || rel(f) === "middleware.ts")
  .filter((f) => !isTestFile(rel(f)) && !isGeneratedTypes(rel(f)));

const CLUB = { id: "11111111-1111-4111-8111-111111111111" };

function rpcReturning(data: unknown, error: unknown = null) {
  const calls: { name: string; args: unknown }[] = [];
  const client: AccessRpcClient = {
    rpc: async (name, args) => {
      calls.push({ name, args });
      return { data, error };
    },
  };
  return { calls, client };
}

describe("one public-site visibility decider", () => {
  it("publicAccessFor reads one club_public_access row and fails closed on anything else", async () => {
    for (const row of [
      { public_site: "open", indexable: true, billing_locked: false },
      { public_site: "open", indexable: false, billing_locked: false },
      { public_site: "prelaunch", indexable: false, billing_locked: false },
      { public_site: "closed", indexable: false, billing_locked: true },
    ]) {
      const { calls, client } = rpcReturning([row]);
      await expect(publicAccessFor(CLUB, client)).resolves.toEqual({
        publicSite: row.public_site,
        indexable: row.indexable,
        billingLocked: row.billing_locked,
      });
      expect(calls).toEqual([{ name: "club_public_access", args: { p_club_id: CLUB.id } }]);
    }
    const valid = { public_site: "open", indexable: true, billing_locked: false };
    for (const [data, error] of [
      [[valid], { message: "boom" }],
      [null, null],
      ["open", null],
      [[], null],
      [[valid, valid], null],
      [[{ ...valid, public_site: "suspended" }], null],
      [[{ ...valid, public_site: "live" }], null],
      [[{ ...valid, indexable: "true" }], null],
      [[{ ...valid, billing_locked: null }], null],
    ] as const) {
      await expect(publicAccessFor(CLUB, rpcReturning(data, error).client)).rejects.toThrow();
    }
  });

  it("accessFor reads one club_access row, returns null for no row and throws on anything invalid", async () => {
    const row = { public_site: "open", admin: "edit", reason: "grace" };
    const { calls, client } = rpcReturning([row]);
    await expect(accessFor(CLUB, client)).resolves.toEqual({ publicSite: "open", admin: "edit", reason: "grace" });
    expect(calls).toEqual([{ name: "club_access", args: { p_club_id: CLUB.id } }]);
    await expect(accessFor(CLUB, rpcReturning([]).client)).resolves.toBeNull();
    for (const [data, error] of [
      [[row], { message: "boom" }],
      [null, null],
      [[row, row], null],
      [[{ ...row, public_site: "suspended" }], null],
      [[{ ...row, admin: "full" }], null],
      [[{ ...row, reason: "past_due" }], null],
    ] as const) {
      await expect(accessFor(CLUB, rpcReturning(data, error).client)).rejects.toThrow();
    }
  });

  it("no code or test refers to the removed slug hold list", () => {
    const offenders = allFiles
      .filter((f) => rel(f) !== THIS_FILE)
      .filter((f) => /PUBLIC_SITE_HOLD|public-site-hold/.test(read(f)))
      .map(rel);
    expect(offenders).toEqual([]);
  });

  it("club_public_access and club_access are called only from lib/club-access.ts", () => {
    expect(rpcScanFiles.map(rel)).toContain(DECIDER);
    expect(rpcScanFiles.map(rel)).toContain("middleware.ts");
    const callers = rpcScanFiles
      .filter((f) => /\bclub_public_access\b|\bclub_access\b/.test(read(f)))
      .map(rel);
    expect(callers).toEqual([DECIDER]);
  });

  it("no production module calls get_club_runtime_access any more", () => {
    const callers = rpcScanFiles.filter((f) => /get_club_runtime_access/.test(read(f))).map(rel);
    expect(callers).toEqual([]);
  });

  it("middleware decides through publicAccessFor only, never the full club_access row", () => {
    const source = read(join(ROOT, "middleware.ts"));
    expect(source).toMatch(/publicAccessFor\(tenant,\s*onzio\)/);
    expect(source.match(/publicAccessFor\(/g) ?? []).toHaveLength(1);
    expect(source).not.toMatch(/\baccessFor\(/);
    expect(source).not.toMatch(/\bclub_access\b/);
    expect(source).not.toMatch(/isPublicSiteOpen|publicSiteState|get_club_runtime_access/);
    const literal = /(runtimeAccess|publicAccess|public_access)\s*(===|!==|==|!=)\s*["'](live|grace|preview|suspended|private_preview)["']/g;
    expect(source.match(literal) ?? []).toEqual([]);
    expect(source).not.toMatch(/["']private_preview["']/);
  });

  // Modules that legitimately look at public_access values for something other
  // than "is the public site visible". Each needs a reason; a new entry is a
  // review decision, not a way to add a second decider. Billing writers keep
  // computing the stored column; they are matched by path below. Every entry
  // must still contain a MAPPING hit (checked below); a file with no hit drops
  // off rather than staying as an existence-only entry. The decider
  // (lib/club-access.ts) has no literal comparison and is pinned instead by
  // "club_public_access and club_access are called only from lib/club-access.ts".
  const ALLOWLIST: Record<string, string> = {
    "lib/tenant-routing.ts": "tenant-resolution contract helper: SUSPENDED_TENANT error",
    "lib/admin-club-access.ts":
      "admin-only throw fallback (ruling 5): the pre-PR2 stored canMutate / banner / held predicates when club_access throws",
  };
  const WRITER_PATHS: { pattern: RegExp; reason: string }[] = [
    { pattern: /^app\/api\/stripe\//, reason: "Stripe webhook/checkout writers" },
    { pattern: /^app\/api\/cron\//, reason: "cron writers (grace -> suspended)" },
    { pattern: /^lib\/billing-[^/]+\.ts$/, reason: "billing lifecycle writers" },
    // Notifications describe the stored state to the club; they decide no access.
    { pattern: /^lib\/email\//, reason: "billing notification emails" },
  ];
  const isAllowlisted = (path: string) => path in ALLOWLIST || WRITER_PATHS.some(({ pattern }) => pattern.test(path));

  const MAPPING =
    /(?:public_?[aA]ccess|runtimeAccess|\baccess)\s*(?:===|!==|==|!=)\s*["'](?:live|grace|preview|suspended)["']|\.public_?[aA]ccess\s+in\s*\[|\[\s*["']live["']\s*,\s*["']grace["']\s*\]\.includes/;

  it("the literal-comparison allowlist is exactly tenant routing and the admin throw fallback", () => {
    expect(Object.keys(ALLOWLIST).sort()).toEqual([
      "lib/admin-club-access.ts",
      "lib/tenant-routing.ts",
    ]);
    for (const path of [
      DECIDER,
      "lib/subscription-state.ts",
      "lib/stripe-event-routing.ts",
      "middleware.ts",
      "lib/admin-tab-page.ts",
      "app/admin/(protected)/page.tsx",
      "app/admin/(protected)/layout.tsx",
      "app/admin/(protected)/insights/page.tsx",
      "components/AdminShell.tsx",
    ]) {
      expect(isAllowlisted(path), path).toBe(false);
    }
  });

  it("no other module defines its own public_access -> visibility mapping", () => {
    // A visibility mapping compares public_access/publicAccess/runtimeAccess to
    // a state literal and is not one of the allowlisted non-visibility uses.
    const offenders = productionFiles
      .filter((f) => !isAllowlisted(rel(f)))
      .filter((f) => MAPPING.test(read(f)))
      .map(rel);
    expect(offenders).toEqual([]);
  });

  it("every allowlist entry still exists, still matches, and has a reason", () => {
    for (const [file, reason] of Object.entries(ALLOWLIST)) {
      expect(reason.length, file).toBeGreaterThan(10);
      expect(MAPPING.test(read(join(ROOT, file))), `${file} no longer needs its entry`).toBe(true);
    }
    for (const { reason } of WRITER_PATHS) expect(reason.length).toBeGreaterThan(10);
  });
});
