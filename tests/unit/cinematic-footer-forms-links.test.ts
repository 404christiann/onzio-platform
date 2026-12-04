/** @vitest-environment jsdom */
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { defaultCinematicHomepageContent } from "@/lib/cinematic-homepage-content";

const fixture = vi.hoisted(() => ({ content: null as ReturnType<typeof defaultCinematicHomepageContent> | null }));
vi.mock("@/components/ClubContextProvider", () => ({ useClubContext: () => ({ id: "club-1", slug: "test-club", name: "Test club", storeEnabled: true }) }));
vi.mock("@/components/ClubBrandingProvider", () => ({ useClubBranding: () => ({ clubLogoUrl: "/test-crest.png", footerTagline: "" }) }));
vi.mock("@/components/PublicPageVisibilityProvider", () => ({ usePublicPageVisibility: () => ({}) }));
vi.mock("@/components/cinematic/CinematicContent", () => ({ useCinematicContent: () => ({ content: fixture.content }) }));
vi.mock("@/lib/queries", () => ({ fetchSiteSocialLinks: async () => [] }));
// Marks every link rendered through ClubPageLink (next/link), so it can be told apart from a plain <a>, and marks
// prefetch={false} explicitly: React drops a boolean false attribute from a native <a>.
vi.mock("@/components/ClubPageLink", () => ({
  default: ({ children, prefetch, ...props }: { children?: ReactNode; href: string; prefetch?: boolean | null }) =>
    createElement("a", { ...props, "data-club-page-link": "", "data-prefetch": prefetch === false ? "false" : undefined }, children),
}));
import CinematicFooter from "@/components/cinematic/CinematicFooter";

// The footer links no media credentials or national anthem page: tryouts is its only page that may redirect to a form.
const pages = ["/", "/club/about", "/shop", "/stadium", "/tickets", "/schedule", "/contact"];

const footerNav = () => new DOMParser().parseFromString(renderToStaticMarkup(createElement(CinematicFooter)), "text/html").querySelector('nav[aria-label="Footer navigation"]')!;
const link = (nav: Element, href: string) => {
  const matches = nav.querySelectorAll(`a[href="${href}"]`);
  expect(matches, href).toHaveLength(1);
  return matches[0];
};
const viaClubPageLink = (anchor: Element) => anchor.hasAttribute("data-club-page-link");
const prefetchDisabled = (anchor: Element) => anchor.getAttribute("data-prefetch") === "false";

const cases = [
  { name: "with a tryouts form URL set", plain: true, unprefetched: false, how: "as a plain anchor", content: () => { const content = defaultCinematicHomepageContent(); content.navigation.destinations = { ...content.navigation.destinations, tryouts: "https://docs.google.com/forms/d/tryouts/viewform" }; return content; } },
  { name: "with a blank tryouts destination", plain: false, unprefetched: false, how: "through ClubPageLink", content: () => defaultCinematicHomepageContent() },
  { name: "while content is still loading", plain: false, unprefetched: true, how: "through ClubPageLink without prefetch", content: () => null },
];

describe("cinematic footer: the tryouts page may redirect to a form", () => {
  describe.each(cases)("$name", ({ plain, unprefetched, how, content }) => {
    beforeEach(() => { fixture.content = content(); });

    it(`renders /tryouts ${how}, and every other footer page through prefetching ClubPageLink`, () => {
      const nav = footerNav();
      const tryouts = link(nav, "/tryouts");
      expect(viaClubPageLink(tryouts)).toBe(!plain);
      expect(prefetchDisabled(tryouts)).toBe(unprefetched);
      for (const href of pages) {
        const anchor = link(nav, href);
        expect(viaClubPageLink(anchor), href).toBe(true);
        expect(prefetchDisabled(anchor), href).toBe(false);
      }
    });
  });
});
