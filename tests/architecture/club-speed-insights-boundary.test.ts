import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

// Package E: Vercel Speed Insights (field LCP, CLS, INP, TTFB) mounts on public club layouts only. Every club
// template gets it regardless of the paid telemetry add-on; admin and the shared root layouts never load it.
// The server layout renders a client wrapper with no props: beforeSend is a function and cannot cross the
// server/client boundary, so the wrapper binds it on the client.

const ROOT = process.cwd();
const CLUB_LAYOUT = "app/%5Fclubs/[slug]/layout.tsx";
const WRAPPER = "components/sites/ClubSpeedInsights.tsx";
const SOURCE_EXTENSIONS = [".ts", ".tsx", ".js", ".jsx", ".mjs"];
const SPEED_INSIGHTS_IMPORT =
  /(?:from\s+|import\(\s*|require\(\s*|import\s+)["']@vercel\/speed-insights(?:\/[^"']*)?["']/;

function walk(dir: string): string[] {
  return readdirSync(resolve(ROOT, dir)).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(resolve(ROOT, path)).isDirectory()) return walk(path);
    return SOURCE_EXTENSIONS.some((ext) => path.endsWith(ext)) ? [path] : [];
  });
}

const read = (file: string) => readFileSync(resolve(ROOT, file), "utf8");
const importsSpeedInsights = (file: string) => SPEED_INSIGHTS_IMPORT.test(read(file));

describe("club Speed Insights boundary", () => {
  const layout = read(CLUB_LAYOUT);
  const wrapper = read(WRAPPER);

  it("the client wrapper imports SpeedInsights from the Next entry and binds the URL scrubber", () => {
    expect(wrapper).toMatch(/^["']use client["'];?\s*\n/);
    expect(wrapper).toContain('import { SpeedInsights } from "@vercel/speed-insights/next";');
    expect(wrapper).toContain('import { stripSpeedInsightsUrl } from "@/lib/club-speed-insights";');
    expect(wrapper.match(/<SpeedInsights\b/g)).toHaveLength(1);
    expect(wrapper).toContain("<SpeedInsights beforeSend={stripSpeedInsightsUrl} {...(tokenRoute ? { route: tokenRoute } : {})} />");
  });

  it("the club layout renders the wrapper with no props and never touches the package or the scrubber", () => {
    expect(layout).toContain('import { ClubSpeedInsights } from "@/components/sites/ClubSpeedInsights";');
    expect(layout.match(/<ClubSpeedInsights\b[^>]*>/g)).toEqual(["<ClubSpeedInsights />"]);
    expect(layout).not.toContain("beforeSend=");
    expect(layout).not.toMatch(/<SpeedInsights\b/);
    expect(importsSpeedInsights(CLUB_LAYOUT)).toBe(false);
    expect(layout).not.toContain("stripSpeedInsightsUrl");
  });

  it("the URL scrubber does not import the package", () => {
    expect(importsSpeedInsights("lib/club-speed-insights.ts")).toBe(false);
  });

  it("renders the wrapper once, from a module-scope helper that ignores the telemetry add-on", () => {
    const helper = layout.match(/\nfunction withSpeedInsights\(content: React\.ReactNode\) \{[\s\S]*?\n\}\n/)?.[0];
    expect(helper).toBeDefined();
    expect(helper).toContain("<ClubSpeedInsights />");
    expect(helper).not.toMatch(/telemetry|Telemetry/);
    expect(helper).not.toContain("Suspense");
  });

  it("wraps every club template branch (cinematic@2, diverse-city, default) with the helper", () => {
    const body = layout.slice(layout.indexOf("export default async function TenantLayout"));
    const cinematicStart = body.indexOf('if (club.presentationTemplateKey === "cinematic@2")');
    const academyStart = body.indexOf('if (codeSiteFor(club) === "diverse-city")');
    expect(cinematicStart).toBeGreaterThan(-1);
    expect(academyStart).toBeGreaterThan(cinematicStart);
    const branches = [body.slice(cinematicStart, academyStart), body.slice(academyStart)];
    const defaultStart = branches[1].indexOf("\n  return (");
    expect(defaultStart).toBeGreaterThan(-1);
    branches.push(branches[1].slice(defaultStart));
    branches[1] = branches[1].slice(0, defaultStart);
    for (const branch of branches) expect(branch.match(/withSpeedInsights\(/g)).toHaveLength(1);
    // Never nested inside the gated telemetry helper.
    expect(layout).not.toMatch(/withTelemetry\([^;]*withSpeedInsights\(/);
  });

  it("no admin file imports @vercel/speed-insights", () => {
    const adminComponents = walk("components/admin");
    expect(adminComponents.length).toBeGreaterThan(0);
    expect([...walk("app/admin"), ...adminComponents].filter(importsSpeedInsights)).toEqual([]);
  });

  it("the client wrapper is the only file in app/, components/, or lib/ that imports @vercel/speed-insights", () => {
    const files = [...walk("app"), ...walk("components"), ...walk("lib")];
    expect(files).toContain(CLUB_LAYOUT);
    expect(files).toContain(WRAPPER);
    expect(files.some((file) => file.startsWith("components/admin/"))).toBe(true);
    expect(files.filter(importsSpeedInsights)).toEqual([WRAPPER]);
  });

  it("the root layout and the unscoped public layout do not import @vercel/speed-insights", () => {
    expect(importsSpeedInsights("app/layout.tsx")).toBe(false);
    expect(importsSpeedInsights("app/(public)/layout.tsx")).toBe(false);
  });

  it("no layout imports @vercel/speed-insights", () => {
    const layouts = walk("app").filter((file) => file.endsWith("/layout.tsx"));
    expect(layouts).toContain("app/layout.tsx");
    expect(layouts).toContain(CLUB_LAYOUT);
    expect(layouts.filter(importsSpeedInsights)).toEqual([]);
  });
});
