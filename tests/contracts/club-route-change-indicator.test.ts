import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The loading indicator for client navigation between public club pages. It is driven by next/link's
// useLinkStatus (mocked here; no real navigation) through ClubPageLink, and appears only after the link has been
// pending for longer than ROUTE_CHANGE_INDICATOR_DELAY_MS.
const link = vi.hoisted(() => ({
  pending: false,
  // `onUnmountOnly` marks an effect with empty deps: React runs its cleanup only when the component unmounts.
  cleanups: [] as Array<{ cleanup: () => void; onUnmountOnly: boolean }>,
}));

vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: ReactNode }) => createElement("a", { href }, children),
  useLinkStatus: () => ({ pending: link.pending }),
}));
vi.mock("next/navigation", () => ({ usePathname: () => "/" }));
vi.mock("@/lib/supabase", () => ({ supabase: {} }));
vi.mock("@/components/sites/diverse-city/Nav", () => ({ default: () => null }));
vi.mock("@/components/ClubContextProvider", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/ClubContextProvider")>()),
  useClubContext: () => ({ name: "Test FC" }),
}));
// There is no DOM in this suite and a server render runs no effects. Run the two browser-only hooks the way the
// browser would: effects fire when the component renders (cleanups are kept for `settle` and `unmount`), and the
// store is read through its client snapshot.
vi.mock("react", async (importOriginal) => {
  const react = await importOriginal<typeof import("react")>();
  return {
    ...react,
    useEffect: (effect: () => void | (() => void), deps?: unknown[]) => {
      const cleanup = effect();
      if (cleanup) link.cleanups.push({ cleanup, onUnmountOnly: deps?.length === 0 });
    },
    useSyncExternalStore: <T,>(_subscribe: unknown, getSnapshot: () => T) => getSnapshot(),
  };
});

import ClubPageLink from "@/components/ClubPageLink";
import ClubRouteChangeIndicator, { AcademyRouteChangeIndicator } from "@/components/ClubRouteChangeIndicator";
import { HomepagePreviewContext, type HomepagePreviewValue } from "@/lib/homepage-editor/preview-context";
import {
  ROUTE_CHANGE_INDICATOR_DELAY_MS,
  ROUTE_CHANGE_UNMOUNTED_LINK_TIMEOUT_MS,
  beginRouteChange,
  endRouteChange,
  getPendingRouteChange,
} from "@/lib/club-route-change";

/** Renders a club link with the given link status, as a click on it would. */
function renderLink(pending: boolean, href = "/roster") {
  link.pending = pending;
  return renderToStaticMarkup(createElement(ClubPageLink, { href }, "Roster"));
}
/**
 * The navigation finished while the link is still mounted: `pending` returns to false, so React cleans up the
 * effects that depend on it and leaves the unmount-only ones alone.
 */
function settle() {
  link.pending = false;
  const finished = link.cleanups.filter((entry) => !entry.onUnmountOnly);
  link.cleanups = link.cleanups.filter((entry) => entry.onUnmountOnly);
  for (const { cleanup } of finished) cleanup();
}
/** The link unmounted (its menu closed) with its status unchanged: React runs every cleanup, in effect order. */
function unmount() {
  for (const { cleanup } of link.cleanups.splice(0)) cleanup();
}
/** The browser URL, as the App Router sets it when a navigation commits. */
function setLocation(pathname: string, search = "") {
  vi.stubGlobal("window", { location: { pathname, search } });
}
const indicator = () => renderToStaticMarkup(createElement(ClubRouteChangeIndicator));
const academyIndicator = () => renderToStaticMarkup(createElement(AcademyRouteChangeIndicator));

