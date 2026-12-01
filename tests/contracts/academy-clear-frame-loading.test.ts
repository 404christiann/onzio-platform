import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { fetchClubBranding } from "@/lib/queries";
import { academyLoadingRoute } from "@/components/sites/diverse-city/routes";

vi.mock("@/lib/supabase", () => ({ supabase: {} }));

const loadingSource = readFileSync(resolve(process.cwd(), "components/sites/diverse-city/LoadingSkeleton.tsx"), "utf8");
const routeSource = readFileSync(resolve(process.cwd(), "components/sites/diverse-city/RouteLoadingSkeleton.tsx"), "utf8");
const layoutSource = readFileSync(resolve(process.cwd(), "app/%5Fclubs/[slug]/layout.tsx"), "utf8");
const navSource = readFileSync(resolve(process.cwd(), "components/sites/diverse-city/Nav.tsx"), "utf8");
const shellSource = readFileSync(resolve(process.cwd(), "components/sites/diverse-city/Shell.tsx"), "utf8");

/** Every <Suspense>…</Suspense> block in a source file (the boundaries here are never nested). */
const suspenseBlocks = (source: string) => source.match(/<Suspense\b[\s\S]*?<\/Suspense>/g) ?? [];

describe("academy Header Stays loading", () => {
  it("uses the roster-inspired centered loader without placeholder geometry", () => {
    expect(loadingSource).toContain('aria-busy="true"');
    expect(loadingSource).toContain('role="status"');
    expect(loadingSource).toContain("items-center justify-center bg-white");
    expect(loadingSource).toContain("motion-safe:animate-spin");
    expect(loadingSource).toContain("min-h-[100svh] pt-24 sm:pt-28");
    expect(loadingSource).toContain("Loading squad…");
    expect(loadingSource).not.toContain("DIVERSE_CITY_HERO_VIDEO.posterSrc");
    expect(loadingSource).not.toContain("grid-cols-2");
  });

  it("keeps the real header mounted while branding is pending", () => {
    // The branding fallback is the header alone: no page loader and no second <main> beside the real page.
    const fallback = routeSource.slice(routeSource.indexOf("export default function AcademyHeaderLoading"));
    expect(fallback).toContain("<ClubBrandingProvider>");
    expect(fallback).toContain("<Nav loadingAppearance />");
    expect(fallback).not.toContain("<main");
    expect(fallback).not.toContain("AcademyPageFrame");
    expect(routeSource).toContain("<AcademyPageLoadingSurface label={labels[route]} />");
    expect(shellSource).toContain("{chrome && (header ?? <Nav />)}");
    expect(shellSource).toContain("{chrome && (footer ?? <Footer />)}");
    expect(layoutSource).toContain("<Suspense fallback={<AcademyHeaderLoading />}>");
    expect(layoutSource).toContain("<AcademyBranding club={club}><AcademyNav /></AcademyBranding>");
    expect(layoutSource).toContain("<AcademyBranding club={club}><AcademyFooter /></AcademyBranding>");
    expect(layoutSource).toContain("<AcademyShell header={header} footer={footer}>{children}</AcademyShell>");
  });

  // A boundary above the page lets the shell finish first, so notFound() in a news article or program page answered
  // HTTP 200 and was cached. Only the header and footer wait on branding. Live proof: scripts/check-isr-followups.mjs.
  it("keeps the page outside every Suspense boundary", () => {
    const boundaries = suspenseBlocks(layoutSource);
    expect(boundaries).toHaveLength(2);
    for (const boundary of boundaries) {
      expect(boundary).toContain("<AcademyBranding club={club}>");
      expect(boundary).not.toContain("children");
      expect(boundary).not.toContain("AcademyShell");
    }
    // The async branding component wraps only what it is given (the header or the footer), never the shell.
    const branding = layoutSource.slice(
      layoutSource.indexOf("async function AcademyBranding"),
      layoutSource.indexOf("export default async function TenantLayout"),
    );
    expect(branding).toContain("<ClubBrandingProvider initialBranding={branding}>{children}</ClubBrandingProvider>");
    expect(branding).not.toMatch(/<AcademyShell\b/);
    // The page sits directly in <main>, for public and preview renders alike.
    expect(shellSource).toContain("<main>{children}</main>");
    expect(shellSource).not.toContain("Suspense");
    expect(shellSource).not.toContain("AcademyRoutePageLoading");
  });

  it("keeps the academy route skeleton free of template switching", () => {
    expect(routeSource).not.toContain("presentationTemplateKey");
  });

  it("keeps the academy mobile menu scrollable while the homepage is covered", () => {
    expect(navSource).toContain("useAcademyPageScrollLock(menuOpen)");
    expect(navSource).toContain("overflow-y-auto overscroll-contain bg-white");
    expect(navSource).toContain("flex min-h-full flex-col justify-center px-8 pb-16");
    expect(navSource).toContain("aria-expanded={menuOpen}");
  });

  it("recognizes the program detail route without showing its old geometric frame", () => {
    expect(academyLoadingRoute("/programs/upsl-mens-teams")).toBe("program-detail");
    expect(academyLoadingRoute("/_clubs/diverse-city/programs/upsl-mens-teams")).toBe("program-detail");
    expect(academyLoadingRoute("/programs")).toBe("programs");
    expect(academyLoadingRoute("/shop")).toBe("shop");
    expect(academyLoadingRoute("/")).toBe("home");
    expect(routeSource).toContain('"program-detail": "Loading program…"');
  });

  it("maps every academy navigation surface to its loading label", () => {
    expect([
      ["/", "home"],
      ["/club/about", "about"],
      ["/club/logo", "logo"],
      ["/roster", "roster"],
      ["/schedule", "schedule"],
      ["/programs", "programs"],
      ["/programs/upsl-mens-teams", "program-detail"],
      ["/tryouts", "navy"],
      ["/contact", "navy"],
      ["/sponsors", "navy"],
      ["/shop", "shop"],
      ["/register/fall-2026", "registration"],
      ["/register/fall-2026/confirmation", "registration"],
    ].map(([path]) => academyLoadingRoute(path))).toEqual([
      "home", "about", "logo", "roster", "schedule", "programs", "program-detail",
      "navy", "navy", "navy", "shop", "registration", "registration",
    ]);
    expect(academyLoadingRoute("/stats")).toBe("simple");
  });

  it("uses the same quiet loading treatment for client reads", () => {
    const read = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");
    expect(read("components/sites/diverse-city/AcademyShopPage.tsx")).toContain("<AcademyInteriorLoadingSkeleton shop />");
    expect(read("components/sites/diverse-city/AcademyRosterPage.tsx")).toContain(
      "loading && <AcademyRosterLoadingSkeleton />",
    );
    expect(read("components/sites/diverse-city/AcademySchedulePage.tsx")).toContain(
      "loading && <AcademyScheduleLoadingSkeleton />",
    );
    expect(loadingSource).toContain("Loading club store…");
    expect(loadingSource).toContain("Loading next match…");
    expect(loadingSource).toContain("Loading club story…");
    expect(loadingSource).not.toContain("rounded-[5px] bg-[#c8deea]");
  });

  it("reveals the homepage over a loaded poster while the video buffers", () => {
    const heroSource = readFileSync(resolve(process.cwd(), "components/sites/diverse-city/Hero.tsx"), "utf8");
    const homeSource = readFileSync(resolve(process.cwd(), "components/sites/diverse-city/HomePage.tsx"), "utf8");
    const videoSource = readFileSync(resolve(process.cwd(), "components/ResilientBunnyVideo.tsx"), "utf8");
    expect(heroSource).toContain("showPosterUntilPlaying");
    expect(heroSource).toContain("deferVideo");
    expect(heroSource).toContain("onVisualReady={() => onAcademyMediaReady?.()}");
    // First paint must not put the full-page academy loader over the poster.
    // The next/dynamic loading fallback is what streamed as a white
    // `fixed inset-0 z-40` cover in the #272 prod HTML (visible slot B:1)
    // while the poster sat in hidden S:1.
    expect(heroSource).not.toContain("<AcademyHeroLoadingSkeleton clubName={club.name} />");
    expect(homeSource).not.toMatch(
      /nextDynamic\(\(\) => import\("\.\/Hero"\),\s*\{\s*loading:\s*\(\)\s*=>\s*<Loading section="hero" \/>\s*\}\)/,
    );
    // Nothing below the hero, and none of the hero copy, waits on the media (behavior: resilient-bunny-video-catch-up).
    expect(homeSource).toContain("<div data-academy-home-content=\"\">");
    // Any JSX form: boolean `inert`, `inert=""`, `inert={…}`, bare `aria-hidden`, `aria-hidden="true"`, `aria-hidden={…}`.
    for (const source of [homeSource, heroSource]) {
      expect(source).not.toMatch(/(?<![\w-])inert(?![\w-])/);
      expect(source).not.toMatch(/(?<![\w-])aria-hidden(?![\w-])/);
    }
    expect(heroSource).not.toContain("invisible");
    expect(videoSource).toContain("showPosterUntilPlaying ? undefined : markVisualReady");
    expect(videoSource).toContain("setPlaying(true);");
    expect(videoSource).toContain("onLoad={markVisualReady}");
    expect(videoSource).toContain("10_000");
    expect(videoSource).toContain('preload={deferring ? "none" : "auto"}');
    // Any stall cover is on the video layer (absolute, inside the hero frame),
    // not a full-viewport page overlay. The poster node stays in the tree under it.
    expect(loadingSource).toMatch(/<div data-academy-hero-media-loading="" className="absolute inset-0">/);
    expect(heroSource).toMatch(/stage === "stalled"\s*\?\s*<AcademyHeroMediaLoading clubName=\{club\.name\} \/>/);
    expect(videoSource).not.toContain("fixed inset-0 z-40");
    expect(heroSource).not.toContain("fixed inset-0 z-40");
    expect(homeSource).not.toContain("fixed inset-0 z-40");
    expect(loadingSource).toContain('"Loading " + clubName + "…"');
    expect(loadingSource).toContain("data-academy-page-loading");
    expect(loadingSource).toContain("data-academy-hero-loading");
    expect(loadingSource).toContain("useAcademyPageScrollLock(true)");
  });

  it("resolves the first-paint crest through the supplied tenant-scoped server client", async () => {
    const clubId = "11111111-1111-4111-8111-111111111111";
    const calls: Array<[string, string]> = [];
    const scopedClient = {
      from(table: string) {
        expect(table).toBe("site_branding");
        return {
          select() {
            return {
              eq(column: string, value: string) {
                calls.push([column, value]);
                return {
                  async limit() {
                    return { data: [{
                      club_id: clubId,
                      club_logo_path: "/tenant-crest.webp",
                      club_logo_asset_id: null,
                      inverse_logo_path: "",
                      inverse_logo_asset_id: null,
                      footer_tagline: "Club first",
                    }], error: null };
                  },
                };
              },
            };
          },
        };
      },
    } as unknown as typeof import("@/lib/supabase").supabase;

    const branding = await fetchClubBranding(clubId, scopedClient);
    expect(calls).toEqual([["club_id", clubId]]);
    expect(branding.logoPath).toBe("/tenant-crest.webp");
    expect(branding.footerTagline).toBe("Club first");
  });
});
