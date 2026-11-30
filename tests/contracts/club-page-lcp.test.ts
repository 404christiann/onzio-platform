import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { defaultCinematicHomepageContent, type CinematicHomepageContent } from "@/lib/cinematic-homepage-content";
import { EMPTY_HOMEPAGE_HERO_CONTENT } from "@/lib/homepage-content";
import { DIVERSE_CITY_HERO_VIDEO } from "@/lib/bunny-video";

const club = { id: "00000000-0000-4000-8000-000000000001", slug: "rose-city", name: "Rose City FC", storeEnabled: true, presentationTemplateKey: "cinematic@2" };
const state = vi.hoisted(() => ({ content: null as unknown as CinematicHomepageContent }));
vi.mock("@/components/ClubContextProvider", () => ({ useClubContext: () => club }));
vi.mock("@/components/ClubBrandingProvider", () => ({ useClubBranding: () => ({ clubLogoUrl: "/crest.png" }) }));
vi.mock("@/components/cinematic/CinematicContent", () => ({ useCinematicContent: () => ({ content: state.content, loading: false }) }));
vi.mock("@/lib/queries", () => ({
  fetchHomepageContent: vi.fn(), fetchSchedule: vi.fn(), fetchShopKitContent: vi.fn(), fetchSiteSponsorLogos: vi.fn(), fetchHomepageHeroContent: vi.fn(),
  fetchSiteSocialLinks: () => Promise.resolve([]),
}));
vi.mock("@/lib/cinematic-identity", () => ({ fetchClubIdentity: vi.fn() }));
import CinematicHome from "@/components/cinematic/CinematicHome";
import CinematicFooter from "@/components/cinematic/CinematicFooter";
import CinematicPhotos from "@/components/cinematic/CinematicPhotos";
import { CinematicReplay } from "@/components/cinematic/CinematicMatchResult";
import type { Fixture } from "@/lib/data";
import AcademyHero from "@/components/sites/diverse-city/Hero";
import { ACADEMY_HERO_FRAME } from "@/components/sites/diverse-city/LoadingSkeleton";

const imgFor = (html: string, src: string) => html.match(new RegExp(`<img[^>]*src="${src.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}"[^>]*>`))?.[0] ?? "";

describe("Rose City home: the raffle artwork is the mobile LCP image", () => {
  const html = () => {
    const value = defaultCinematicHomepageContent();
    value.raffle = { assetId: null, url: "/raffle.webp", alt: "Raffle", width: 2264, height: 3000 };
    value.ticket = { assetId: null, url: "/ticket.webp", alt: "Ticket", visible: true, width: 1200, height: 800 };
    state.content = value;
    return renderToStaticMarkup(createElement(CinematicHome, { initialHeroContent: null }));
  };

  it("loads the raffle eagerly, keeping its stored size, at high priority only on mobile where it is the LCP", () => {
    const page = html();
    const raffle = imgFor(page, "/raffle.webp");
    expect(raffle).not.toBe("");
    expect(raffle).toContain('loading="eager"');
    expect(raffle).not.toContain('loading="lazy"');
    expect(raffle).toContain('width="2264"');
    expect(raffle).toContain('height="3000"');
    // High priority on the img itself would also apply on desktop, where the raffle is not the LCP.
    expect(raffle.toLowerCase()).not.toContain("fetchpriority");
    const preloads = page.match(/<link(?=[^>]*\srel="preload")(?=[^>]*\shref="\/raffle\.webp")[^>]*>/g) ?? [];
    expect(preloads).toHaveLength(1);
    const rafflePreload = preloads[0] ?? "";
    expect(rafflePreload.toLowerCase()).toContain('fetchpriority="high"');
    expect(rafflePreload).toContain('media="(max-width: 767px)"');
  });

  it("leaves the later ticket artwork lazy and at normal priority", () => {
    const ticket = imgFor(html(), "/ticket.webp");
    expect(ticket).toContain('loading="lazy"');
    expect(ticket).not.toContain("fetchpriority");
  });
});

