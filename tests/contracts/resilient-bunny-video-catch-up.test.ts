/** @vitest-environment jsdom */
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EMPTY_HOMEPAGE_HERO_CONTENT } from "@/lib/homepage-content";
import { DIVERSE_CITY_HERO_VIDEO } from "@/lib/bunny-video";

const club = { id: "00000000-0000-4000-8000-000000000002", slug: "diverse-city", name: "Diverse City FC", storeEnabled: true, presentationTemplateKey: "academy@1" };
vi.mock("@/components/ClubContextProvider", () => ({ useClubContext: () => club }));
vi.mock("@/lib/queries", () => ({ fetchHomepageHeroContent: vi.fn() }));
vi.mock("next/link", () => ({ default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => createElement("a", { href, ...rest }, children) }));
import Hero from "@/components/sites/diverse-city/Hero";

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
const renderHero = async () => {
  const onReady = vi.fn();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root.render(createElement(Hero, { initialContent: EMPTY_HOMEPAGE_HERO_CONTENT, onAcademyMediaReady: onReady })));
  // Let a rejected or resolved play() settle.
  await act(async () => { await Promise.resolve(); });
  return onReady;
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
    await act(async () => { vi.advanceTimersByTime(1); });
    expect(onReady).toHaveBeenCalledTimes(1);
    expect(container.textContent).not.toContain(COVER);
    expect(container.querySelector(POSTER)).not.toBeNull();
  });

  it("does not show the loading cover on first paint when only the poster is mounted", async () => {
    media({ paused: true, readyState: 0, play: () => Promise.resolve(), posterComplete: true });
    // Defer the video so the first paint is poster-only (the #272 deferVideo path).
    const onReady = await renderHero();
    expect(container.querySelector(POSTER)).not.toBeNull();
    expect(container.textContent).not.toContain(COVER);
    expect(onReady).toHaveBeenCalled();
  });
});
