/** @vitest-environment jsdom */
import { act, createElement, type ComponentType, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EMPTY_HOMEPAGE_HERO_CONTENT } from "@/lib/homepage-content";
import { DIVERSE_CITY_HERO_VIDEO } from "@/lib/bunny-video";
import type { DBHomepageHeroContent } from "@/lib/db-types";

const club = { id: "00000000-0000-4000-8000-000000000002", slug: "diverse-city", name: "Diverse City FC", storeEnabled: true, presentationTemplateKey: "academy@1" };
vi.mock("@/components/ClubContextProvider", () => ({ useClubContext: () => club }));
vi.mock("@/lib/queries", () => ({ fetchHomepageHeroContent: vi.fn(() => new Promise(() => undefined)) }));
vi.mock("next/link", () => ({ default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => createElement("a", { href, ...rest }, children) }));
// HomePage loads every section through next/dynamic. Resolve each loader up front so the real Hero (and a marker for
// each below-hero section) renders synchronously; the sections themselves are stubbed.
const dynamicLoads = vi.hoisted(() => [] as Promise<unknown>[]);
vi.mock("next/dynamic", () => ({
  default: (loader: () => Promise<{ default: ComponentType<Record<string, unknown>> }>) => {
    let Loaded: ComponentType<Record<string, unknown>> | null = null;
    dynamicLoads.push(loader().then((loaded) => { Loaded = loaded.default; }));
    return (props: Record<string, unknown>) => (Loaded ? createElement(Loaded, props) : null);
  },
}));
const section = vi.hoisted(() => (name: string) => ({ default: () => `[section:${name}]` }));
vi.mock("@/components/AcademyHomeShopFeature", () => section("shop"));
vi.mock("@/components/AcademyNextMatch", () => section("match"));
vi.mock("@/components/DevelopingNextGeneration", () => section("story"));
vi.mock("@/components/PhotoSlideshow", () => section("photos"));
vi.mock("@/components/SponsorCarouselContainer", () => section("sponsors"));
vi.mock("@/components/LeagueStandingsContainer", () => section("standings"));
vi.mock("@/components/AcademyProgramsPathway", () => section("programs"));
vi.mock("@/components/BehindTheRose", () => section("video"));
import Hero from "@/components/sites/diverse-city/Hero";
import DiverseCityHomePage from "@/components/sites/diverse-city/HomePage";
import { fetchHomepageHeroContent } from "@/lib/queries";

const COVER = "Loading Diverse City FC…";
const POSTER = `img[src="${DIVERSE_CITY_HERO_VIDEO.posterSrc}"]`;

// jsdom loads no media and fires no load/playing events, so each test sets the element state the browser would
// already have reached before React hydrated: what the mount catch-up (or the 10s timeout) has to notice.
const restore: Array<() => void> = [];
const stub = (proto: object, key: string, descriptor: PropertyDescriptor) => {
  const original = Object.getOwnPropertyDescriptor(proto, key);
  Object.defineProperty(proto, key, { configurable: true, ...descriptor });
  restore.push(() => (original ? Object.defineProperty(proto, key, original) : delete (proto as Record<string, unknown>)[key]));
};
const media = (state: { paused: boolean; readyState: number; play: () => Promise<void>; posterComplete: boolean }) => {
  stub(HTMLMediaElement.prototype, "paused", { get: () => state.paused });
  stub(HTMLMediaElement.prototype, "readyState", { get: () => state.readyState });
  stub(HTMLMediaElement.prototype, "play", { value: state.play, writable: true });
  stub(HTMLImageElement.prototype, "complete", { get: () => state.posterComplete });
  // A complete poster decoded fine; naturalWidth 0 would read as a broken image and swap in the fallback.
  stub(HTMLImageElement.prototype, "naturalWidth", { get: () => (state.posterComplete ? 1600 : 0) });
};

let container: HTMLDivElement;
let root: Root;
const mount = async (element: ReturnType<typeof createElement>) => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root.render(element));
  // Let a rejected or resolved play() settle.
  await act(async () => { await Promise.resolve(); });
};
const renderHero = async (initialContent: DBHomepageHeroContent | null = EMPTY_HOMEPAGE_HERO_CONTENT) => {
  const onReady = vi.fn();
  await mount(createElement(Hero, { initialContent, onAcademyMediaReady: onReady }));
  return onReady;
};

