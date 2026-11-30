import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "../..");
const ROUTES = [
  "shop",
  "about-editor",
  "contact-editor",
  "tickets-editor",
  "tryouts-page",
  "programs-page",
  "programs-directory",
  "cinematic-news",
  "cinematic-contact",
  "cinematic-partners",
  "cinematic-policies",
  "cinematic-injury-report",
  "club-time-zone",
  "media/finalize",
  "registrations",
].map((name) => `app/api/admin/${name}/route.ts`);

describe("admin routes that change public club pages revalidate the club cache", () => {
  it.each(ROUTES)("%s imports and calls revalidateClub", (path) => {
    expect(existsSync(resolve(root, path))).toBe(true);
    const source = readFileSync(resolve(root, path), "utf8");
    expect(source).toMatch(/import[^;]*\brevalidateClub\b[^;]*from\s+["']@\/lib\/revalidate-club["']/);
    expect(source).toMatch(/\brevalidateClub\(/);
  });
});

describe("Rose City schedule cache", () => {
  it("reads the time zone outside the cached loader", () => {
    const source = readFileSync(resolve(root, "components/sites/rose-city/RoseCitySchedulePage.tsx"), "utf8");
    const start = source.indexOf("cachedPublicClubRead(");
    const end = source.indexOf("}).then(", start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    expect(source.slice(start, end)).not.toContain("readPublicClubTimeZone");
    expect(source).toContain("readPublicClubTimeZone(club.id)");
  });
});
