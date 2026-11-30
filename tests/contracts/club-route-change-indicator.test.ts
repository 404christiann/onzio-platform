import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The loading indicator for client navigation between public club pages. It is driven by next/link's
// useLinkStatus (mocked here; no real navigation) through ClubPageLink, and appears only after the link has been
// pending for longer than ROUTE_CHANGE_INDICATOR_DELAY_MS.
const link = vi.hoisted(() => ({ pending: false, cleanups: [] as Array<() => void> }));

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
// browser would: effects fire when the component renders (cleanups are kept for `settle`), and the store is read
// through its client snapshot.
vi.mock("react", async (importOriginal) => {
  const react = await importOriginal<typeof import("react")>();
  return {
    ...react,
    useEffect: (effect: () => void | (() => void)) => {
      const cleanup = effect();
      if (cleanup) link.cleanups.push(cleanup);
    },
    useSyncExternalStore: <T,>(_subscribe: unknown, getSnapshot: () => T) => getSnapshot(),
  };
});

import ClubPageLink from "@/components/ClubPageLink";
import ClubRouteChangeIndicator, { AcademyRouteChangeIndicator } from "@/components/ClubRouteChangeIndicator";
import { HomepagePreviewContext, type HomepagePreviewValue } from "@/lib/homepage-editor/preview-context";
import { ROUTE_CHANGE_INDICATOR_DELAY_MS, beginRouteChange, endRouteChange, getPendingRouteChange } from "@/lib/club-route-change";

/** Renders a club link with the given link status, as a click on it would. */
function renderLink(pending: boolean, href = "/roster") {
  link.pending = pending;
  return renderToStaticMarkup(createElement(ClubPageLink, { href }, "Roster"));
}
/** The navigation finished: every pending effect is cleaned up, as when `pending` returns to false. */
function settle() {
  for (const cleanup of link.cleanups.splice(0)) cleanup();
}
const indicator = () => renderToStaticMarkup(createElement(ClubRouteChangeIndicator));
const academyIndicator = () => renderToStaticMarkup(createElement(AcademyRouteChangeIndicator));

describe("club route-change indicator", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    settle();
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
