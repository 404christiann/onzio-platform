import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => [] as string[]);
vi.mock("next/cache", () => ({ unstable_noStore: () => void calls.push("noStore") }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    calls.push("notFound");
    throw new Error("NEXT_NOT_FOUND");
  },
}));

const { uncachedNotFound } = await import("@/lib/uncached-not-found");

beforeEach(() => {
  calls.length = 0;
});

describe("uncachedNotFound", () => {
  it("opts out of the Full Route Cache before raising notFound", () => {
    expect(() => uncachedNotFound()).toThrow("NEXT_NOT_FOUND");
    expect(calls).toEqual(["noStore", "notFound"]);
  });
});

const source = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");
const CLUBS = "app/%5Fclubs/[slug]";

describe("dynamic-segment pages validate shape first and never cache a 404", () => {
  const pages: Array<[string, string, string]> = [
    ["news/[articleSlug]/page.tsx", "isNewsSlug(articleSlug)", "getClubContextBySlug("],
    ["programs/[programSlug]/page.tsx", "PROGRAM_SLUG.test(programSlug)", "getClubContextBySlug("],
    ["schedule/[fixtureId]/page.tsx", "isUuid(fixtureId)", "getClubContextBySlug("],
    ["roster/[playerId]/page.tsx", "isUuid(playerId)", "<PublicPlayerPage"],
  ];

  it.each(pages)("%s", (file, check, lookup) => {
    const page = source(`${CLUBS}/${file}`);
    expect(page).toContain("uncachedNotFound");
    expect(page).not.toMatch(/\bnotFound\(\)/);
    expect(page.indexOf(check)).toBeGreaterThan(-1);
    expect(page.indexOf(check)).toBeLessThan(page.indexOf(lookup));
  });

  it("[...revamp] uses uncachedNotFound for a missing destination", () => {
    const page = source(`${CLUBS}/[...revamp]/page.tsx`);
    expect(page).toContain("if (!id) uncachedNotFound();");
    expect(page).not.toMatch(/\bnotFound\(\)/);
  });
});
