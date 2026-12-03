/** @vitest-environment jsdom */
import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// A plain <img> so the test can fire onError and read which urls are mounted.
vi.mock("@/components/ResilientImage", () => ({
  default: ({ src, alt, onError }: { src: string; alt: string; onError?: () => void }) => <img src={src} alt={alt} onError={onError} />,
}));
vi.mock("@/components/ImageFallback", () => ({ default: ({ label }: { label: string }) => <p data-fallback="">{label}</p> }));

import KitImageGrid, { type KitPhoto } from "@/components/KitImageGrid";

const AUTO_ADVANCE_MS = 4500;
let container: HTMLDivElement;
let root: Root;

function render(photos: KitPhoto[]) {
  act(() => root.render(<StrictMode><KitImageGrid photos={photos} sizes="100vw" /></StrictMode>));
}

const photos = (...urls: string[]): KitPhoto[] => urls.map(url => ({ url, alt: url }));
/** The url of the slide that is not aria-hidden. */
const activeUrl = () => container.querySelector('[aria-hidden="false"] img')?.getAttribute("src") ?? null;
const mountedUrls = () => [...container.querySelectorAll("img")].map(img => img.getAttribute("src"));
const fail = (url: string) => act(() => { container.querySelector(`img[src="${url}"]`)!.dispatchEvent(new Event("error")); });
const advance = (slides: number) => act(() => { vi.advanceTimersByTime(AUTO_ADVANCE_MS * slides); });

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers();
  // Motion allowed, so the slideshow advances on its interval.
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} }));
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("KitImageGrid photo list reset", () => {
  it("restarts the slideshow at the first photo when the photo list changes", () => {
    render(photos("/a.png", "/b.png", "/c.png"));
    expect(activeUrl()).toBe("/a.png");
    advance(1);
    expect(activeUrl()).toBe("/b.png");

    // Same length, so the interval is not what puts it back on the first slide.
    render(photos("/x.png", "/y.png", "/z.png"));
    expect(activeUrl()).toBe("/x.png");
  });

  it("retries previously failed urls when the photo list changes", () => {
    render(photos("/a.png", "/b.png", "/c.png"));
    fail("/b.png");
    expect(mountedUrls()).toEqual(["/a.png", "/c.png"]);

    // /b.png comes back in a new list (new signature), so it gets another chance to load.
    render(photos("/b.png", "/a.png", "/c.png"));
    expect(mountedUrls()).toEqual(["/b.png", "/a.png", "/c.png"]);
    expect(activeUrl()).toBe("/b.png");
  });
});

describe("KitImageGrid slide clamp", () => {
  it("clamps the active slide to the first photo when failures shrink the visible list below it", () => {
    render(photos("/a.png", "/b.png", "/c.png"));
    advance(2);
    expect(activeUrl()).toBe("/c.png");

    // Same photos prop (signature unchanged): only the visible list shrinks, to two slides, below index 2.
    fail("/b.png");
    expect(mountedUrls()).toEqual(["/a.png", "/c.png"]);
    expect(activeUrl()).toBe("/a.png");
  });
});
