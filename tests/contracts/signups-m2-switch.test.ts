import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

// admin_flags.signups_v2 decides whether a club's admin shows Sign-ups: sidebar, search, dashboard and
// the section itself. Pages run for real; only session, club, flags and Next.js navigation are stubbed.

class Navigation extends Error {
  constructor(readonly to: string) {
    super(to);
  }
}

const mocks = vi.hoisted(() => ({
  createClient: vi.fn(),
  requireFreshClubSession: vi.fn(),
  getClubContext: vi.fn(),
  readAdminPortal: vi.fn(),
  listClubWaivers: vi.fn(),
  pathname: "/admin/signups/forms",
}));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Navigation(to);
  },
  notFound: () => {
    throw new Navigation("404");
  },
  usePathname: () => mocks.pathname,
}));
vi.mock("next/link", async () => {
  const react = await import("react");
  return {
    default: ({ href, children, ...rest }: { href: string; children: ReactNode }) =>
      react.createElement("a", { href, ...rest }, children),
  };
});
vi.mock("next/headers", () => ({ headers: async () => new Headers({ host: "alpha.example" }) }));
vi.mock("@/lib/supabase-server", () => ({ createClient: mocks.createClient }));
vi.mock("@/lib/auth-session", () => ({ requireFreshClubSession: mocks.requireFreshClubSession }));
vi.mock("@/lib/club-context", () => ({ getClubContext: mocks.getClubContext }));
vi.mock("@/lib/admin-portal", () => ({ readAdminPortal: mocks.readAdminPortal }));
vi.mock("@/lib/waiver-admin-queries", () => ({ listClubWaivers: mocks.listClubWaivers }));

import { SignupsSectionNav, SignupsShell } from "@/components/admin/signups/SignupsShell";
import { WaiversManagerClient } from "@/components/admin/waivers/WaiversManagerClient";
import {
  ADMIN_ROUTE_MANIFEST,
  getVisibleAdminNavigation,
  getVisibleAdminQuickActions,
  getVisibleAdminRoutes,
  type AdminRouteAccessContext,
} from "@/lib/admin-route-manifest";

const ROOT = process.cwd();
const ADMIN = resolve(ROOT, "app/admin/(protected)");
const read = (path: string) => readFileSync(path, "utf8");

type Flags = AdminRouteAccessContext["adminFlags"];

function access(role: "owner" | "admin", adminFlags: Flags, clubSlug = "alpha"): AdminRouteAccessContext {
  return {
    role,
    presentationTemplateKey: "classic@1",
    clubSlug,
    isBillingAuthorized: role === "owner",
    canMutateContent: true,
    storeEnabled: true,
    adminFlags,
  };
}

const routeIds = (context: AdminRouteAccessContext) => getVisibleAdminRoutes(context).map((route) => route.id);
const navIds = (context: AdminRouteAccessContext) =>
  getVisibleAdminNavigation(context).flatMap((entry) =>
    entry.type === "link" ? [entry.route.id] : entry.routes.map((route) => route.id),
  );
const actionIds = (context: AdminRouteAccessContext) => getVisibleAdminQuickActions(context).map((action) => action.id);

const OFF_CASES: Array<[string, Flags]> = [
  ["absent", undefined],
  ["empty", {}],
  ["false", { signups_v2: false }],
  ["other flags only", { sponsor_insights: false }],
];

// What a classic-design club sees without Sign-ups. Pinned literally, so the flag-off path cannot drift.
const FLAG_OFF = {
  owner: {
    routes: [
      "dashboard", "homepage", "shop", "about", "sponsors",
      "seasons", "roster", "schedule", "match-stats", "standings",
      "analytics", "branding", "team-access", "payments",
    ],
    actions: ["manage-roster", "manage-schedule", "payments"],
  },
  admin: {
    routes: [
      "dashboard", "homepage", "shop", "about", "sponsors",
      "seasons", "roster", "schedule", "match-stats", "standings",
      "analytics", "branding",
    ],
    actions: ["manage-roster", "manage-schedule"],
  },
} as const;

function club(role = "owner", slug = "alpha") {
  mocks.getClubContext.mockResolvedValue({
    id: "11111111-1111-4111-8111-111111111111",
    slug,
    name: "Alpha",
    lifecycle: "active",
    publicAccess: "live",
    kind: "customer",
    role,
    storeEnabled: true,
    presentationTemplateKey: "classic@1",
  });
}

function flags(adminFlags: Record<string, boolean>) {
  mocks.readAdminPortal.mockResolvedValue({ portal: "classic", flags: adminFlags, timeZone: "UTC", timeZoneConfirmed: true });
}

async function navigate(route: string): Promise<string> {
  const { default: Page } = await import(`@/app/admin/(protected)/${route}/page`);
  try {
    await Page();
  } catch (error) {
    if (error instanceof Navigation) return error.to;
    throw error;
  }
  throw new Error(`${route} rendered instead of redirecting`);
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.createClient.mockResolvedValue({});
  mocks.requireFreshClubSession.mockResolvedValue({ userId: "22222222-2222-4222-8222-222222222222" });
  mocks.listClubWaivers.mockResolvedValue([]);
  mocks.pathname = "/admin/signups/forms";
  club();
  flags({});
});

