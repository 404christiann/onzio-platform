import { existsSync, readdirSync } from "node:fs";
import { relative, resolve } from "node:path";
import { createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

// A club with admin_flags.signups_v2 off has no Sign-ups anywhere in its admin, and its public pages keep
// their link buttons. Two such clubs: one on cinematic@2, and one on the design that publishes Programs and
// Tryouts pages. Pages and routes run for real; session, club, flags, database clients and Next.js
// navigation are stubbed.

class Navigation extends Error {
  constructor(readonly to: string) {
    super(to);
  }
}

const mocks = vi.hoisted(() => ({
  club: vi.fn(),
  flags: {} as Record<string, boolean>,
  serviceRole: vi.fn(),
  homepage: vi.fn(),
  tables: {} as Record<string, unknown[]>,
  reads: [] as string[],
}));

function publicSchema() {
  return {
    from: (table: string) => {
      mocks.reads.push(table);
      const query: Record<string, unknown> = {};
      for (const method of ["select", "eq", "in", "order", "limit"]) query[method] = () => query;
      query.maybeSingle = async () => ({ data: mocks.tables[table]?.[0] ?? null, error: null });
      query.then = (done: (value: unknown) => unknown) =>
        Promise.resolve({ data: mocks.tables[table] ?? [], error: null }).then(done);
      return query;
    },
  };
}

vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Navigation(to);
  },
  notFound: () => {
    throw new Navigation("404");
  },
  usePathname: () => "/admin",
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("next/link", async () => {
  const react = await import("react");
  return {
    default: ({ href, children, ...rest }: { href: string; children: ReactNode }) =>
      react.createElement("a", { href, ...rest }, children),
  };
});
vi.mock("next/headers", () => ({ headers: async () => new Headers({ host: "alpha.example" }) }));
vi.mock("next/cache", () => ({
  unstable_cache: (load: () => unknown) => load,
  revalidateTag: vi.fn(),
  revalidatePath: vi.fn(),
}));
vi.mock("@/lib/supabase", () => ({ supabase: {} }));
vi.mock("@/lib/supabase-server", () => ({
  createClient: async () => ({ schema: publicSchema }),
  createPublicClient: () => ({ schema: publicSchema }),
}));
vi.mock("@/lib/supabase-service-role", () => ({ createServiceRoleClient: mocks.serviceRole }));
vi.mock("@/lib/auth-session", () => ({
  requireFreshClubSession: async () => ({ userId: "22222222-2222-4222-8222-222222222222" }),
}));
vi.mock("@/lib/club-context", async (original) => ({
  ...(await original<typeof import("@/lib/club-context")>()),
  getClubContext: mocks.club,
}));
vi.mock("@/lib/admin-portal", async (original) => ({
  ...(await original<typeof import("@/lib/admin-portal")>()),
  readAdminPortal: async () => ({ portal: "classic", flags: mocks.flags, timeZone: "UTC", timeZoneConfirmed: true }),
}));
vi.mock("@/lib/admin-dashboard-data", () => ({
  loadAdminDashboardData: async () => {
    const ready = (data: unknown) => ({ status: "ready", data });
    return {
      activeSeasonLabel: "2027", players: ready(20), staff: ready(4), seasonMatches: ready(12), events: ready([]),
    };
  },
}));
vi.mock("@/lib/public-club-time-zone", () => ({ readPublicClubTimeZone: async () => "UTC" }));
vi.mock("@/lib/public-cinematic-reads", () => ({ readCinematicHomepageContent: mocks.homepage }));
vi.mock("@/components/cinematic/CinematicDestination", () => ({
  default: ({ labelId }: { labelId: string }) => createElement("p", null, `cinematic ${labelId}`),
}));

import TenantProgramPage from "@/app/%5Fclubs/[slug]/programs/[programSlug]/page";
import TenantProgramsPage from "@/app/%5Fclubs/[slug]/programs/page";
import TenantTryoutsPage from "@/app/%5Fclubs/[slug]/tryouts/page";
import RetiredSignUpsPage from "@/app/admin/(protected)/sign-ups/page";
import AdminDashboard from "@/app/admin/(protected)/page";
import { AdminPortalProvider } from "@/components/admin/AdminPortalProvider";
import { ProgramFields } from "@/components/admin/programs/ProgramFields";
import type { ProgramsEditor } from "@/components/admin/programs/useProgramsEditor";
import {
  getVisibleAdminNavigation,
  getVisibleAdminQuickActions,
  getVisibleAdminRoutes,
  type AdminRouteAccessContext,
} from "@/lib/admin-route-manifest";
import { emptyProgramDraft } from "@/lib/program-admin";

