/** @vitest-environment jsdom */
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HomepageDraft } from "@/lib/homepage-editor/model";

// The public page renderers are not under test: the frame documents below hold the measured blocks directly.
vi.mock("@/components/cinematic/CinematicShell", () => ({ default: () => null }));
vi.mock("@/components/HomePageClient", () => ({ default: () => null }));
vi.mock("@/components/admin/homepage/preview-document", () => ({ preparePreviewDocument: () => () => undefined }));
vi.mock("@/components/admin/homepage/homepage-edit-targets", () => ({ homepagePreviewStamps: () => [] }));
vi.mock("@/components/admin/ui/editor-kit/previewLinkGuard", async importOriginal => ({
  ...await importOriginal<typeof import("@/components/admin/ui/editor-kit/previewLinkGuard")>(),
  usePreviewLinkGuard: () => undefined,
}));
vi.mock("@/components/admin/ui/editor-kit/editTargets", async importOriginal => ({
  ...await importOriginal<typeof import("@/components/admin/ui/editor-kit/editTargets")>(),
  watchEditTargetStamps: () => () => undefined,
}));

import HomepageOverviewPreview, { HOMEPAGE_PARTS, OVERVIEW_COLUMN_GAP, OVERVIEW_DESIGN_WIDTH, SPLIT_SLACK } from "@/components/admin/homepage/HomepageOverviewPreview";

type Box = { top: number; height: number };
type Layout = { total: number; photos: Box; video: Box };

const ROOT_WIDTH = 2 * (OVERVIEW_DESIGN_WIDTH / 2) + OVERVIEW_COLUMN_GAP; // two 600px columns: scale 0.5
const SCALE = 0.5;

const originalContentDocument = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, "contentDocument")!;
// jsdom defines clientWidth (always 0) on Element.prototype; the shadow on HTMLElement.prototype is removed after each test.
const originalClientWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth");

let container: HTMLDivElement;
let root: Root;
let layout: Layout;
let frames: Map<string, Document>;
let resizeCallbacks: Set<() => void>;
let animationFrames: Map<number, FrameRequestCallback>;
let nextFrame: number;

const rect = (box: Box) => ({ top: box.top, left: 0, width: OVERVIEW_DESIGN_WIDTH, height: box.height, right: OVERVIEW_DESIGN_WIDTH, bottom: box.top + box.height, x: 0, y: box.top, toJSON() {} }) as DOMRect;

/**
 * A real HTMLDocument (no defaultView, so watchFrameLayout uses this window's rAF and observers) for each column's frame.
 * Column 0 holds the photos and video blocks, positioned from `layout`; column 1 stays unmeasured (height 0).
 */
function frameDocument(column: string) {
  let doc = frames.get(column);
  if (doc) return doc;
  doc = document.implementation.createHTMLDocument("");
  if (column === "0") {
    const body = doc.body;
    body.getBoundingClientRect = () => rect({ top: 0, height: layout.total });
    for (const id of ["photos", "video"] as const) {
      const block = doc.createElement("div");
      block.setAttribute("data-homepage-piece", id);
      block.getBoundingClientRect = () => rect(layout[id]);
      body.appendChild(block);
    }
  }
  frames.set(column, doc);
  return doc;
}

function flushFrames() {
  act(() => {
    const pending = [...animationFrames.values()];
    animationFrames.clear();
    pending.forEach(callback => callback(performance.now()));
  });
}

/** What the page does when a picture lands: the frame's observers fire and the next animation frame re-measures. */
function relayout(next: Layout) {
  layout = next;
  act(() => { [...resizeCallbacks].forEach(callback => callback()); });
  flushFrames();
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  frames = new Map();
  resizeCallbacks = new Set();
  animationFrames = new Map();
  nextFrame = 0;
  vi.stubGlobal("ResizeObserver", class {
    callback: () => void;
    constructor(callback: () => void) { this.callback = callback; }
    observe() { resizeCallbacks.add(this.callback); }
    unobserve() {}
    disconnect() { resizeCallbacks.delete(this.callback); }
  });
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => { animationFrames.set(++nextFrame, callback); return nextFrame; });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => { animationFrames.delete(id); });
  Object.defineProperty(HTMLIFrameElement.prototype, "contentDocument", {
    configurable: true,
    get(this: HTMLIFrameElement) { return frameDocument(this.closest("[data-column]")?.getAttribute("data-column") ?? "none"); },
  });
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => ROOT_WIDTH });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  Object.defineProperty(HTMLIFrameElement.prototype, "contentDocument", originalContentDocument);
  if (originalClientWidth) Object.defineProperty(HTMLElement.prototype, "clientWidth", originalClientWidth);
  else delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth;
  vi.unstubAllGlobals();
});

const firstClipHeight = () => container.querySelector<HTMLElement>('[data-column="0"] > div')!.style.height;

describe("HomepageOverviewPreview split reset", () => {
  it("re-picks the column split for each new first-frame measurement", async () => {
    // Photos starts nearest the middle of a 1000px page, so the second column starts there (not at total / 2 = 500).
    layout = { total: 1000, photos: { top: 450, height: 100 }, video: { top: 800, height: 100 } };
    await act(async () => {
      root.render(<React.StrictMode>
        <HomepageOverviewPreview draft={{ hero: {} } as unknown as HomepageDraft} videoSource="" parts={HOMEPAGE_PARTS} actual={false} onOpen={() => undefined} />
      </React.StrictMode>);
    });
    expect(container.querySelectorAll("[data-column]")).toHaveLength(2);
    flushFrames();
    await act(() => new Promise(resolve => setTimeout(resolve, 400)));
    expect(container.querySelector('[data-column="0"]')!.getAttribute("data-ready")).toBe("true");
    expect(firstClipHeight()).toBe(`${450 * SCALE}px`);

    // Video now sits far closer to the middle than photos (beyond the hysteresis), so the split must move to it.
    const next: Layout = { total: 1000, photos: { top: 100, height: 100 }, video: { top: 520, height: 100 } };
    expect(Math.abs(next.photos.top - 500) - Math.abs(next.video.top - 500)).toBeGreaterThan(SPLIT_SLACK * next.total);
    relayout(next);
    expect(firstClipHeight()).toBe(`${520 * SCALE}px`);
  });
});
