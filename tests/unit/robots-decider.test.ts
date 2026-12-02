import { describe, expect, it } from "vitest";
import { publicAccessFor, type AccessRpcClient } from "@/lib/club-access";
import {
  ROBOTS_INDEX,
  ROBOTS_NOINDEX,
  isIndexablePath,
  robotsDirective,
  robotsHostKind,
  siteIndexable,
} from "@/lib/robots";

const UUID = "123e4567-e89b-42d3-a456-426614174000";

// club_public_access.indexable for an active club with this stored public_access
// (supabase/migrations/20261201020000_club_access_decider.sql: open AND reason live).
// Unknown states and an unknown tenant carry no indexable flag: false.
function indexableFromStored(publicAccess: unknown): boolean {
  return publicAccess === "live";
}

const ENVS = ["production", "preview", "development", "", undefined] as const;
const ACCESS = ["live", "grace", "preview", "suspended", "unknown-state", undefined, null] as const;
// [label, host, isPrimaryDomain, expected host kind]
const HOSTS = [
  ["canonical", "rosecityfutbolclub.com", true, "canonical"],
  ["canonical with port and case", "RoseCityFutbolClub.com:443", true, "canonical"],
  ["secondary verified domain", "www.rosecityfutbolclub.com", false, "secondary"],
  ["vercel.app deployment", "onzio-abc123.vercel.app", true, "vercel"],
  ["vercel.app preview", "alpha-onzio.vercel.app", false, "vercel"],
  ["localhost", "localhost:3000", true, "local"],
  ["tenant .localhost", "alpha.localhost", true, "local"],
  ["missing host", null, true, "unknown"],
] as const;
// [label, path, indexable]
const PATHS = [
  ["home", "/", true],
  ["roster", "/roster", true],
  ["schedule", "/schedule", true],
  ["club about", "/club/about", true],
  ["cinematic tickets", "/tickets", true],
  ["cinematic destination", "/stadium/parking", true],
  ["news article", "/news/injury-report", true],
  ["program detail", "/programs/spring-academy", true],
  ["fixture detail", `/schedule/${UUID}`, true],
  ["player profile", `/roster/${UUID}`, false],
  ["sponsor redirect", `/r/${UUID}`, false],
  ["registration form", "/register/spring-2027", false],
  ["registration confirmation", "/register/spring-2027/confirmation", false],
  ["club logo asset", "/club-logo", false],
  ["admin", "/admin", false],
  ["admin page", "/admin/payments", false],
  ["auth callback", "/admin/auth/callback", false],
  ["api", "/api/register", false],
  ["internal club path", "/_clubs/rose-city", false],
  ["encoded internal club path", "/%5fclubs/rose-city/roster", false],
  ["unknown path", "/no-such-page", false],
  ["robots.txt", "/robots.txt", false],
  ["sitemap.xml", "/sitemap.xml", false],
] as const;

describe("robotsHostKind", () => {
  it.each(HOSTS)("%s", (_label, host, primary, kind) => {
    expect(robotsHostKind(host, primary)).toBe(kind);
  });
});

describe("isIndexablePath", () => {
  it.each(PATHS)("%s", (_label, path, expected) => {
    expect(isIndexablePath(path)).toBe(expected);
  });
});

describe("robotsDirective matrix: env x public_access x host kind x path kind", () => {
  for (const env of ENVS) {
    for (const access of ACCESS) {
      for (const [hostLabel, host, primary, kind] of HOSTS) {
        it(`env=${String(env)} access=${String(access)} host=${hostLabel}: every path kind`, () => {
          for (const [pathLabel, path, pathIndexable] of PATHS) {
            // Written out from the policy, not computed by calling the decider:
            // indexed only when every condition holds.
            const indexed =
              env === "production" && access === "live" && kind === "canonical" && pathIndexable;
            expect(
              robotsDirective({ vercelEnv: env, host, path, indexable: indexableFromStored(access), isPrimaryDomain: primary }),
              pathLabel,
            ).toBe(indexed ? ROBOTS_INDEX : ROBOTS_NOINDEX);
          }
        });
      }
    }
  }
});

describe("named launch cases", () => {
  const base = { vercelEnv: "production", path: "/", isPrimaryDomain: true } as const;

  it("Rose City live on its canonical domain is indexable", () => {
    expect(robotsDirective({ ...base, host: "rosecityfutbolclub.com", indexable: indexableFromStored("live") })).toBe(ROBOTS_INDEX);
  });

  it("Diverse City in grace stays noindex (open decision: only live is indexed)", () => {
    expect(robotsDirective({ ...base, host: "diversecityfc.com", indexable: indexableFromStored("grace") })).toBe(ROBOTS_NOINDEX);
  });

  it("a preview club stays noindex", () => {
    expect(robotsDirective({ ...base, host: "bravo.example.com", indexable: indexableFromStored("preview") })).toBe(ROBOTS_NOINDEX);
  });

  it("*.vercel.app stays noindex even for a live club", () => {
    expect(robotsDirective({ ...base, host: "onzio-git-main.vercel.app", indexable: indexableFromStored("live") })).toBe(ROBOTS_NOINDEX);
  });

  it("an unknown tenant (no access, no host) is noindex", () => {
    expect(robotsDirective({ ...base, host: null, indexable: indexableFromStored(undefined), isPrimaryDomain: false })).toBe(ROBOTS_NOINDEX);
  });
});

describe("siteIndexable", () => {
  it("is true only where the home page would be indexed", () => {
    const live = { vercelEnv: "production", host: "rosecityfutbolclub.com", indexable: indexableFromStored("live"), isPrimaryDomain: true };
    expect(siteIndexable(live)).toBe(true);
    expect(siteIndexable({ ...live, indexable: indexableFromStored("grace") })).toBe(false);
    expect(siteIndexable({ ...live, vercelEnv: "preview" })).toBe(false);
    expect(siteIndexable({ ...live, isPrimaryDomain: false })).toBe(false);
  });
});

// The live-only rule itself is SQL (onzio.club_public_access; tests/database/club-access.test.ts).
// TS passes the decider's boolean through and fails closed on anything else.
function rpcReturning(row: Record<string, unknown>): AccessRpcClient {
  return { rpc: async () => ({ data: [row], error: null }) };
}

describe("publicAccessFor indexable", () => {
  it("passes through only the decider's boolean; grace is open to visitors but not indexed", async () => {
    const club = { id: "11111111-1111-4111-8111-111111111111" };
    expect(
      (await publicAccessFor(club, rpcReturning({ public_site: "open", indexable: true, billing_locked: false }))).indexable,
    ).toBe(true);
    for (const row of [
      { public_site: "open", indexable: false, billing_locked: false },
      { public_site: "prelaunch", indexable: false, billing_locked: false },
      { public_site: "closed", indexable: false, billing_locked: true },
    ]) {
      expect((await publicAccessFor(club, rpcReturning(row))).indexable).toBe(false);
    }
    for (const indexable of ["true", 1, null, undefined]) {
      await expect(
        publicAccessFor(club, rpcReturning({ public_site: "open", indexable, billing_locked: false })),
      ).rejects.toThrow();
    }
  });
});
