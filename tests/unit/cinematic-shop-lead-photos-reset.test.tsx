/** @vitest-environment jsdom */
import { act, StrictMode, type CSSProperties } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Motion is playing and the page is not in the editor, so the lead photos loop on their 4.5s interval.
vi.mock("@/components/cinematic/useCinematicMotion", () => ({ useCinematicMotion: () => ({ reduced: false, playing: true }) }));
vi.mock("@/components/cinematic/CinematicSponsors", () => ({ default: () => null }));
vi.mock("@/components/cinematic/shop.css", () => ({}));
vi.mock("@/components/ResilientNativeImage", () => ({
  default: ({ src, alt, style }: { src: string; alt: string; style?: CSSProperties }) => <img src={src} alt={alt} style={style} />,
}));

import CinematicShop, { type CinematicShopProps } from "@/components/cinematic/CinematicShop";
import { EMPTY_CINEMATIC_SHOP_CONTENT } from "@/lib/cinematic-shop-content";
import { publicKit } from "@/lib/shop-editor/model";

const section = { eyebrow: "Home 2027", title: "City of the Roses", description: "", bullet_points: [], store_note: "", cta_label: "", cta_link: "" };

function props(homeUrls: string[]): CinematicShopProps {
  const home = publicKit(section, homeUrls.map((url, order) => ({ rowId: `home-${url}`, assetId: null, url, order })), "shop", "home");
  const away = publicKit({ ...section, title: "Thorn Edition" }, [], "shop", "away");
  const third = publicKit({ ...section, title: "Third" }, [], "shop", "third");
  return {
    kits: { home, away, third }, photoRows: { home: [], away: [], third: [] }, purchase: null,
    presentation: { ...EMPTY_CINEMATIC_SHOP_CONTENT, details: [] },sponsors: [], treatments: {},
  };
}

let container: HTMLDivElement;
let root: Root;

function render(homeUrls: string[]) {
  act(() => root.render(<StrictMode><CinematicShop {...props(homeUrls)} /></StrictMode>));
}

const leadImages = () => [...container.querySelectorAll<HTMLImageElement>(".shop-portrait img")];
/** The one lead photo shown (display block); the rest are display none. */
function visibleLead() {
  const shown = leadImages().filter(img => img.style.display === "block");
  expect(shown).toHaveLength(1);
  expect(leadImages().filter(img => img.style.display === "none")).toHaveLength(leadImages().length - 1);
  return shown[0].getAttribute("src");
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
});

describe("CinematicShop LeadPhotos photo list reset", () => {
  it("shows the first photo of a new kit photo list after the loop had moved on", () => {
    render(["/home-1.png", "/home-2.png"]);
    expect(visibleLead()).toBe("/home-1.png");
    act(() => { vi.advanceTimersByTime(4500); });
    expect(visibleLead()).toBe("/home-2.png");

    // Same length, so the interval keeps running and only the signature reset brings it back to the first photo.
    render(["/new-1.png", "/new-2.png"]);
    expect(leadImages().map(img => img.getAttribute("src"))).toEqual(["/new-1.png", "/new-2.png"]);
    expect(visibleLead()).toBe("/new-1.png");
  });
});
