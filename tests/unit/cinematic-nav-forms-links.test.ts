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
// Marks every link rendered through ClubPageLink (next/link), so it can be told apart from a plain <a>, and marks
// prefetch={false} explicitly: React drops a boolean false attribute from a native <a>.
vi.mock("@/components/ClubPageLink", () => ({
  default: ({ children, prefetch, ...props }: { children?: ReactNode; href: string; prefetch?: boolean | null }) =>
    createElement("a", { ...props, "data-club-page-link": "", "data-prefetch": prefetch === false ? "false" : undefined }, children),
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
const prefetchDisabled = (anchor: Element) => anchor.getAttribute("data-prefetch") === "false";

/** With a form URL set the route 307s off-site, so its nav link is a plain <a>. Blank, the route renders an in-site page.
 * Before the content loads (null) either may happen, so the link stays on ClubPageLink without prefetch. */
const cases = [
  { name: "with form URLs set", plain: true, unprefetched: false, how: "as plain anchors", content: () => { const content = defaultCinematicHomepageContent(); content.navigation.destinations = { ...forms }; return content; } },
  { name: "with blank destinations", plain: false, unprefetched: false, how: "through ClubPageLink", content: () => defaultCinematicHomepageContent() },
  { name: "while content is still loading", plain: false, unprefetched: true, how: "through ClubPageLink without prefetch", content: () => null },
];
/** Every other nav link: ClubPageLink with its default prefetch. */
const expectPrefetchingClubPageLink = (anchor: Element, href: string) => {
  expect(viaClubPageLink(anchor), href).toBe(true);
  expect(prefetchDisabled(anchor), href).toBe(false);
};

describe("cinematic nav: pages that may redirect to a form", () => {
  it("keys exactly the tryouts, media credentials and national anthem links to their destinations", () => {
    expect([...formLinks].sort((a, b) => a.id.localeCompare(b.id))).toEqual([
      { id: "media-credentials", href: "/stadium/media-credentials", key: "mediaCredentials" },
      { id: "national-anthem", href: "/community/national-anthem", key: "nationalAnthem" },
      { id: "tryouts", href: "/tryouts", key: "tryouts" },
    ]);
  });

  describe.each(cases)("$name", ({ plain, unprefetched, how, content }) => {
    beforeEach(() => { fixture.content = content(); });
    const expectFormLink = (anchor: Element, href: string) => {
      expect(viaClubPageLink(anchor), href).toBe(!plain);
      expect(prefetchDisabled(anchor), href).toBe(unprefetched);
    };

    it(`renders them ${how} in the desktop drop-downs, and every other page through prefetching ClubPageLink`, () => {
      const doc = new DOMParser().parseFromString(renderToStaticMarkup(createElement(CinematicNav)), "text/html");
      const desktop = doc.querySelector(".desktop-nav")!;
      for (const href of formHrefs) {
        expect(anchors(desktop, href), href).toHaveLength(1);
        expectFormLink(anchors(desktop, href)[0], href);
      }
      for (const href of pages) {
        expect(anchors(doc, href).length, href).toBeGreaterThan(0);
        for (const anchor of anchors(doc, href)) expectPrefetchingClubPageLink(anchor, href);
      }
      expectPrefetchingClubPageLink(doc.querySelector(".crest-link")!, "/");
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

      it.each([["club", "/tryouts"], ["stadium-group", "/stadium/media-credentials"], ["community", "/community/national-anthem"]])(`opens %s and renders %s ${how}, beside prefetching ClubPageLink siblings`, (group, href) => {
        act(() => root.render(createElement(CinematicNav)));
        const drawer = container.querySelector("dialog")!;
        act(() => drawer.querySelector<HTMLButtonElement>(`[data-phone-group="${group}"]`)!.click());
        const drill = drawer.querySelector(".drill-links")!;
        expect(anchors(drill, href)).toHaveLength(1);
        expectFormLink(anchors(drill, href)[0], href);
        const others = Array.from(drill.querySelectorAll("a")).filter(anchor => anchor.getAttribute("href") !== href);
        expect(others.length).toBeGreaterThan(0);
        for (const anchor of others) expectPrefetchingClubPageLink(anchor, anchor.getAttribute("href")!);
      });

      it("keeps Buy Tickets, Schedule and Shop on prefetching ClubPageLink in the phone menu", () => {
        act(() => root.render(createElement(CinematicNav)));
        const drawer = container.querySelector("dialog")!;
        for (const href of ["/tickets", "/schedule", "/shop"]) {
          // /schedule legitimately appears twice: in .quick-links and as the top-level Schedule item.
          const matches = anchors(drawer, href);
          expect(matches.length, href).toBeGreaterThanOrEqual(1);
          for (const anchor of matches) expectPrefetchingClubPageLink(anchor, href);
        }
      });
    });
  });
});