describe("Rose City below-the-fold images are not hoisted as image preloads", () => {
  // React hoists <link rel="preload" as="image"> for every non-lazy <img> in server HTML.
  const imagePreloadTargets = (html: string) =>
    (html.match(/<link\b[^>]*>/gi) ?? [])
      .filter(tag => /\srel=["']?preload\b/i.test(tag))
      .filter(tag => /\sas=["']?image\b/i.test(tag) || /\simagesrcset=/i.test(tag) || /\shref=["']?[^"'\s>]+\.(?:png|jpe?g|webp|avif|gif|svg)\b/i.test(tag))
      .flatMap(tag => [tag.match(/\shref=["']?([^"'\s>]+)/i)?.[1], ...(tag.match(/\simagesrcset=["']([^"']+)["']/i)?.[1]?.split(",").map(part => part.trim().split(/\s+/)[0]) ?? [])])
      .filter((target): target is string => Boolean(target));

  it("keeps the first slide, footer logo, Onzio wordmark and YouTube logo lazy, leaving only the crest", () => {
    const value = defaultCinematicHomepageContent();
    value.footerLogo = { assetId: "asset", url: "https://cdn.test/rcfc.webp", alt: "RCFC" };
    state.content = value;
    const fixture: Fixture = {
      date: "2027-03-20", time: "19:45", opponent: "Ocelot FC", opponentShortName: "OCFC", opponentLogoUrl: "/ocelot.png",
      competition: "UPSL Premier Regular Season", home: true, venue: "Robinson Stadium",
      roseCityScore: 1, opponentScore: 0, scorers: [],
    };
    const html = [
      renderToStaticMarkup(createElement(CinematicFooter)),
      renderToStaticMarkup(createElement(CinematicPhotos, { photos: [{ id: "p1", url: "/p1.webp", alt: "One" }, { id: "p2", url: "/p2.webp", alt: "Two" }] })),
      renderToStaticMarkup(createElement(CinematicReplay, { fixture, clubLabel: "RCFC", crestUrl: "/crest.png" })),
    ].join("");
    const lazySrcs = ["/p1.webp", "https://cdn.test/rcfc.webp", "/images/onzio/onzio-wordmark-white.png", "/rose-city/icons/watch-on-youtube-white.png"];
    for (const src of lazySrcs) expect(imgFor(html, src), `${src} <img> rendered`).not.toBe("");
    const preloaded = imagePreloadTargets(html);
    for (const src of lazySrcs) expect(preloaded, `${src} must not be preloaded`).not.toContain(src);
    // This render's allowlist is only the replay crest (same URL as the eager header crest) because it does not
    // include the raffle, the hero poster, or the header partner. Those stay intentionally eager on the full home
    // page and are out of scope for this assertion.
    expect(preloaded, "replay crest must still hoist").toContain("/crest.png");
    expect([...new Set(preloaded)].filter(src => src !== "/crest.png")).toEqual([]);
  });
});

describe("Rose City header and footer crests reserve their box", () => {
  it("sizes the header crest and the footer brand images", () => {
    const nav = readFileSync("components/cinematic/CinematicNav.tsx", "utf8");
    const footer = readFileSync("components/cinematic/CinematicFooter.tsx", "utf8");
    expect(nav).toContain("<NativeImage src={clubLogoUrl} alt={`${club.name} crest`} width={72} height={72} />");
    expect(footer).toContain("<NativeImage src={clubLogoUrl} alt={`${club.name} crest`} width={52} height={52} />");
    expect(footer).toContain("width={footerLogo.width ?? undefined} height={footerLogo.height ?? undefined}");
  });
});

describe("Diverse City home: the hero is in the first HTML and reserves its height", () => {
  const homeSource = readFileSync("components/sites/diverse-city/HomePage.tsx", "utf8");

  it("server-renders the hero (no ssr: false on its dynamic import)", () => {
    const heroImport = homeSource.match(/const Hero = nextDynamic\(\(\) => import\("\.\/Hero"\)[^\n]*/)?.[0];
    expect(heroImport).toBeDefined();
    expect(heroImport).not.toContain("ssr: false");
  });

  it("puts any hero loading fallback in the hero's in-flow frame, not only a fixed overlay", () => {
    for (const cls of ["h-[100svh]", "min-h-[600px]", "max-h-[720px]"]) expect(ACADEMY_HERO_FRAME).toContain(cls);
    expect(ACADEMY_HERO_FRAME).not.toMatch(/\b(fixed|absolute)\b/);
    expect(homeSource).toContain('if (section === "hero") return <div className={ACADEMY_HERO_FRAME}><AcademyHeroLoadingSkeleton clubName={club.name} /></div>;');
    // Hero's own client-fetch path (no server content) holds the same frame.
    const pending = renderToStaticMarkup(createElement(AcademyHero, { initialContent: null }));
    expect(pending.startsWith(`<div class="${ACADEMY_HERO_FRAME}">`)).toBe(true);
  });

  it("renders the poster on the server at high priority inside the reserved frame, and preloads it", () => {
    const html = renderToStaticMarkup(createElement(AcademyHero, { initialContent: EMPTY_HOMEPAGE_HERO_CONTENT }));
    // renderToStaticMarkup may hoist a preload <link> before the section, and can leave fetchPriority camelCased.
    expect(html).toContain(`<section class="relative ${ACADEMY_HERO_FRAME}`);
    const poster = imgFor(html, DIVERSE_CITY_HERO_VIDEO.posterSrc);
    expect(poster.toLowerCase()).toContain('fetchpriority="high"');
    expect(poster).not.toContain('loading="lazy"');
    expect(homeSource).toContain('preload(DIVERSE_CITY_HERO_VIDEO.posterSrc, { as: "image", fetchPriority: "high" });');
  });
});
