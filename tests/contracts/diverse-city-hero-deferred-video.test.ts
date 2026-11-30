/** @vitest-environment jsdom */
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EMPTY_HOMEPAGE_HERO_CONTENT } from "@/lib/homepage-content";
import { DIVERSE_CITY_HERO_VIDEO } from "@/lib/bunny-video";

const club = { id: "00000000-0000-4000-8000-000000000002", slug: "diverse-city", name: "Diverse City FC", storeEnabled: true, presentationTemplateKey: "academy@1" };
vi.mock("@/components/ClubContextProvider", () => ({ useClubContext: () => club }));
vi.mock("@/lib/queries", () => ({ fetchHomepageHeroContent: vi.fn() }));
vi.mock("next/link", () => ({ default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => createElement("a", { href, ...rest }, children) }));
import Hero from "@/components/sites/diverse-city/Hero";

const POSTER = `img[src="${DIVERSE_CITY_HERO_VIDEO.posterSrc}"]`;
const restore: Array<() => void> = [];
const stub = (target: object, key: string, descriptor: PropertyDescriptor) => {
  const original = Object.getOwnPropertyDescriptor(target, key);
  Object.defineProperty(target, key, { configurable: true, ...descriptor });
  restore.push(() => (original ? Object.defineProperty(target, key, original) : delete (target as Record<string, unknown>)[key]));
};

let container: HTMLDivElement | null = null;
let root: Root | null = null;
let idle: Array<() => void> = [];

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener: () => undefined, removeEventListener: () => undefined })) as unknown as typeof window.matchMedia;
  idle = [];
  stub(window, "requestIdleCallback", { value: (callback: () => void) => idle.push(callback), writable: true });
  stub(window, "cancelIdleCallback", { value: () => undefined, writable: true });
  stub(HTMLMediaElement.prototype, "paused", { get: () => true });
  stub(HTMLMediaElement.prototype, "readyState", { get: () => 0 });
  stub(HTMLMediaElement.prototype, "play", { value: () => new Promise<void>(() => undefined), writable: true });
  stub(HTMLImageElement.prototype, "complete", { get: () => false });
});

afterEach(() => {
  if (root) act(() => root!.unmount());
  container?.remove();
  root = null;
  container = null;
  while (restore.length) restore.pop()!();
});

const mount = async () => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root!.render(createElement(Hero, { initialContent: EMPTY_HOMEPAGE_HERO_CONTENT })));
};

describe("Diverse City hero: the poster is first, the video follows", () => {
  it("server-renders only the high-priority poster, with no video element", () => {
    const html = renderToStaticMarkup(createElement(Hero, { initialContent: EMPTY_HOMEPAGE_HERO_CONTENT }));
    expect(html).not.toContain("<video");
    expect(html).toContain(`src="${DIVERSE_CITY_HERO_VIDEO.posterSrc}"`);
  });

  it("waits for the poster load before mounting the video, then mounts it muted with preload none", async () => {
    await mount();
    expect(container!.querySelector("video")).toBeNull();
    const poster = container!.querySelector(POSTER)!;
    expect(poster).not.toBeNull();
    await act(async () => { poster.dispatchEvent(new Event("load")); });
    const video = container!.querySelector("video")!;
    expect(video).not.toBeNull();
    expect(video.getAttribute("preload")).toBe("none");
    expect(video.muted).toBe(true);
    // The poster stays over the video, in the same absolute-fill box, until playback starts.
    expect(container!.querySelector(POSTER)).not.toBeNull();
    expect(video.className).toContain("absolute inset-0");
    expect(container!.querySelector(POSTER)!.className).toContain("absolute inset-0");
  });

  it("mounts the video on the first idle period if the poster has not loaded", async () => {
    await mount();
    expect(container!.querySelector("video")).toBeNull();
    expect(idle.length).toBeGreaterThan(0);
    await act(async () => { idle.forEach(callback => callback()); });
    expect(container!.querySelector("video")).not.toBeNull();
  });

  it("mounts the video on hydration, without waiting for idle, when the poster is already complete", async () => {
    // The poster finished loading before React attached onLoad; requestIdleCallback is still the stub above.
    // naturalWidth must be non-zero so ResilientNativeImage does not treat complete+empty as a broken image.
    stub(HTMLImageElement.prototype, "complete", { get: () => true });
    stub(HTMLImageElement.prototype, "naturalWidth", { get: () => 1920 });
    await mount();
    const video = container!.querySelector("video")!;
    expect(video).not.toBeNull();
    expect(video.getAttribute("preload")).toBe("none");
    expect(video.muted).toBe(true);
    expect(container!.querySelector(POSTER)).not.toBeNull();
  });

  it("crossfades: the poster fades out when the video plays, then leaves", async () => {
    // Only the crossfade clock is faked; the idle callback stays the stub above.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      await mount();
      await act(async () => { idle.forEach(callback => callback()); });
      const video = container!.querySelector("video")!;
      await act(async () => { video.dispatchEvent(new Event("playing")); });
      expect(container!.querySelector(POSTER)!.className).toContain("opacity-0");
      await act(async () => { vi.advanceTimersByTime(600); });
      expect(container!.querySelector(POSTER)).toBeNull();
      expect(container!.querySelector("video")).not.toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});
