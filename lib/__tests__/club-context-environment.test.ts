import { afterEach, describe, expect, it, vi } from "vitest";
import { ContractError } from "../contract-error";

// club_domains is unique on (environment, hostname), and clubs.slug is globally unique. So one club can
// own a primary domain in staging and another in production. Every lookup must stay inside
// ONZIO_ENVIRONMENT: a production host never resolves a staging domain row, or the reverse.
// The fake Supabase applies the eq()/not() filters the code sends, so a missing environment filter
// would let the other environment's row through. Primary-host tests cover the host and slug lookups; the
// alias-host tests cover the primary-domain lookup, whose failure mode is primaryDomain falling back to the
// request (alias) host instead of the environment's primary.
type Row = Record<string, unknown>;

const CLUB_ID = "44444444-4444-4444-8444-444444444444";
const PRODUCTION_HOST = "alpha-onzio.vercel.app";
const STAGING_HOST = "bravo-onzio.vercel.app";
// Non-primary aliases. Looking the club up through an alias is the only way to see whether the primary-domain
// lookup is environment-filtered: with the filter gone it sees two primaries, .single() errors, and the code
// falls back to the request hostname, which for a primary host is coincidentally the right answer.
const PRODUCTION_ALIAS_HOST = "alias.twin-club.example";
const STAGING_ALIAS_HOST = "staging-alias.twin-club.example";

const tables = vi.hoisted(() => ({ rows: {} as Record<string, Row[]> }));
vi.mock("next/cache", () => ({
  unstable_cache: (load: () => Promise<unknown>) => load,
  revalidateTag: () => undefined,
}));
vi.mock("@/lib/supabase-server", () => {
  const from = (table: string) => {
    const filters: Array<(row: Row) => boolean> = [];
    let joinClub = false;
    const matches = () => (tables.rows[table] ?? []).filter((row) => filters.every((keep) => keep(row)));
    const shape = (row: Row) =>
      joinClub ? { ...row, clubs: tables.rows.clubs.find((club) => club.id === row.club_id) } : row;
    const builder = {
      select: (columns: string) => {
        joinClub = columns.includes("clubs!inner(");
        return builder;
      },
      eq: (column: string, value: unknown) => {
        filters.push((row) => row[column] === value);
        return builder;
      },
      not: (column: string, operator: string, value: unknown) => {
        if (operator !== "is" || value !== null) throw new Error(`unsupported not(${column}, ${operator})`);
        filters.push((row) => row[column] !== null && row[column] !== undefined);
        return builder;
      },
      maybeSingle: async () => {
        const found = matches();
        if (found.length > 1) return { data: null, error: { code: "PGRST116", message: "multiple rows" } };
        return { data: found[0] ? shape(found[0]) : null, error: null };
      },
      single: async () => {
        const found = matches();
        if (found.length !== 1) return { data: null, error: { code: "PGRST116", message: "not exactly one row" } };
        return { data: shape(found[0]), error: null };
      },
    };
    return builder;
  };
  return { createClient: vi.fn(), createPublicClient: () => ({ schema: () => ({ from }) }) };
});

const { getClubContext } = await import("../club-context");

const domain = (hostname: string, environment: string, isPrimary = true): Row => ({
  club_id: CLUB_ID, hostname, environment, is_primary: isPrimary, active: true, verified_at: "2026-11-01T00:00:00Z",
});

tables.rows = {
  clubs: [{
    id: CLUB_ID, slug: "twin-club", name: "Twin Club FC", lifecycle: "active", public_access: "live", kind: "test",
    stripe_price_id: null, tier: "pro", primary_color: null, secondary_color: null, store_enabled: false,
  }],
  club_domains: [
    domain(PRODUCTION_HOST, "production"),
    domain(STAGING_HOST, "staging"),
    domain(PRODUCTION_ALIAS_HOST, "production", false),
    domain(STAGING_ALIAS_HOST, "staging", false),
  ],
  presentation_state: [],
  presentation_documents: [],
};

async function contractCode(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(ContractError);
    return (error as ContractError).code;
  }
  throw new Error("expected a rejection");
}

// getClubContext({ hostname }) short-circuits to TEST_CONTEXTS under NODE_ENV=test; run the real lookup.
function inEnvironment(environment: "production" | "staging", options: { realHostLookup?: boolean } = {}) {
  vi.stubEnv("ONZIO_ENVIRONMENT", environment);
  if (options.realHostLookup) vi.stubEnv("NODE_ENV", "production");
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("one club with a primary domain in staging and in production", () => {
  describe("by slug", () => {
    it("resolves the production primary domain in production", async () => {
      inEnvironment("production");
      await expect(getClubContext({ slug: "twin-club" })).resolves.toMatchObject({
        id: CLUB_ID, slug: "twin-club", primaryDomain: PRODUCTION_HOST,
      });
    });

    it("resolves the staging primary domain in staging", async () => {
      inEnvironment("staging");
      await expect(getClubContext({ slug: "twin-club" })).resolves.toMatchObject({
        id: CLUB_ID, slug: "twin-club", primaryDomain: STAGING_HOST,
      });
    });
  });

  describe("by host", () => {
    it("resolves the production host in production", async () => {
      inEnvironment("production", { realHostLookup: true });
      await expect(getClubContext({ hostname: PRODUCTION_HOST })).resolves.toMatchObject({
        id: CLUB_ID, slug: "twin-club", primaryDomain: PRODUCTION_HOST,
      });
    });

    it("resolves the staging host in staging", async () => {
      inEnvironment("staging", { realHostLookup: true });
      await expect(getClubContext({ hostname: STAGING_HOST })).resolves.toMatchObject({
        id: CLUB_ID, slug: "twin-club", primaryDomain: STAGING_HOST,
      });
    });

    it("resolves a production alias host to the production primary, not the alias", async () => {
      inEnvironment("production", { realHostLookup: true });
      const context = await getClubContext({ hostname: PRODUCTION_ALIAS_HOST });
      expect(context).toMatchObject({ id: CLUB_ID, slug: "twin-club", primaryDomain: PRODUCTION_HOST });
      expect(context.primaryDomain).not.toBe(PRODUCTION_ALIAS_HOST);
    });

    it("resolves a staging alias host to the staging primary, not the alias", async () => {
      inEnvironment("staging", { realHostLookup: true });
      const context = await getClubContext({ hostname: STAGING_ALIAS_HOST });
      expect(context).toMatchObject({ id: CLUB_ID, slug: "twin-club", primaryDomain: STAGING_HOST });
      expect(context.primaryDomain).not.toBe(STAGING_ALIAS_HOST);
    });

    it("does not resolve the production host in staging", async () => {
      inEnvironment("staging", { realHostLookup: true });
      expect(await contractCode(getClubContext({ hostname: PRODUCTION_HOST }))).toBe("UNKNOWN_TENANT");
    });

    it("does not resolve the staging host in production", async () => {
      inEnvironment("production", { realHostLookup: true });
      expect(await contractCode(getClubContext({ hostname: STAGING_HOST }))).toBe("UNKNOWN_TENANT");
    });
  });
});

describe("getClubContext input", () => {
  it.each([
    ["both hostname and slug", { hostname: PRODUCTION_HOST, slug: "twin-club" }],
    ["neither hostname nor slug", {}],
  ])("throws a plain Error, not UNKNOWN_TENANT, for %s", async (_label, input) => {
    const call = getClubContext(input as Parameters<typeof getClubContext>[0]);
    await expect(call).rejects.toThrowError("getClubContext requires exactly one of hostname or slug");
    await expect(call).rejects.not.toBeInstanceOf(ContractError);
  });
});