describe("sidebar, search and quick actions", () => {
  it("flag on: an owner or admin sees everything they saw before, plus Sign-ups", () => {
    for (const role of ["owner", "admin"] as const) {
      const context = access(role, { signups_v2: true });
      expect(routeIds(context).filter((id) => id !== "signups")).toEqual(FLAG_OFF[role].routes);
      expect(routeIds(context)).toContain("signups");
      expect(navIds(context)).toContain("signups");
      expect(actionIds(context)).toEqual(FLAG_OFF[role].actions);
      const search = getVisibleAdminRoutes(context).find((route) => route.id === "signups")?.searchKeywords;
      for (const keyword of ["responses", "sign-ups list", "waivers"]) expect(search).toContain(keyword);
    }
  });

  it.each(OFF_CASES)("flag %s: routes, navigation and quick actions have no Sign-ups", (_name, adminFlags) => {
    for (const role of ["owner", "admin"] as const) {
      const context = access(role, adminFlags);
      expect(routeIds(context)).toEqual(FLAG_OFF[role].routes);
      expect(navIds(context)).toEqual(FLAG_OFF[role].routes);
      expect(actionIds(context)).toEqual(FLAG_OFF[role].actions);
      expect(getVisibleAdminNavigation(context)).toEqual(getVisibleAdminNavigation(access(role, undefined)));
    }
  });

  it("the Sign-ups row links the section root", () => {
    expect(ADMIN_ROUTE_MANIFEST.find((route) => route.id === "signups")?.href).toBe("/admin/signups");
  });
});

describe("dashboard", () => {
  const page = read(resolve(ADMIN, "page.tsx"));

  it("sees the club's flags and shows one Sign-ups panel only when they turn Sign-ups on", () => {
    const routeAccess = page.slice(page.indexOf("const routeAccess: AdminRouteAccessContext = {"));
    expect(routeAccess.slice(0, routeAccess.indexOf("};"))).toContain("adminFlags: portal.flags");
    expect(page).toContain("const showSignupsPanel = canSeeSignupsV2(routeAccess);");
    expect(page).toMatch(/<DashboardPanel title="Sign-ups" actionHref="\/admin\/signups" actionLabel="View all">/);
    expect(page).toContain("Manage sign-up forms, sign-ups and payments in Sign-ups.");
  });
});

describe("/admin/signups index", () => {
  it("flag on opens the sign-ups list; flag off goes to the dashboard", async () => {
    flags({ signups_v2: true });
    expect(await navigate("signups/(builder)")).toBe("/admin/signups/responses");
    flags({});
    expect(await navigate("signups/(builder)")).toBe("/admin");
  });
});

describe("/admin/sign-ups (retired)", () => {
  it("goes to Sign-ups, which sends a club without it to the dashboard", async () => {
    for (const adminFlags of [{ signups_v2: true }, {}] as Record<string, boolean>[]) {
      flags(adminFlags);
      expect(await navigate("sign-ups")).toBe("/admin/signups");
    }
  });
});

describe("/admin/signups/waivers", () => {
  async function render(): Promise<ReactElement<Record<string, unknown>>> {
    const { default: Page } = await import("@/app/admin/(protected)/signups/waivers/page");
    const element = await Page();
    if (!isValidElement(element)) throw new Error("waivers page did not render an element");
    return element as ReactElement<Record<string, unknown>>;
  }

  it("flag off renders the standalone manager, without the Sign-ups shell", async () => {
    const element = await render();
    expect(element.type).toBe(WaiversManagerClient);
    expect(element.props.embedded).toBeUndefined();
  });

  it("flag on renders the embedded manager inside the Sign-ups shell, without redirecting", async () => {
    flags({ signups_v2: true });
    const element = await render();
    expect(element.type).toBe(SignupsShell);
    expect(element.props.readOnly).toBe(false);
    const child = element.props.children as ReactElement<Record<string, unknown>>;
    expect(child.type).toBe(WaiversManagerClient);
    expect(child.props.embedded).toBe(true);
  });

  it("adds no signups or waivers layout that could gate the page", () => {
    // signups/layout.tsx is the analytics privacy wrapper: types only, no data, no redirect.
    const wrapper = readFileSync(resolve(ADMIN, "signups/layout.tsx"), "utf8");
    expect(wrapper.match(/^import .*$/gm)).toEqual(['import type { ReactNode } from "react";']);
    expect(wrapper).not.toMatch(/\basync\b|\bawait\b|redirect|notFound/);
    expect(existsSync(resolve(ADMIN, "signups/waivers/layout.tsx"))).toBe(false);
  });
});

describe("SignupsShell", () => {
  it("has exactly the tabs Forms, Sign-ups, Waivers, Ways to pay, in that order", () => {
    mocks.pathname = "/admin/signups/waivers";
    const html = renderToStaticMarkup(createElement(SignupsSectionNav));
    const tabs = [...html.matchAll(/<a href="([^"]+)"[^>]*>([^<]+)<\/a>/g)].map((match) => [match[1], match[2]]);
    expect(tabs).toEqual([
      ["/admin/signups/forms", "Forms"],
      ["/admin/signups/responses", "Sign-ups"],
      ["/admin/signups/waivers", "Waivers"],
      ["/admin/signups/payment-methods", "Ways to pay"],
    ]);
    expect(html).toMatch(/<a href="\/admin\/signups\/waivers" aria-current="page"/);
  });
});
