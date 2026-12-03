/** @vitest-environment jsdom */
import React, { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ShopSnapshot } from "@/lib/shop-editor/contract";

// Mutable tenant: the test swaps club.id to simulate switching clubs.
const clubState = vi.hoisted(() => ({
  club: { id: "club-a", slug: "club-a", presentationTemplateKey: "academy@1", storeEnabled: true, primaryDomain: "club-a.test" } as Record<string, unknown>,
}));
// ShopKitSection registers GSAP/ScrollTrigger at import time, which calls window.matchMedia.
vi.hoisted(() => {
  const media = (query?: string) => ({
    matches: false,
    media: query ?? "",
    onchange: null,
    addListener() {},
    removeListener() {},
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() { return false; },
  });
  globalThis.matchMedia = media;
  if (typeof window !== "undefined") window.matchMedia = media as typeof window.matchMedia;
});
vi.mock("@/components/ClubContextProvider", () => ({ useClubContext: () => clubState.club }));
// The preview iframe is not under test; the inspector just shows its children so the "Kit title" field is reachable.
vi.mock("@/components/admin/shop/ShopPreviewFrame", () => ({ default: () => null }));
// Child shop renderers value-import lib/queries, whose import graph builds a Supabase browser client at module
// scope; stub the data layer so the editor's import graph never calls createBrowserClient.
vi.mock("@/lib/queries", () => ({
  fetchShopKitContent: vi.fn(async () => null),
  fetchShopKitVariants: vi.fn(async () => []),
  fetchSiteSponsorLogos: vi.fn(async () => []),
  fetchShopCarouselPhotos: vi.fn(async () => []),
  fetchShopPurchaseDetails: vi.fn(async () => null),
}));
vi.mock("@/lib/supabase-browser", () => ({ createClient: vi.fn(() => ({ schema: () => ({}) })) }));
vi.mock("@/components/admin/PageEditorInspector", () => ({ default: ({ children }: { children: ReactNode }) => <div data-inspector="">{children}</div> }));

import ShopPageEditor from "@/components/admin/shop/ShopPageEditor";

function snapshot(title: string): ShopSnapshot {
  return {
    revision: "7",
    designRevision: "site-design-1",
    templateKey: "academy@1",
    surface: "shop",
    sections: [{
      id: "kit-section",
      kit_variant: "home",
      eyebrow: "Club kit",
      title,
      description: "Made for matchday",
      bullet_points: ["Adult and youth"],
      store_note: "Club store",
      cta_label: "Order",
      cta_link: "https://example.com/kit",
    }],
    photos: [],
    photoRows: [],
    purchase: null,
    media: [],
  };
}

let container: HTMLDivElement;
let root: Root;
let fetchCalls: string[];
let pending: ((value: ShopSnapshot) => void)[];

function render() {
  act(() => root.render(<React.StrictMode><ShopPageEditor /></React.StrictMode>));
}

async function resolvePending(value: ShopSnapshot) {
  const resolvers = pending.splice(0);
  await act(async () => { resolvers.forEach(resolve => resolve(value)); });
}

const skeleton = () => container.querySelector('[aria-label="Loading shop editing controls"]');
const kitTitle = () => Array.from(container.querySelectorAll("label")).find(label => label.textContent?.startsWith("Kit title"))?.querySelector("input") ?? null;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  clubState.club = { ...clubState.club, id: "club-a" };
  fetchCalls = [];
  pending = [];
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal("fetch", (url: string, init?: { signal?: AbortSignal }) => {
    fetchCalls.push(url);
    return new Promise((resolve, reject) => {
      // StrictMode runs the fetch effect twice; the aborted first request must never resolve the shared queue.
      init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
      pending.push((value) => { if (!init?.signal?.aborted) resolve({ ok: true, json: async () => value }); });
    });
  });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe("ShopPageEditor club switch", () => {
  it("clears drafts and refetches when club.id changes", async () => {
    render();
    await resolvePending(snapshot("Club A home kit"));
    expect(skeleton()).toBeNull();

    act(() => {
      (Array.from(container.querySelectorAll("button")).find(button => button.textContent === "Edit kit text") as HTMLButtonElement).click();
    });
    expect(kitTitle()?.value).toBe("Club A home kit");
    const callsBefore = fetchCalls.length;

    clubState.club = { ...clubState.club, id: "club-b" };
    render();

    // Drafts, snapshots and the open target are gone: the skeleton is back and a fresh load started.
    expect(skeleton()).not.toBeNull();
    expect(kitTitle()).toBeNull();
    expect(container.textContent).not.toContain("Club A home kit");
    expect(fetchCalls.length).toBeGreaterThan(callsBefore);
  });
});
