import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ContractError } from "@/lib/contract-error";

// Route-level ISR stores a 404 for the whole revalidate window with no club tag to clear it. So only a
// CONFIRMED miss (query succeeded, no row) may become UNKNOWN_TENANT; a query failure must be a plain Error.
type Result = { data: unknown; error: { code: string; message: string } | null };
// Scripted Supabase results, consumed in call order per table. The builder is chainable
// (select/eq/not) and resolves on maybeSingle()/single().
const db = vi.hoisted(() => ({
  scripts: {} as Record<string, Result[]>,
  calls: [] as string[],
}));
vi.mock("next/cache", () => ({
  unstable_cache: (load: () => Promise<unknown>) => load,
  revalidateTag: () => undefined,
}));
vi.mock("@/lib/supabase-server", () => {
  const from = (table: string) => {
    db.calls.push(table);
    const next = async () => {
      const result = db.scripts[table]?.shift();
      if (!result) throw new Error(`unscripted read of ${table}`);
      return result;
    };
    const builder = {
      select: () => builder,
      eq: () => builder,
      not: () => builder,
      maybeSingle: next,
      single: next,
    };
    return builder;
  };
  return { createClient: vi.fn(), createPublicClient: () => ({ schema: () => ({ from }) }) };
});

const { getClubContext } = await import("@/lib/club-context");

async function failure(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("expected a rejection");
}

const ok = (data: unknown): Result => ({ data, error: null });
const bad = (code = "57014"): Result => ({ data: null, error: { code, message: "statement timeout" } });
const CLUB_ID = "33333333-3333-4333-8333-333333333333";
const clubRow = {
  id: CLUB_ID, slug: "some-club", name: "Some Club", lifecycle: "live", public_access: "public", kind: "club",
  stripe_price_id: null, tier: "starter", primary_color: null, secondary_color: null, store_enabled: true,
};

// Scripts a full, successful resolution; individual tests override one table.
function script(overrides: Partial<Record<string, Result[]>> = {}) {
  db.scripts = {
    clubs: [ok({ id: CLUB_ID }), ok(clubRow)],
    club_domains: [ok({ hostname: "some-club.example.test" })],
    presentation_state: [ok(null)],
    presentation_documents: [ok(null)],
    ...overrides,
  } as Record<string, Result[]>;
}

async function expectQueryFailure(promise: Promise<unknown>) {
  const error = await failure(promise);
  expect(error).toBeInstanceOf(Error);
  expect(error).not.toBeInstanceOf(ContractError);
  expect((error as Error).message).toBe("club context query failed");
}

async function expectContractError(promise: Promise<unknown>, code: string) {
  const error = await failure(promise);
  expect(error).toBeInstanceOf(ContractError);
  expect((error as ContractError).code).toBe(code);
}

beforeEach(() => {
  db.scripts = {};
  db.calls = [];
});

describe("getClubContext separates a miss from a query failure", () => {
  it("an invalid slug is a confirmed miss", async () => {
    await expectContractError(getClubContext({ slug: "Not A Slug!" }), "UNKNOWN_TENANT");
    expect(db.calls).toEqual([]);
  });

  it("a successful empty row is UNKNOWN_TENANT", async () => {
    script({ clubs: [ok(null)] });
    await expectContractError(getClubContext({ slug: "no-such-club" }), "UNKNOWN_TENANT");
  });

  it("a Supabase error is a plain Error, not a ContractError", async () => {
    script({ clubs: [bad()] });
    await expectQueryFailure(getClubContext({ slug: "some-club" }));
  });

  it("a fully successful resolution returns the context", async () => {
    script();
    const club = await getClubContext({ slug: "some-club" });
    expect(club).toMatchObject({ id: CLUB_ID, primaryDomain: "some-club.example.test", presentationTemplateKey: null });
  });
});