/** Visible and operable: no element from here up to the container is inert, aria-hidden, or `invisible`. */
const expectUsable = (element: Element | null | undefined) => {
  expect(element).toBeTruthy();
  for (let node: Element | null = element!; node && node !== container; node = node.parentElement) {
    expect(node.hasAttribute("inert")).toBe(false);
    expect(node.getAttribute("aria-hidden")).not.toBe("true");
    expect(node.getAttribute("class") ?? "").not.toMatch(/(^|\s)invisible(\s|$)/);
  }
};
/** In the DOM, any `inert` attribute hides a subtree from input, and `aria-hidden` of "" or "true" from assistive tech. */
const hidesSubtree = (node: Element) => {
  const ariaHidden = node.getAttribute("aria-hidden");
  return node.hasAttribute("inert") || ariaHidden === "" || ariaHidden?.toLowerCase() === "true";
};
/** The element and every descendant are operable: none is inert or aria-hidden. */
const expectSubtreeOperable = (element: Element) => {
  const blocked = [element, ...element.querySelectorAll("*")].filter(hidesSubtree).map((node) => node.outerHTML.slice(0, 120));
  expect(blocked).toEqual([]);
};
const heroCopy = () => {
  const headline = container.querySelector("h1");
  const cta = [...container.querySelectorAll("a")].find((link) => link.textContent === "Next match");
  return { headline, cta };
};

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener: () => undefined, removeEventListener: () => undefined })) as unknown as typeof window.matchMedia;
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  while (restore.length) restore.pop()!();
  vi.useRealTimers();
});

describe("Diverse City hero: the loading cover clears when the media was ready before React mounted", () => {
  it("clears on a poster that finished loading before mount, with autoplay blocked (iOS Low Power Mode)", async () => {
    const play = vi.fn(() => Promise.reject(new DOMException("autoplay blocked", "NotAllowedError")));
    media({ paused: true, readyState: 0, play, posterComplete: true });
    const onReady = await renderHero();
    expect(play).toHaveBeenCalled();
    // Autoplay was denied: the video is gone and the poster stays.
    expect(container.querySelector("video")).toBeNull();
    expect(container.querySelector(POSTER)).not.toBeNull();
    expect(onReady).toHaveBeenCalledTimes(1);
    expect(container.textContent).not.toContain(COVER);
  });

  it("clears on a video already playing before mount, and drops the poster overlay", async () => {
    media({ paused: false, readyState: 4, play: () => Promise.resolve(), posterComplete: false });
    const onReady = await renderHero();
    expect(container.querySelector("video")).not.toBeNull();
    expect(onReady).toHaveBeenCalledTimes(1);
    expect(container.textContent).not.toContain(COVER);
    expect(container.querySelector(POSTER)).toBeNull();
  });

  it("clears after the 10s budget when neither the poster nor the video reports ready", async () => {
    vi.useFakeTimers();
    media({ paused: true, readyState: 0, play: () => new Promise<void>(() => undefined), posterComplete: false });
    const onReady = await renderHero();
    await act(async () => { vi.advanceTimersByTime(9_999); });
    expect(onReady).not.toHaveBeenCalled();
    expect(container.textContent).toContain(COVER);
    // Cover is on the video layer only: the poster stays in the tree under it.
    expect(container.querySelector(POSTER)).not.toBeNull();
    await act(async () => { vi.advanceTimersByTime(1); });
    expect(onReady).toHaveBeenCalledTimes(1);
    expect(container.textContent).not.toContain(COVER);
    // The timeout still falls back to the static poster.
    expect(container.querySelector("video")).toBeNull();
    expect(container.querySelector(POSTER)).not.toBeNull();
  });

  it("clears after the 10s budget when autoplay is denied and the poster request hangs", async () => {
    vi.useFakeTimers();
    const play = vi.fn(() => Promise.reject(new DOMException("autoplay blocked", "NotAllowedError")));
    media({ paused: true, readyState: 0, play, posterComplete: false });
    const onReady = await renderHero();
    expect(play).toHaveBeenCalled();
    // The denial already swapped the video for the poster, which never fires load or error.
    expect(container.querySelector("video")).toBeNull();
    expect(container.querySelector(POSTER)).not.toBeNull();
    await act(async () => { vi.advanceTimersByTime(9_999); });
    expect(onReady).not.toHaveBeenCalled();
    expect(container.textContent).not.toContain(COVER);
    // The poster has not painted, so the hero shows a non-blocking club-name fallback inside its own frame.
    const fallback = container.querySelector<HTMLElement>("[data-academy-hero-poster-fallback]");
    expect(fallback).not.toBeNull();
    expect(fallback!.textContent).toBe("Diverse City FC");
    expect(fallback!.className).toContain("bg-[#1E3653]");
    expect(fallback!.className.split(/\s+/)).toEqual(expect.arrayContaining(["absolute", "inset-0"]));
    expect(fallback!.className.split(/\s+/)).not.toContain("fixed");
    expect(fallback!.className).not.toContain("z-40");
    expect(fallback!.closest("section")).not.toBeNull();
    expect(container.querySelector(POSTER)).not.toBeNull();
    // The hero copy does not wait for the media: the real h1 and CTA are rendered and operable over the fallback.
    const { headline, cta } = heroCopy();
    expect(headline?.textContent).toBe("Diverse City FC");
    expectUsable(headline);
    expect(cta?.getAttribute("href")).toBeTruthy();
    expectUsable(cta);
    await act(async () => { vi.advanceTimersByTime(1); });
    expect(onReady).toHaveBeenCalledTimes(1);
    expect(container.textContent).not.toContain(COVER);
    expect(container.querySelector(POSTER)).not.toBeNull();
  });

  it("does not show the loading cover on first paint when only the poster is mounted", async () => {
    // The poster is still loading and the browser has not gone idle, so deferVideo keeps the video unmounted
    // (the #272 first paint). Nothing is ready yet, and still there is no cover over the poster.
    media({ paused: true, readyState: 0, play: () => Promise.resolve(), posterComplete: false });
    stub(window, "requestIdleCallback", { value: vi.fn(() => 1), writable: true });
    stub(window, "cancelIdleCallback", { value: vi.fn(), writable: true });
    const onReady = await renderHero();
    expect(container.querySelector("video")).toBeNull();
    expect(container.querySelector(POSTER)).not.toBeNull();
    expect(onReady).not.toHaveBeenCalled();
    expect(container.textContent).not.toContain(COVER);
    expect(container.querySelector("[data-academy-hero-media-loading]")).toBeNull();
    expectUsable(heroCopy().headline);
    expectUsable(heroCopy().cta);
  });

  it("shows the headline and CTAs over the hero-scoped fallback while server content is missing", async () => {
    media({ paused: true, readyState: 0, play: () => Promise.resolve(), posterComplete: false });
    await renderHero(null);
    const frame = container.firstElementChild!;
    expect(frame.tagName).toBe("DIV");
    expect(frame.querySelector("[data-academy-hero-poster-fallback]")?.textContent).toBe("Diverse City FC");
    const { headline, cta } = heroCopy();
    expect(headline?.textContent).toBe("Diverse City FC");
    expectUsable(headline);
    expectUsable(cta);
    expect(container.textContent).not.toContain(COVER);
    expect(container.querySelector(".fixed")).toBeNull();
    expect(container.querySelector("[data-academy-hero-loading]")).toBeNull();
  });

  it("keeps the hero root and a focused CTA when the client hero read resolves", async () => {
    media({ paused: true, readyState: 0, play: () => Promise.resolve(), posterComplete: false });
    let resolveHero!: (content: DBHomepageHeroContent) => void;
    vi.mocked(fetchHomepageHeroContent).mockImplementationOnce(() => new Promise((resolve) => { resolveHero = resolve; }));
    await renderHero(null);
    const heroRoot = container.firstElementChild!;
    const heroSection = heroRoot.querySelector("section")!;
    expect(heroSection.getAttribute("aria-busy")).toBe("true");
    expect(heroRoot.querySelector("[data-academy-hero-poster-fallback]")).not.toBeNull();
    const cta = heroCopy().cta!;
    cta.focus();
    expect(document.activeElement).toBe(cta);

    await act(async () => { resolveHero(EMPTY_HOMEPAGE_HERO_CONTENT); });
    await act(async () => { await Promise.resolve(); });

    // The read settled and the media layer switched to the poster/video...
    expect(heroSection.hasAttribute("aria-busy")).toBe(false);
    expect(container.querySelector(POSTER)).not.toBeNull();
    // ...under the same root, section, and CTA nodes, so focus survived.
    expect(container.firstElementChild).toBe(heroRoot);
    expect(heroRoot.tagName).toBe("DIV");
    expect(heroRoot.querySelector("section")).toBe(heroSection);
    expect(heroCopy().cta).toBe(cta);
    expect(cta.isConnected).toBe(true);
    expect(document.activeElement).toBe(cta);
  });
});