describe("club route-change indicator", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    setLocation("/");
  });
  afterEach(() => {
    settle();
    unmount();
    // Nothing an unmounted link left pending outlives its test.
    vi.advanceTimersByTime(ROUTE_CHANGE_UNMOUNTED_LINK_TIMEOUT_MS);
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("has a positive default delay", () => {
    expect(ROUTE_CHANGE_INDICATOR_DELAY_MS).toBe(100);
  });

  it("is absent when no link is pending", () => {
    renderLink(false);
    vi.advanceTimersByTime(ROUTE_CHANGE_INDICATOR_DELAY_MS * 10);
    expect(getPendingRouteChange()).toBeNull();
    expect(indicator()).toBe("");
    expect(academyIndicator()).toBe("");
  });

  it("is absent while a link is pending but the delay has not elapsed", () => {
    renderLink(true);
    vi.advanceTimersByTime(ROUTE_CHANGE_INDICATOR_DELAY_MS - 1);
    expect(indicator()).toBe("");
    expect(academyIndicator()).toBe("");
  });

  it("renders once a link has been pending past the delay", () => {
    renderLink(true);
    vi.advanceTimersByTime(ROUTE_CHANGE_INDICATOR_DELAY_MS);
    const html = indicator();
    expect(html).toContain('role="status"');
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain('aria-label="Loading page"');
    expect(html).toContain("Loading page…");
  });

  it("never flashes for a navigation that finishes inside the delay", () => {
    renderLink(true);
    vi.advanceTimersByTime(ROUTE_CHANGE_INDICATOR_DELAY_MS - 1);
    settle();
    vi.advanceTimersByTime(ROUTE_CHANGE_INDICATOR_DELAY_MS * 10);
    expect(indicator()).toBe("");
  });

  it("goes away when the navigation finishes", () => {
    renderLink(true);
    vi.advanceTimersByTime(ROUTE_CHANGE_INDICATOR_DELAY_MS);
    expect(indicator()).not.toBe("");
    settle();
    expect(indicator()).toBe("");
  });

  it("still goes away at once when the navigation finishes on a link that stays mounted", () => {
    renderLink(true);
    vi.advanceTimersByTime(ROUTE_CHANGE_INDICATOR_DELAY_MS);
    expect(getPendingRouteChange()).not.toBeNull();
    settle();
    // No URL change and no timer needed.
    expect(getPendingRouteChange()).toBeNull();
    expect(indicator()).toBe("");
  });

  describe("when the link unmounts mid-navigation (a drill-down menu that closes on click)", () => {
    it("has a safety timeout well past the delay", () => {
      expect(ROUTE_CHANGE_UNMOUNTED_LINK_TIMEOUT_MS).toBeGreaterThanOrEqual(ROUTE_CHANGE_INDICATOR_DELAY_MS * 20);
      expect(ROUTE_CHANGE_UNMOUNTED_LINK_TIMEOUT_MS).toBeLessThanOrEqual(10_000);
    });

    it("still appears after the delay, and clears when the pathname changes", () => {
      renderLink(true, "/stadium/parking");
      vi.advanceTimersByTime(ROUTE_CHANGE_INDICATOR_DELAY_MS - 1);
      unmount();
      expect(indicator()).toBe("");
      vi.advanceTimersByTime(1);
      expect(indicator()).toContain('aria-label="Loading page"');
      expect(academyIndicator()).toContain('aria-busy="true"');
      // A slow load: it holds for as long as the URL has not changed.
      vi.advanceTimersByTime(ROUTE_CHANGE_UNMOUNTED_LINK_TIMEOUT_MS / 2);
      expect(getPendingRouteChange()).toEqual({ target: "/stadium/parking" });

      setLocation("/stadium/parking");
      // The indicator sits in the layout: it re-renders with the new pathname and its effect ends the
      // navigation, with no timer involved.
      indicator();
      expect(getPendingRouteChange()).toBeNull();
      expect(indicator()).toBe("");
      expect(academyIndicator()).toBe("");
    });

    it("clears when only the search changes, with no re-render to notice it", () => {
      renderLink(true, "/?team=u12");
      unmount();
      vi.advanceTimersByTime(ROUTE_CHANGE_INDICATOR_DELAY_MS);
      expect(getPendingRouteChange()).not.toBeNull();

      setLocation("/", "?team=u12");
      vi.advanceTimersByTime(ROUTE_CHANGE_INDICATOR_DELAY_MS);
      expect(getPendingRouteChange()).toBeNull();
      expect(indicator()).toBe("");
    });

    it("never flashes when the page commits inside the delay", () => {
      renderLink(true, "/stadium/parking");
      unmount();
      vi.advanceTimersByTime(ROUTE_CHANGE_INDICATOR_DELAY_MS / 2);
      setLocation("/stadium/parking");
      indicator();
      vi.advanceTimersByTime(ROUTE_CHANGE_UNMOUNTED_LINK_TIMEOUT_MS);
      expect(getPendingRouteChange()).toBeNull();
    });

    it("ends at once when the page committed in the same pass that unmounted the link", () => {
      renderLink(true, "/stadium/parking");
      vi.advanceTimersByTime(ROUTE_CHANGE_INDICATOR_DELAY_MS);
      setLocation("/stadium/parking");
      unmount();
      expect(getPendingRouteChange()).toBeNull();
    });

    it("does not wait on a same-URL click, whose URL will never change", () => {
      setLocation("/stadium/parking", "?from=nav");
      renderLink(true, "/stadium/parking?from=nav#map");
      vi.advanceTimersByTime(ROUTE_CHANGE_INDICATOR_DELAY_MS);
      expect(getPendingRouteChange()).not.toBeNull();
      unmount();
      expect(getPendingRouteChange()).toBeNull();
      vi.advanceTimersByTime(ROUTE_CHANGE_UNMOUNTED_LINK_TIMEOUT_MS);
      expect(indicator()).toBe("");
    });

    it("cannot get stuck on an aborted navigation: the safety timeout ends it", () => {
      renderLink(true, "/stadium/parking");
      unmount();
      vi.advanceTimersByTime(ROUTE_CHANGE_UNMOUNTED_LINK_TIMEOUT_MS - 1);
      expect(indicator()).not.toBe("");
      vi.advanceTimersByTime(1);
      expect(getPendingRouteChange()).toBeNull();
      expect(indicator()).toBe("");
    });

    it("is replaced by the next navigation", () => {
      renderLink(true, "/stadium/parking");
      unmount();
      vi.advanceTimersByTime(ROUTE_CHANGE_INDICATOR_DELAY_MS);
      renderLink(true, "/roster");
      expect(getPendingRouteChange()).toBeNull();
      vi.advanceTimersByTime(ROUTE_CHANGE_INDICATOR_DELAY_MS);
      expect(getPendingRouteChange()).toEqual({ target: "/roster" });
    });
  });

  it("shows immediately when the delay is 0", () => {
    const token = {};
    beginRouteChange(token, "/roster", 0);
    expect(indicator()).not.toBe("");
    endRouteChange(token);
    expect(indicator()).toBe("");
  });

  it("is a fixed overlay with a reduced-motion-safe spinner, never an in-flow box", () => {
    renderLink(true);
    vi.advanceTimersByTime(ROUTE_CHANGE_INDICATOR_DELAY_MS);
    for (const html of [indicator(), academyIndicator()]) {
      expect(html).toContain("fixed inset-0");
      expect(html).toContain("motion-safe:animate-spin");
      expect(html.match(/animate-spin/g)).toHaveLength(1);
      expect(html).not.toContain("min-h-");
      expect(html).not.toContain("<main");
    }
  });

  it("uses the academy page-loading look, labelled for the destination, without the page-loader side effects", () => {
    renderLink(true, "/roster?from=nav#top");
    vi.advanceTimersByTime(ROUTE_CHANGE_INDICATOR_DELAY_MS);
    const html = academyIndicator();
    expect(html).toContain("Loading squad…");
    expect(html).toContain('aria-label="Loading page"');
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain("items-center justify-center bg-white");
    // data-academy-page-loading hides the footer (a reflow); the overlay must not carry it.
    expect(html).not.toContain("data-academy-page-loading");
  });

  it("stays out of the homepage editor preview", () => {
    renderLink(true);
    vi.advanceTimersByTime(ROUTE_CHANGE_INDICATOR_DELAY_MS);
    const preview = { playback: true } as unknown as HomepagePreviewValue;
    const html = renderToStaticMarkup(
      createElement(HomepagePreviewContext.Provider, { value: preview }, createElement(AcademyRouteChangeIndicator)),
    );
    expect(html).toBe("");
  });

  it("adds nothing to the link's markup", () => {
    expect(renderLink(false)).toBe('<a href="/roster">Roster</a>');
    expect(renderLink(true)).toBe('<a href="/roster">Roster</a>');
  });
});