describe("loadClubContextBySlug separates a miss from a query failure", () => {
  it("a clubs row error is a query failure", async () => {
    script({ clubs: [ok({ id: CLUB_ID }), bad()] });
    await expectQueryFailure(getClubContext({ slug: "some-club" }));
  });

  it("a successful empty clubs row is UNKNOWN_TENANT", async () => {
    script({ clubs: [ok({ id: CLUB_ID }), ok(null)] });
    await expectContractError(getClubContext({ slug: "some-club" }), "UNKNOWN_TENANT");
  });

  it("a primary domain error is a query failure", async () => {
    script({ club_domains: [bad()] });
    await expectQueryFailure(getClubContext({ slug: "some-club" }));
  });

  it("a successful missing primary domain is PRIMARY_DOMAIN_REQUIRED", async () => {
    script({ club_domains: [ok(null)] });
    await expectContractError(getClubContext({ slug: "some-club" }), "PRIMARY_DOMAIN_REQUIRED");
  });
});

describe("resolvePublishedPresentationTemplateKey separates a miss from a query failure", () => {
  it("a presentation_state error is a query failure", async () => {
    script({ presentation_state: [bad()] });
    await expectQueryFailure(getClubContext({ slug: "some-club" }));
  });

  it("a presentation_state permission error (42501) is swallowed, not a query failure", async () => {
    script({ presentation_state: [bad("42501")] });
    await expect(getClubContext({ slug: "some-club" })).resolves.toMatchObject({ id: CLUB_ID, presentationTemplateKey: null });
  });

  it("a presentation_documents error by published id is a query failure", async () => {
    script({ presentation_state: [ok({ published_document_id: "doc-1" })], presentation_documents: [bad()] });
    await expectQueryFailure(getClubContext({ slug: "some-club" }));
  });

  it("a missing published document is UNKNOWN_TENANT", async () => {
    script({ presentation_state: [ok({ published_document_id: "doc-1" })], presentation_documents: [ok(null)] });
    await expectContractError(getClubContext({ slug: "some-club" }), "UNKNOWN_TENANT");
  });

  it("a presentation_documents error on the fallback read (no published id) is a query failure", async () => {
    script({ presentation_state: [ok(null)], presentation_documents: [bad()] });
    await expectQueryFailure(getClubContext({ slug: "some-club" }));
  });
});

describe("the club layout 404s only a confirmed miss", () => {
  const layout = readFileSync(resolve(process.cwd(), "app/%5Fclubs/[slug]/layout.tsx"), "utf8");

  it("fails open on side reads but never on the club-context lookup", () => {
    expect(layout).toContain('failOpen("time zone", () => readPublicClubTimeZone(club.id), DEFAULT_CLUB_TIME_ZONE)');
    expect(layout).toContain('failOpen("telemetry entitlement", () => clubHasTelemetry(club.id), false)');
    expect(layout).toContain('failOpen("page visibility", () => fetchPublicPageVisibility(club.id), {})');
    expect(layout).toMatch(/try \{\s*initialContent = withoutHiddenHomepageSections\(await readCinematicHomepageContent\(club\.id\)\);\s*\} catch/);
    expect(layout).toContain("loadAcademyShellBranding(club.id).catch(() => null)");
    // The club lookup is not wrapped: it is awaited directly inside the UNKNOWN_TENANT-only try/catch.
    expect(layout).not.toMatch(/failOpen\([^)]*getClubContext/);
    expect(layout).toMatch(/club = await getClubContext\(\{ slug \}\);/);
  });

  it("does not opt the render out of the Full Route Cache (that 500s on Next 15.5)", () => {
    expect(layout).not.toMatch(/unstable_noStore|\bnoStore\b|\bcookies\(|\bheaders\(|\bconnection\(|\bdraftMode\(/);
  });

  it("calls notFound() only for ContractError UNKNOWN_TENANT and rethrows everything else", () => {
    expect(layout).toContain('if (error instanceof ContractError && error.code === "UNKNOWN_TENANT") notFound();');
    expect(layout.match(/notFound\(\)/g)).toHaveLength(1);
    expect(layout).toMatch(/notFound\(\);\s*throw error;/);
  });

  it("does not swallow a failed homepage content read", () => {
    expect(layout).not.toMatch(/readCinematicHomepageContent\([^)]*\)[^;]*\.catch\(/);
  });
});
