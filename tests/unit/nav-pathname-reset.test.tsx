/** @vitest-environment jsdom */
import { act, StrictMode, type AnchorHTMLAttributes, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Plain functions (not vi.fn) so the global vi.resetAllMocks() in vitest.setup.ts leaves them alone.
const nav = vi.hoisted(() => ({ pathname: "/" }));
vi.mock("next/navigation", () => ({ usePathname: () => nav.pathname }));
vi.mock("@/components/ClubContextProvider", () => ({
  useClubContext: () => ({ id: "club-1", name: "Test City FC", slug: "test-city", presentationTemplateKey: "academy@1", storeEnabled: true }),
}));
vi.mock("@/components/ClubBrandingProvider", () => ({ useClubBranding: () => ({ clubLogoUrl: null }) }));
vi.mock("@/lib/homepage-editor/preview-context", () => ({ useHomepagePreview: () => null }));
vi.mock("@/components/cinematic/CinematicNav", () => ({ default: () => <nav data-cinematic-nav="" /> }));
vi.mock("@/components/ResilientImage", () => ({ default: ({ src, alt }: { src: string; alt: string }) => <img src={src} alt={alt} /> }));
vi.mock("@/components/ClubPageLink", () => ({
  default: ({ href, children, ...rest }: AnchorHTMLAttributes<HTMLAnchorElement> & { href: string; children?: ReactNode }) => <a href={href} {...rest}>{children}</a>,
}));

import Nav from "@/components/Nav";

let container: HTMLDivElement;
let root: Root;

function render() {
  act(() => root.render(<StrictMode><Nav /></StrictMode>));
}

const menuButton = () => container.querySelector<HTMLButtonElement>('button[aria-label="Toggle menu"]')!;
// "Club" has no page of its own, so its mobile row is a disclosure button.
const clubToggle = () => [...container.querySelectorAll<HTMLButtonElement>("button[aria-expanded]")].find(button => button.textContent?.includes("Club"))!;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  nav.pathname = "/";
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("Nav (TemplateNav) pathname reset", () => {
  it("closes the open mobile menu and collapses the expanded Club item when the pathname changes", () => {
    render();
    expect(container.querySelector("[data-cinematic-nav]")).toBeNull();
    expect(menuButton().getAttribute("aria-expanded")).toBe("false");

    act(() => menuButton().click());
    act(() => clubToggle().click());
    expect(menuButton().getAttribute("aria-expanded")).toBe("true");
    expect(clubToggle().getAttribute("aria-expanded")).toBe("true");

    nav.pathname = "/roster";
    render();
    expect(menuButton().getAttribute("aria-expanded")).toBe("false");
    expect(clubToggle().getAttribute("aria-expanded")).toBe("false");
  });

  it("keeps the menu open across a rerender with the same pathname", () => {
    render();
    act(() => menuButton().click());
    render();
    expect(menuButton().getAttribute("aria-expanded")).toBe("true");
  });
});