const ROOT = process.cwd();
const CLUB_ID = "11111111-1111-4111-8111-111111111111";
const base = {
  id: CLUB_ID, name: "Alpha FC", lifecycle: "active", publicAccess: "live", kind: "customer", role: "owner", storeEnabled: true,
};
const CINEMATIC = { ...base, slug: "rose-city", presentationTemplateKey: "cinematic@2" };
const ACADEMY = { ...base, slug: "diverse-city", presentationTemplateKey: "academy@1" };
const OFF: Array<[string, Record<string, boolean>]> = [["missing", {}], ["false", { signups_v2: false }]];

function files(directory: string, name: string): string[] {
  return readdirSync(resolve(ROOT, directory), { recursive: true, encoding: "utf8" })
    .filter((path) => path.split("/").at(-1) === name)
    .map((path) => resolve(ROOT, directory, path))
    .sort();
}

async function destination(run: () => unknown): Promise<string> {
  try {
    await run();
  } catch (error) {
    if (error instanceof Navigation) return error.to;
    throw error;
  }
  return "rendered";
}

/** The dashboard's content component is async, so it is awaited here before rendering. */
async function dashboard(): Promise<string> {
  const content = (AdminDashboard() as ReactElement<{ children: ReactElement }>).props.children;
  if (!isValidElement(content)) throw new Error("the dashboard has no content element");
  return renderToStaticMarkup(await (content.type as () => Promise<ReactElement>)());
}

const params = Promise.resolve({ formId: CLUB_ID, signupId: CLUB_ID });
const slug = Promise.resolve({ slug: "alpha" });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.flags = {};
  mocks.tables = {};
  mocks.reads = [];
  mocks.club.mockResolvedValue(CINEMATIC);
  mocks.homepage.mockResolvedValue({ navigation: { destinations: { tryouts: "" } } });
  mocks.serviceRole.mockImplementation(() => {
    throw new Error("a switched-off club must not reach the service role");
  });
});

describe.each(OFF)("Sign-ups with the switch %s", (_name, flags) => {
  beforeEach(() => {
    mocks.flags = flags;
  });

  // Waivers is the one page under /admin/signups that every club has always had.
  const pages = files("app/admin/(protected)/signups", "page.tsx").filter((path) => !path.includes("/waivers/"));

  it.each(pages.map((path) => [relative(ROOT, path), path]))("%s goes back to /admin", async (_label, path) => {
    const { default: Page } = await import(/* @vite-ignore */ path);
    for (const club of [CINEMATIC, ACADEMY]) {
      mocks.club.mockResolvedValue(club);
      expect(await destination(() => Page({ params, searchParams: Promise.resolve({}) }))).toBe("/admin");
    }
  });

  const routes = files("app/api/admin/signups", "route.ts");

  it.each(routes.map((path) => [relative(ROOT, path), path]))("%s answers 404", async (_label, path) => {
    const handlers = await import(/* @vite-ignore */ path) as Record<string, unknown>;
    const methods = ["GET", "POST", "PUT", "PATCH", "DELETE"].filter((method) => typeof handlers[method] === "function");
    expect(methods.length).toBeGreaterThan(0);
    for (const club of [CINEMATIC, ACADEMY]) {
      mocks.club.mockResolvedValue(club);
      for (const method of methods) {
        const response = await (handlers[method] as (request: Request, context: unknown) => Promise<Response>)(
          new Request("https://alpha.example/api/admin/signups", {
            method, headers: { host: "alpha.example" }, ...(method === "GET" ? {} : { body: "{}" }),
          }),
          { params },
        );
        expect([method, response.status]).toEqual([method, 404]);
      }
    }
    expect(mocks.reads).toEqual([]);
  });

  it("covers every Sign-ups page and route", () => {
    expect(pages.length).toBeGreaterThanOrEqual(7);
    expect(routes.length).toBeGreaterThanOrEqual(17);
  });
});

