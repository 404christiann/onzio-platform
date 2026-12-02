/** @vitest-environment jsdom */
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CINEMATIC_NAV_ITEMS, defaultCinematicHomepageContent, type CinematicNavDestination } from "@/lib/cinematic-homepage-content";

const fixture = vi.hoisted(() => ({ content: null as ReturnType<typeof defaultCinematicHomepageContent> | null }));
vi.mock("next/navigation", () => ({ usePathname: () => "/_clubs/test/schedule" }));
vi.mock("@/components/ClubContextProvider", () => ({ useClubContext: () => ({ slug: "test-club", name: "Test club", storeEnabled: true }) }));
vi.mock("@/components/ClubBrandingProvider", () => ({ useClubBranding: () => ({ clubLogoUrl: "/test-crest.png" }) }));
vi.mock("@/components/PublicPageVisibilityProvider", () => ({ usePublicPageVisibility: () => ({}) }));
vi.mock("@/components/cinematic/CinematicContent", () => ({ useCinematicContent: () => ({ content: fixture.content }) }));
vi.mock("@/components/cinematic/nav-indicator", () => ({ useNavIndicator: () => ({ nav: { current: null }, bar: { current: null } }) }));
// Marks every link rendered through ClubPageLink (next/link with prefetch), so it can be told apart from a plain <a>.
vi.mock("@/components/ClubPageLink", () => ({
  default: ({ children, ...props }: { children?: ReactNode; href: string }) => createElement("a", { ...props, "data-club-page-link": "" }, children),
}));
import CinematicNav from "@/components/cinematic/CinematicNav";

type NavLinkLike = { id: string; href?: string; externalDestination?: CinematicNavDestination; children?: readonly NavLinkLike[] };
const items: readonly NavLinkLike[] = CINEMATIC_NAV_ITEMS;
const formLinks = items.flatMap(item => [item, ...(item.children ?? [])]).flatMap(link => link.externalDestination && link.href ? [{ id: link.id, href: link.href, key: link.externalDestination }] : []);
const formHrefs = formLinks.map(link => link.href);
const pages = ["/schedule", "/shop", "/tickets", "/club/about", "/stadium"];
const forms: Record<CinematicNavDestination, string> = {
  tryouts: "https://docs.google.com/forms/d/tryouts/viewform",
  mediaCredentials: "https://docs.google.com/forms/d/media/viewform",
  nationalAnthem: "https://forms.gle/anthem",
};

const anchors = (root: ParentNode, href: string) => Array.from(root.querySelectorAll<HTMLAnchorElement>(`a[href="${href}"]`));
const viaClubPageLink = (anchor: Element) => anchor.hasAttribute("data-club-page-link");

/** With a form URL set the route 307s off-site, so its nav link is a plain <a>. Blank, the route renders an in-site page. */
const cases = [
  { name: "with form URLs set", plain: true, content: () => { const content = defaultCinematicHomepageContent(); content.navigation.destinations = { ...forms }; return content; } },
  { name: "with blank destinations", plain: false, content: () => defaultCinematicHomepageContent() },
];

describe("cinematic nav: pages that may redirect to a form", () => {
  it("keys exactly the tryouts, media credentials and national anthem links to their destinations", () => {
    expect([...formLinks].sort((a, b) => a.id.localeCompare(b.id))).toEqual([
      { id: "media-credentials", href: "/stadium/media-credentials", key: "mediaCredentials" },
      { id: "national-anthem", href: "/community/national-anthem", key: "nationalAnthem" },
      { id: "tryouts", href: "/tryouts", key: "tryouts" },
    ]);
  });

  describe.each(cases)("$name", ({ plain, content }) => {
    beforeEach(() => { fixture.content = content(); });

    it(`renders them ${plain ? "as plain anchors" : "through ClubPageLink"} in the desktop drop-downs, and every other page through ClubPageLink`, () => {
      const doc = new DOMParser().parseFromString(renderToStaticMarkup(createElement(CinematicNav)), "text/html");
      const desktop = doc.querySelector(".desktop-nav")!;
      for (const href of formHrefs) {
        expect(anchors(desktop, href), href).toHaveLength(1);
        expect(viaClubPageLink(anchors(desktop, href)[0]), href).toBe(!plain);
      }
      for (const href of pages) {
        expect(anchors(doc, href).length, href).toBeGreaterThan(0);
        for (const anchor of anchors(doc, href)) expect(viaClubPageLink(anchor), href).toBe(true);
      }
    });

    describe("phone navigation", () => {
      let container: HTMLDivElement;
      let root: Root;
      beforeEach(() => {
        (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
        Object.defineProperty(window, "matchMedia", { configurable: true, value: () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined }) });
        // This jsdom ships HTMLDialogElement without show/showModal/close.
        const dialogProto = HTMLDialogElement.prototype as unknown as Record<"show" | "showModal" | "close", (this: HTMLDialogElement) => void>;
        dialogProto.show = function () { this.open = true; };
        dialogProto.showModal = function () { this.open = true; };
        dialogProto.close = function () { this.open = false; };
        container = document.createElement("div");
        document.body.appendChild(container);
        root = createRoot(container);
      });
      afterEach(() => { act(() => root.unmount()); container.remove(); });

      it.each([["club", "/tryouts"], ["stadium-group", "/stadium/media-credentials"], ["community", "/community/national-anthem"]])(`opens %s and renders %s ${plain ? "as a plain anchor" : "through ClubPageLink"}, beside ClubPageLink siblings`, (group, href) => {
        act(() => root.render(createElement(CinematicNav)));
        const drawer = container.querySelector("dialog")!;
        act(() => drawer.querySelector<HTMLButtonElement>(`[data-phone-group="${group}"]`)!.click());
        const drill = drawer.querySelector(".drill-links")!;
        expect(anchors(drill, href)).toHaveLength(1);
        expect(viaClubPageLink(anchors(drill, href)[0])).toBe(!plain);
        const others = Array.from(drill.querySelectorAll("a")).filter(anchor => anchor.getAttribute("href") !== href);
        expect(others.length).toBeGreaterThan(0);
        for (const anchor of others) expect(viaClubPageLink(anchor), anchor.getAttribute("href")!).toBe(true);
      });

      it("keeps Buy Tickets, Schedule and Shop on ClubPageLink in the phone menu", () => {
        act(() => root.render(createElement(CinematicNav)));
        const drawer = container.querySelector("dialog")!;
        for (const href of ["/tickets", "/schedule", "/shop"]) {
          // /schedule legitimately appears twice: in .quick-links and as the top-level Schedule item.
          const matches = anchors(drawer, href);
          expect(matches.length, href).toBeGreaterThanOrEqual(1);
          for (const anchor of matches) expect(viaClubPageLink(anchor), href).toBe(true);
        }
      });
    });
  });
});
