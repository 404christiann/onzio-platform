import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ContractError } from "@/lib/contract-error";

// Route-level ISR stores a 404 for the whole revalidate window with no club tag to clear it. So only a
// CONFIRMED miss (query succeeded, no row) may become UNKNOWN_TENANT; a query failure must be a plain Error.
const db = vi.hoisted(() => ({
  maybeSingle: vi.fn(),
}));
vi.mock("next/cache", () => ({
  unstable_cache: (load: () => Promise<unknown>) => load,
  revalidateTag: () => undefined,
}));
vi.mock("@/lib/supabase-server", () => ({
  createClient: vi.fn(),
  createPublicClient: () => ({
    schema: () => ({ from: () => ({ select: () => ({ eq: () => ({ maybeSingle: db.maybeSingle }) }) }) }),
  }),
}));

const { getClubContextBySlug } = await import("@/lib/club-context");

async function failure(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("expected a rejection");
}

beforeEach(() => db.maybeSingle.mockReset());

describe("getClubContextBySlug separates a miss from a query failure", () => {
  it("an invalid slug is a confirmed miss", async () => {
    const error = await failure(getClubContextBySlug("Not A Slug!"));
    expect(error).toBeInstanceOf(ContractError);
    expect((error as ContractError).code).toBe("UNKNOWN_TENANT");
    expect(db.maybeSingle).not.toHaveBeenCalled();
  });

  it("a successful empty row is UNKNOWN_TENANT", async () => {
    db.maybeSingle.mockResolvedValue({ data: null, error: null });
    const error = await failure(getClubContextBySlug("no-such-club"));
    expect(error).toBeInstanceOf(ContractError);
    expect((error as ContractError).code).toBe("UNKNOWN_TENANT");
  });

  it("a Supabase error is a plain Error, not a ContractError", async () => {
    db.maybeSingle.mockResolvedValue({ data: null, error: { code: "57014", message: "statement timeout" } });
    const error = await failure(getClubContextBySlug("some-club"));
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(ContractError);
    expect((error as Error).message).toBe("club context query failed");
  });
});

describe("the club layout 404s only a confirmed miss", () => {
  const layout = readFileSync(resolve(process.cwd(), "app/%5Fclubs/[slug]/layout.tsx"), "utf8");

  it("calls notFound() only for ContractError UNKNOWN_TENANT and rethrows everything else", () => {
    expect(layout).toContain('if (error instanceof ContractError && error.code === "UNKNOWN_TENANT") notFound();');
    expect(layout.match(/notFound\(\)/g)).toHaveLength(1);
    expect(layout).toMatch(/notFound\(\);\s*throw error;/);
  });

  it("does not swallow a failed homepage content read", () => {
    expect(layout).not.toMatch(/readCinematicHomepageContent\([^)]*\)[^;]*\.catch\(/);
  });
});