describe("a cinematic@2 club with the switch off", () => {
  const context = (role: "owner" | "admin", adminFlags?: Record<string, boolean>): AdminRouteAccessContext => ({
    role, presentationTemplateKey: "cinematic@2", clubSlug: "rose-city", isBillingAuthorized: role === "owner",
    canMutateContent: true, storeEnabled: true, adminFlags,
  });
  const navigation = (value: AdminRouteAccessContext) => getVisibleAdminNavigation(value).flatMap((entry) =>
    entry.type === "link" ? [entry.route.id] : [...entry.routes, ...(entry.overflowRoutes ?? [])].map((route) => route.id));

  // Pinned from main before this change; search lists the same routes.
  const ROUTES = [
    "dashboard", "homepage", "shop", "about", "sponsors", "contact", "news", "stadium", "foothill-transit", "chick-fil-a",
    "tickets", "season-membership", "know-before-you-go", "policies", "partners", "injury-report", "website-pages",
    "seasons", "roster", "schedule", "match-stats", "analytics", "branding", "team-access", "payments",
  ];

  it.each([["missing", undefined], ...OFF.slice(1)] as Array<[string, Record<string, boolean> | undefined]>)(
    "keeps its sidebar, search and quick actions (switch %s)",
    (_name, adminFlags) => {
      expect(getVisibleAdminRoutes(context("owner", adminFlags)).map((route) => route.id)).toEqual(ROUTES);
      expect(navigation(context("owner", adminFlags)).sort()).toEqual([...ROUTES].sort());
      expect(getVisibleAdminQuickActions(context("owner", adminFlags)).map((action) => action.id)).toEqual([
        "manage-roster", "manage-schedule", "payments",
      ]);
    },
  );

  it("keeps its dashboard, with neither a Registrations nor a Sign-ups panel", async () => {
    const html = await dashboard();
    expect(html).toContain("Alpha FC");
    expect(html).not.toMatch(/registration/i);
    expect(html).not.toMatch(/sign-ups|\/admin\/signups/i);
  });

  it("gets the dashboard Sign-ups panel, like its sidebar row, once the switch is on", async () => {
    mocks.flags = { signups_v2: true };
    expect(await dashboard()).toContain('href="/admin/signups"');
    expect(navigation(context("owner", mocks.flags))).toContain("signups");
  });

  it("has no Registrations page, and /admin/sign-ups ends on the dashboard", async () => {
    expect(existsSync(resolve(ROOT, "app/admin/(protected)/registrations"))).toBe(false);
    expect(await destination(() => RetiredSignUpsPage())).toBe("/admin/signups");
    const { default: SignupsIndex } = await import("@/app/admin/(protected)/signups/(builder)/page");
    expect(await destination(() => SignupsIndex())).toBe("/admin");
  });

  it("keeps its public pages, which never look for sign-up forms", async () => {
    expect(renderToStaticMarkup(await TenantTryoutsPage({ params: slug }))).toBe("<p>cinematic tryouts</p>");
    mocks.homepage.mockResolvedValue({ navigation: { destinations: { tryouts: "https://forms.example.test/tryouts" } } });
    expect(await destination(() => TenantTryoutsPage({ params: slug }))).toBe("https://forms.example.test/tryouts");
    expect(await destination(() => TenantProgramsPage({ params: slug }))).toBe("404");
    expect(await destination(() => TenantProgramPage({ params: Promise.resolve({ slug: "alpha", programSlug: "academy" }) }))).toBe("404");
    expect(mocks.reads).toEqual([]);
    expect(mocks.serviceRole).not.toHaveBeenCalled();
  });
});