describe("club route-change indicator wiring", () => {
  const read = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");

  it("is mounted beside the page in all three club frames, never around it", () => {
    const layout = read("app/%5Fclubs/[slug]/layout.tsx");
    expect(layout).toContain('<AcademyRouteChangeIndicator />\n              <AcademyShell header={header} footer={footer}>{children}</AcademyShell>');
    expect(layout).toContain("<CinematicDisplayFont /><ClubRouteChangeIndicator /><ClubTimeZoneProvider timeZone={timeZone}><ClubBrandingProvider><CinematicShell initialContent={initialContent}>{children}</CinematicShell>");
    expect(layout).toContain("<ClubRouteChangeIndicator />\n              <main>{children}</main>");
    // Self-closing everywhere: the indicator takes no children, so it can never hold the page.
    expect(layout).not.toMatch(/<(?:Club|Academy)RouteChangeIndicator\b[^>]*[^/]>/);
    expect(read("components/ClubRouteChangeIndicator.tsx")).not.toMatch(/\bSuspense\b/);
    expect(read("components/ClubPageLink.tsx")).not.toMatch(/\bSuspense\b/);
  });

  it.each([
    "components/Nav.tsx",
    "components/Footer.tsx",
    "components/sites/diverse-city/Nav.tsx",
    "components/sites/diverse-city/Footer.tsx",
    "components/cinematic/CinematicNav.tsx",
    "components/cinematic/CinematicFooter.tsx",
  ])("%s navigates with ClubPageLink", (path) => {
    const source = read(path);
    expect(source).toContain('import Link from "@/components/ClubPageLink";');
    expect(source).not.toContain('from "next/link"');
  });
});
