import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ club: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ host: "club.localhost" }) }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));
vi.mock("@/lib/supabase-server", () => ({ createClient: async () => ({}) }));
vi.mock("@/lib/auth-session", () => ({ requireFreshClubSession: async () => ({ userId: "user-1" }) }));
vi.mock("@/lib/club-context", () => ({ getClubContext: mocks.club }));

import StandingsLayout from "@/app/admin/(protected)/standings/layout";
import {
  getVisibleAdminNavigation,
  getVisibleAdminQuickActions,
  getVisibleAdminRoutes,
  getWebsiteHubSections,
  isAdminRouteHiddenForClub,
  type AdminRouteAccessContext,
} from "@/lib/admin-route-manifest";

// Rose City's public site never shows standings, so its admin has no Standings. The hide is keyed on the
// club's slug (not on cinematic@2), and Diverse City is untouched. Its admin shows no Sign-ups either
// while the signups_v2 flag is off.

const BASE: AdminRouteAccessContext = {
  role: "owner",
  presentationTemplateKey: "cinematic@2",
  isBillingAuthorized: true,
  canMutateContent: true,
  storeEnabled: true,
};
const ROSE_CITY: AdminRouteAccessContext = { ...BASE, clubSlug: "rose-city" };
const DIVERSE_CITY: AdminRouteAccessContext = { ...BASE, presentationTemplateKey: "academy@1", clubSlug: "diverse-city" };
// A future cinematic@2 club: same design as Rose City, different club.
const FUTURE_CINEMATIC: AdminRouteAccessContext = { ...BASE, clubSlug: "future-cinematic-fc" };

function navIds(context: AdminRouteAccessContext) {
  return getVisibleAdminNavigation(context).flatMap((entry) =>
    entry.type === "link" ? [entry.route.id] : [...entry.routes, ...(entry.overflowRoutes ?? [])].map((route) => route.id),
  );
}

describe("Rose City admin hides Standings (RC-ADMIN-4-0b)", () => {
  it("keys the hide on the club slug, nothing else", () => {
    expect(isAdminRouteHiddenForClub("rose-city", "standings")).toBe(true);
    expect(isAdminRouteHiddenForClub("rose-city", "schedule")).toBe(false);
    expect(isAdminRouteHiddenForClub("diverse-city", "standings")).toBe(false);
    expect(isAdminRouteHiddenForClub("future-cinematic-fc", "standings")).toBe(false);
    expect(isAdminRouteHiddenForClub("rose-city", "roster")).toBe(false);
    expect(isAdminRouteHiddenForClub(null, "standings")).toBe(false);
    expect(isAdminRouteHiddenForClub(undefined, "standings")).toBe(false);
    // Object.prototype keys are not clubs.
    expect(isAdminRouteHiddenForClub("constructor", "standings")).toBe(false);
    expect(isAdminRouteHiddenForClub("__proto__", "standings")).toBe(false);
  });

  it.each([
    ["owner", ROSE_CITY],
    ["admin", { ...ROSE_CITY, role: "admin" as const, isBillingAuthorized: false }],
  ])("removes Standings from the routes, sidebar and hub (%s)", (_name, context) => {
    const ids = getVisibleAdminRoutes(context).map((route) => route.id);
    expect(ids).not.toContain("standings");
    expect(navIds(context)).not.toContain("standings");
    expect(getWebsiteHubSections(context).flatMap((section) => section.routes.map((route) => route.id))).not.toContain("standings");
    // The rest of the admin is still there.
    expect(ids).toEqual(expect.arrayContaining(["dashboard", "analytics", "roster", "schedule", "seasons", "match-stats", "branding"]));
    // Standings sits in the Competition group: the rest of the group stays.
    const competition = getVisibleAdminNavigation(context).find((entry) => entry.type === "group" && entry.id === "competition");
    expect(competition?.type === "group" ? competition.routes.map((route) => route.id) : []).toEqual(["seasons", "roster", "schedule", "match-stats"]);
    expect(getVisibleAdminQuickActions(context).map((action) => action.id)).toEqual(expect.arrayContaining(["manage-roster", "manage-schedule"]));
  });

  it("shows Sign-ups only once the signups_v2 flag is on", () => {
    for (const adminFlags of [undefined, {}, { signups_v2: false }] as AdminRouteAccessContext["adminFlags"][]) {
      const context = { ...ROSE_CITY, adminFlags };
      expect(getVisibleAdminRoutes(context).map((route) => route.id)).not.toContain("signups");
      expect(navIds(context)).not.toContain("signups");
    }
    expect(navIds({ ...ROSE_CITY, adminFlags: { signups_v2: true } })).toContain("signups");
  });

  it("keeps Standings for Diverse City, another cinematic@2 club, and when no club is named", () => {
    for (const context of [DIVERSE_CITY, { ...DIVERSE_CITY, role: "admin" as const, isBillingAuthorized: false }, FUTURE_CINEMATIC, BASE]) {
      expect(getVisibleAdminRoutes(context).map((route) => route.id)).toContain("standings");
      expect(navIds(context)).toContain("standings");
    }
  });

  it("makes the route list the same as for another cinematic club except for the hidden row", () => {
    const ids = (context: AdminRouteAccessContext) => getVisibleAdminRoutes(context).map((route) => route.id);
    expect(ids(ROSE_CITY)).toEqual(ids(FUTURE_CINEMATIC).filter((id) => id !== "standings"));
  });
});

describe("/admin/standings route (RC-ADMIN-4-0b)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("answers 404 for Rose City on /admin/standings (the layout covers the page and any page under it)", async () => {
    mocks.club.mockResolvedValue({ id: "rc", slug: "rose-city", presentationTemplateKey: "cinematic@2" });
    await expect(StandingsLayout({ children: createElement("p", null, "Standings editor") })).rejects.toThrow("NEXT_NOT_FOUND");
  });

  it("renders Standings as before for Diverse City and for another cinematic club", async () => {
    for (const slug of ["diverse-city", "future-cinematic-fc"]) {
      mocks.club.mockResolvedValue({ id: slug, slug, presentationTemplateKey: slug === "diverse-city" ? "academy@1" : "cinematic@2" });
      const tree = await StandingsLayout({ children: createElement("p", null, "Standings editor") });
      expect(renderToStaticMarkup(tree)).toBe("<p>Standings editor</p>");
    }
  });
});