describe("Diverse City homepage: nothing below the hero waits on the hero media", () => {
  it("keeps below-hero content operable at 9,999ms with autoplay denied and the poster hanging", async () => {
    await Promise.all(dynamicLoads);
    vi.useFakeTimers();
    const play = vi.fn(() => Promise.reject(new DOMException("autoplay blocked", "NotAllowedError")));
    media({ paused: true, readyState: 0, play, posterComplete: false });
    await mount(createElement(DiverseCityHomePage, { initialHeroContent: EMPTY_HOMEPAGE_HERO_CONTENT, championsBadge: null }));
    await act(async () => { vi.advanceTimersByTime(9_999); });
    expect(play).toHaveBeenCalled();
    // The media is still not ready: the poster has not painted and its fallback is up.
    expect(container.querySelector("[data-academy-hero-poster-fallback]")).not.toBeNull();
    const content = container.querySelector("[data-academy-home-content]");
    expect(content).not.toBeNull();
    expectUsable(content);
    // Not only the wrapper: no inner wrapper may hide the sections either.
    expectSubtreeOperable(content!);
    expect(content!.textContent).toContain("[section:shop]");
    expect(content!.textContent).toContain("[section:video]");
    const { headline, cta } = heroCopy();
    expectUsable(headline);
    expectUsable(cta);
  });
});
