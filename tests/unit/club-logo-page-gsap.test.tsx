/** @vitest-environment jsdom */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { gsap } from "gsap";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EMPTY_CLUB_LOGO_PAGE_CONTENT } from "@/lib/about-content";
import type { DBClubLogoPageContent } from "@/lib/db-types";

// jsdom has no matchMedia, and registering gsap's ScrollTrigger (at import time) needs one.
vi.hoisted(() => {
  window.matchMedia ??= (query: string) => ({ matches: false, media: query, onchange: null, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent: () => false }) as MediaQueryList;
});

vi.mock("@/components/ClubContextProvider", () => ({ useClubContext: () => ({ name: "Test club" }) }));
vi.mock("@/components/ResilientImage", () => ({ default: ({ src }: { src: string }) => createElement("span", { "data-src": src }) }));
import ClubLogoPageClient from "@/components/ClubLogoPageClient";

const feature = { title: "Rose", icon_url: "/icon.png", icon_size: 40, icon_scale: 1, patch_url: "/patch.png", description: "A rose." };

describe("ClubLogoPageClient animation", () => {
  let container: HTMLDivElement;
  let root: Root;
  let warn: ReturnType<typeof vi.spyOn>;
  let fromTo: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    warn = vi.spyOn(console, "warn");
    fromTo = vi.spyOn(gsap, "fromTo");
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
  });

  const render = (content: DBClubLogoPageContent) => act(() => root.render(<ClubLogoPageClient content={content} />));

  it("sets up no tween for the empty feature rows of an empty logo page, so GSAP has no missing target to warn about", () => {
    render(EMPTY_CLUB_LOGO_PAGE_CONTENT);
    expect(warn).not.toHaveBeenCalled();
    const sections = Array.from(container.querySelectorAll("[data-about-editor-section]"));
    // The crest diagram, the map and the colour cards still animate; only the empty rows list is skipped.
    expect(fromTo.mock.calls.map((call: unknown[]) => call[0])).toEqual([sections[0], sections[1], sections[2]]);
  });

  it("animates the feature rows with their stagger and scroll trigger when there are features", () => {
    render({ ...EMPTY_CLUB_LOGO_PAGE_CONTENT, features: [feature, { ...feature, title: "Thorn" }] });
    expect(warn).not.toHaveBeenCalled();
    expect(fromTo).toHaveBeenCalledTimes(4);
    const [targets, from, to] = fromTo.mock.calls[1] as [HTMLCollection, object, { stagger: number; scrollTrigger: { trigger: Element } }];
    expect(Array.from(targets).map(row => row.querySelector("h2")?.textContent)).toEqual(["Rose", "Thorn"]);
    expect(from).toEqual({ y: 30, opacity: 0 });
    expect(to.stagger).toBe(0.15);
    expect(to.scrollTrigger.trigger).toBe(targets[0].parentElement);
  });
});
