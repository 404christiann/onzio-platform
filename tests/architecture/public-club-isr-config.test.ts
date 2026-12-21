import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// Pins the public club ISR configuration so a refactor cannot silently turn pages dynamic or prebuild clubs.
const source = (path: string) => readFileSync(resolve(process.cwd(), "app/%5Fclubs/[slug]", path), "utf8");
const EMPTY_STATIC_PARAMS = /export async function generateStaticParams\(\)\s*\{\s*return \[\];\s*\}/;

describe("club layout ISR", () => {
  const layout = source("layout.tsx");

  it("revalidates every 300 seconds", () => {
    expect(layout).toContain("export const revalidate = 300;");
  });

  it("prebuilds nothing and keeps dynamicParams at its default", () => {
    expect(layout).toMatch(EMPTY_STATIC_PARAMS);
    expect(layout).not.toMatch(/export const dynamicParams/);
    expect(layout).not.toMatch(/dynamicParams\s*=\s*false/);
    expect(layout).not.toMatch(/export const dynamic\b/);
  });
});

describe("nested dynamic pages are on-demand ISR", () => {
  it.each([
    "news/[articleSlug]/page.tsx",
    "programs/[programSlug]/page.tsx",
  ])("%s exports generateStaticParams returning []", (file) => {
    const page = source(file);
    expect(page).toMatch(EMPTY_STATIC_PARAMS);
    expect(page).not.toMatch(/dynamicParams\s*=\s*false/);
  });
});

describe("per-visitor routes stay dynamic", () => {
  it.each([
    "register/[formSlug]/page.tsx",
    "register/[formSlug]/confirmation/page.tsx",
    "schedule/[fixtureId]/page.tsx",
    "roster/[playerId]/page.tsx",
    "r/[sponsor]/route.ts",
    "waiver/[token]/page.tsx",
    "signup/[formSlug]/page.tsx",
    "signup/status/[token]/page.tsx",
  ])("%s keeps force-dynamic and gains no static params", (file) => {
    const route = source(file);
    expect(route).toContain('export const dynamic = "force-dynamic";');
    expect(route).not.toMatch(/generateStaticParams/);
    expect(route).not.toMatch(/export const revalidate\s*=\s*300/);
  });

  it("club-logo stays a no-store route", () => {
    const route = source("club-logo/route.ts");
    expect(route).toMatch(/no-store/);
    expect(route).not.toMatch(/generateStaticParams/);
    expect(route).not.toMatch(/export const revalidate\s*=\s*300/);
  });
});