describe("a club with Programs and Tryouts pages and the switch off", () => {
  const program = {
    id: "33333333-3333-4333-8333-333333333333", club_id: CLUB_ID, slug: "academy", nav_label: "Academy",
    display_title: "Youth Academy", kicker: "", summary: "", body: "", highlights: [], layout_variant: "statement_band",
    hero_media_asset_id: null, detail_media_asset_id: null, external_cta_label: "Register",
    external_cta_href: "https://register.example.test/program", registration_form_id: null, registration_enabled: true,
    registration_eyebrow: "", registration_headline: "", registration_body: "", registration_pending_body: "",
    registration_pending_label: "", sign_ups_closed: false, sign_up_by_contact: false, status: "active", sort_order: 0,
  };
  const tryout = {
    id: "44444444-4444-4444-8444-444444444444", club_id: CLUB_ID, program_id: null, status: "open", eyebrow: "",
    headline: "Spring tryouts", intro: "", hero_media_asset_id: null, eligibility_copy: "", what_to_expect_copy: "",
    preparation_copy: "", event_date: null, location: "", cost_text: "$20", cta_label: "Sign up",
    registration_href: "https://register.example.test/tryout", registration_form_id: null, closed_message: "", sort_order: 0,
    hidden: false, sign_up_by_contact: false, stays_open_after_date: false,
  };
  const programPage = () => TenantProgramPage({ params: Promise.resolve({ slug: "alpha", programSlug: "academy" }) });

  beforeEach(() => {
    mocks.club.mockResolvedValue(ACADEMY);
    mocks.tables = { programs: [program], tryouts: [tryout], contact_profile: [{ public_email: "club@example.test" }] };
  });

  it("has neither a Registrations nor a Sign-ups panel on its dashboard", async () => {
    const html = await dashboard();
    expect(html).toContain("Active players");
    expect(html).not.toMatch(/registration/i);
    expect(html).not.toContain("/admin/signups");
  });

  it("renders its link buttons without reading any sign-up table", async () => {
    const programHtml = renderToStaticMarkup(await programPage());
    const tryoutsHtml = renderToStaticMarkup(await TenantTryoutsPage({ params: slug }));
    expect(programHtml).toMatch(/<a [^>]*href="https:\/\/register\.example\.test\/program"[^>]*>Register<\/a>/);
    expect(tryoutsHtml).toMatch(/<a [^>]*href="https:\/\/register\.example\.test\/tryout"[^>]*>Sign up<\/a>/);
    expect(tryoutsHtml).toContain("$20");
    expect(programHtml + tryoutsHtml).not.toContain("/signup/");
    expect(mocks.serviceRole).not.toHaveBeenCalled();
    expect([...new Set(mocks.reads)].sort()).toEqual([
      "contact_profile", "program_media", "programs", "tryouts", "tryouts_page_content",
    ]);
  });

  it("renders its contact buttons", async () => {
    mocks.tables.programs = [{ ...program, external_cta_label: "", external_cta_href: "", sign_up_by_contact: true }];
    mocks.tables.tryouts = [{ ...tryout, cta_label: "", registration_href: "", sign_up_by_contact: true }];
    for (const html of [renderToStaticMarkup(await programPage()), renderToStaticMarkup(await TenantTryoutsPage({ params: slug }))]) {
      expect(html).toMatch(/<a [^>]*href="mailto:club@example\.test"[^>]*>Contact the club<\/a>/);
    }
  });

  function registrationTab(flags: Record<string, boolean>, registrationFormId: string | null) {
    const editor = {
      policy: { hidesSlugField: false },
      program: { draft: { ...emptyProgramDraft(0), registrationFormId }, errors: {}, activeTab: "registration", updateDraft: vi.fn() },
      media: { gallery: [], uploadingRole: null, uploadingGallery: false },
      state: { pickerPending: false },
      signupFormOptions: [{ id: "form-1", title: "Spring sign-up", status: "open" }],
    } as unknown as ProgramsEditor;
    return renderToStaticMarkup(createElement(AdminPortalProvider, {
      settings: { portal: "classic", flags, timeZone: "UTC", timeZoneConfirmed: true } as never, isOwner: true,
      children: createElement(ProgramFields, { editor, section: "registration" }),
    }));
  }

  it("is not offered a form that it could not manage, but can remove one that is linked", () => {
    expect(registrationTab({}, null)).not.toContain("Sign-up form");
    expect(registrationTab({}, null)).toContain("Button link");
    expect(registrationTab({}, "form-1")).toContain("Spring sign-up (open)");
    expect(registrationTab({ signups_v2: true }, null)).toContain("Spring sign-up (open)");
  });
});
