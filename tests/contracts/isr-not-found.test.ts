import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// On Next 15.5 an ISR route that calls unstable_noStore() (or any dynamic API) during render fails with
// DYNAMIC_SERVER_USAGE and returns HTTP 500, even for a normal 200 render. So these pages use plain notFound():
// a confirmed miss is a real 404 (cacheable for the revalidate window). Deliberately no mock of next/cache.
// Live check: scripts/check-isr-not-found.mjs.
const source = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");
const CLUBS = "app/%5Fclubs/[slug]";

describe("dynamic-segment pages validate shape first and use plain notFound()", () => {
  const pages: Array<[string, string, string]> = [
    ["news/[articleSlug]/page.tsx", "isNewsSlug(articleSlug)", "getClubContextBySlug("],
    ["programs/[programSlug]/page.tsx", "PROGRAM_SLUG.test(programSlug)", "getClubContextBySlug("],
    ["schedule/[fixtureId]/page.tsx", "isUuid(fixtureId)", "getClubContextBySlug("],
    ["roster/[playerId]/page.tsx", "isUuid(playerId)", "<PublicPlayerPage"],
  ];

  it.each(pages)("%s", (file, check, lookup) => {
    const page = source(`${CLUBS}/${file}`);
    expect(page).toContain('import { notFound } from "next/navigation";');
    expect(page).toMatch(/\bnotFound\(\)/);
    expect(page).not.toMatch(/uncached-not-found|uncachedNotFound/);
    expect(page).not.toMatch(/unstable_noStore|\bnoStore\b/);
    expect(page.indexOf(check)).toBeGreaterThan(-1);
    expect(page.indexOf(check)).toBeLessThan(page.indexOf("notFound();"));
    expect(page.indexOf("notFound();")).toBeLessThan(page.indexOf(lookup));
  });

  it("[...revamp] uses plain notFound() for a missing destination", () => {
    const page = source(`${CLUBS}/[...revamp]/page.tsx`);
    expect(page).toContain("if (!id) notFound();");
    expect(page).not.toMatch(/uncached-not-found|uncachedNotFound|unstable_noStore|\bnoStore\b/);
  });

  it("the noStore helper is gone", () => {
    expect(existsSync(resolve(process.cwd(), "lib/uncached-not-found.ts"))).toBe(false);
  });
});
