import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

// Package E: Vercel Speed Insights (field LCP, CLS, INP, TTFB) mounts on public club layouts only. Every club
// template gets it regardless of the paid telemetry add-on; admin and the shared root layouts never load it.

const ROOT = process.cwd();
const CLUB_LAYOUT = "app/%5Fclubs/[slug]/layout.tsx";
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

  it("the club layout imports SpeedInsights from the Next entry and renders it", () => {
    expect(layout).toContain('import { SpeedInsights } from "@vercel/speed-insights/next";');
    expect(layout).toMatch(/<SpeedInsights beforeSend=\{stripSpeedInsightsUrl\} \/>/);
  });

  it("strips query and hash before Speed Insights sends the URL", () => {
    expect(layout).toContain('import { stripSpeedInsightsUrl } from "@/lib/club-speed-insights";');
    expect(importsSpeedInsights("lib/club-speed-insights.ts")).toBe(false);
  });

  it("renders SpeedInsights once, from a module-scope helper that ignores the telemetry add-on", () => {
    expect(layout.match(/<SpeedInsights\b/g)).toHaveLength(1);
    const helper = layout.match(/\nfunction withSpeedInsights\(content: React\.ReactNode\) \{[\s\S]*?\n\}\n/)?.[0];
    expect(helper).toBeDefined();
    expect(helper).toContain("<SpeedInsights beforeSend={stripSpeedInsightsUrl} />");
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
    expect([...walk("app/admin"), ...walk("components/admin")].filter(importsSpeedInsights)).toEqual([]);
  });

  it("the club layout is the only file in app/, components/, or lib/ that imports @vercel/speed-insights", () => {
    const files = [...walk("app"), ...walk("components"), ...walk("lib")];
    expect(files).toContain(CLUB_LAYOUT);
    expect(files).toContain("components/admin/AdminAccountMenu.tsx");
    expect(files.filter(importsSpeedInsights)).toEqual([CLUB_LAYOUT]);
  });

  it("the root layout and the unscoped public layout do not import @vercel/speed-insights", () => {
    expect(importsSpeedInsights("app/layout.tsx")).toBe(false);
    expect(importsSpeedInsights("app/(public)/layout.tsx")).toBe(false);
  });

  it("the club layout is the only layout that imports @vercel/speed-insights", () => {
    const layouts = walk("app").filter((file) => file.endsWith("/layout.tsx"));
    expect(layouts).toContain("app/layout.tsx");
    expect(layouts).toContain(CLUB_LAYOUT);
    expect(layouts.filter(importsSpeedInsights)).toEqual([CLUB_LAYOUT]);
  });
});
