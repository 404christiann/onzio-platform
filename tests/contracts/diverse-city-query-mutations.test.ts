import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { clubs, memberships, USER_IDS } from "../fixtures/entities";
import { adminDataRequestSchema } from "@/lib/admin-data-contract";
import { authorizeMutation } from "@/lib/authorization";
import {
  fetchContactContent,
  fetchProgramBySlug,
  fetchPrograms,
  fetchTryouts,
} from "@/lib/queries";

const CLUB_ID = clubs.alpha.id;
const SIGNUP_FORM_ID = "77777777-7777-4777-8777-777777777701";

function linkedProgramRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "program-native",
    club_id: CLUB_ID,
    slug: "native-program",
    nav_label: "Native program",
    display_title: "Native program",
    kicker: "",
    summary: "",
    body: "",
    highlights: [],
    layout_variant: "statement_band",
    hero_media_asset_id: null,
    detail_media_asset_id: null,
    external_cta_label: "Register",
    external_cta_href: "https://registration.example.test/fallback",
    registration_form_id: SIGNUP_FORM_ID,
    registration_enabled: true,
    registration_eyebrow: "",
    registration_headline: "",
    registration_body: "",
    registration_pending_body: "",
    registration_pending_label: "",
    status: "active",
    sort_order: 0,
    created_at: "2026-08-01T00:00:00Z",
    updated_at: "2026-08-01T00:00:00Z",
    ...overrides,
  };
}

function linkedTryoutRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "tryout-native",
    club_id: CLUB_ID,
    program_id: null,
    registration_form_id: SIGNUP_FORM_ID,
    status: "open",
    eyebrow: "Tryouts",
    headline: "Join the club",
    intro: "Open now.",
    hero_media_asset_id: null,
    eligibility_copy: "",
    what_to_expect_copy: "",
    preparation_copy: "",
    event_date: null,
    location: "",
    cost_text: "",
    cta_label: "Register",
    registration_href: "https://registration.example.test/fallback",
    closed_message: "Registration is closed.",
    sort_order: 0,
    created_at: "2026-08-01T00:00:00Z",
    updated_at: "2026-08-01T00:00:00Z",
    ...overrides,
  };
}

const openForm = { id: SIGNUP_FORM_ID, slug: "native-registration", amountsCents: [13_000], full: false };

const { mockFrom, mockResolveMediaReferences } = vi.hoisted(() => ({
  mockFrom: vi.fn(),
  mockResolveMediaReferences: vi.fn(
    async (rows: readonly Record<string, unknown>[]) =>
      rows.map((row) => ({
        ...row,
        ...(typeof row.hero_media_asset_id === "string"
          ? { hero_media_url: `/media/${row.hero_media_asset_id}` }
          : {}),
        ...(typeof row.detail_media_asset_id === "string"
          ? { detail_media_url: `/media/${row.detail_media_asset_id}` }
          : {}),
      })),
  ),
}));

vi.mock("@/lib/supabase", () => ({
  supabase: { from: mockFrom },
}));

vi.mock("@/lib/media-assets", () => ({
  resolveMediaReferences: mockResolveMediaReferences,
  resolveMediaStoragePath: vi.fn(
    async (_clubId, _assetId, fallback) => fallback,
  ),
}));

function chain(result: { data: unknown; error: unknown }) {
  const query = {} as Record<string, any>;
  for (const method of [
    "select",
    "eq",
    // `in` is used to batch the onzio.program_media lookup across a tenant's
    // programs in one round trip.
    "in",
    "order",
    "limit",
    "maybeSingle",
  ]) {
    query[method] = vi.fn().mockReturnValue(query);
  }
  query.then = (resolveResult: (value: unknown) => unknown) =>
    Promise.resolve(result).then(resolveResult);
  return query;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("DCFC-204 tenant-scoped public query mappings", () => {
  it("maps active programs, resolves media, and applies the verified tenant filter", async () => {
    const query = chain({
      data: [
        {
          id: "program-1",
          club_id: CLUB_ID,
          slug: "youth-academy",
          nav_label: "Academy",
          display_title: "Youth Academy",
          kicker: "Player pathway",
          summary: "A place to develop.",
          body: "Long-form program copy.",
          highlights: ["Technical growth", 42, "Team environment"],
          layout_variant: "statement_band",
          hero_media_asset_id: "hero-asset",
          detail_media_asset_id: "detail-asset",
          external_cta_label: "Learn more",
          external_cta_href: "https://registration.example.test/program",
          status: "active",
          sort_order: 2,
          created_at: "2026-08-01T00:00:00Z",
          updated_at: "2026-08-01T00:00:00Z",
        },
      ],
      error: null,
    });
    mockFrom.mockReturnValue(query);

    await expect(fetchPrograms(CLUB_ID)).resolves.toEqual([
      expect.objectContaining({
        id: "program-1",
        slug: "youth-academy",
        navLabel: "Academy",
        displayTitle: "Youth Academy",
        highlights: ["Technical growth", "Team environment"],
        layoutVariant: "statement_band",
        heroMediaUrl: "/media/hero-asset",
        detailMediaUrl: "/media/detail-asset",
        externalCta: {
          label: "Learn more",
          href: "https://registration.example.test/program",
        },
      }),
    ]);
    expect(mockFrom).toHaveBeenCalledWith("programs");
    // The program gallery is loaded under the same verified tenant scope.
    expect(mockFrom).toHaveBeenCalledWith("program_media");
    expect(query.in).toHaveBeenCalledWith("program_id", ["program-1"]);
    expect(query.eq).toHaveBeenCalledWith("club_id", CLUB_ID);
    expect(query.eq).toHaveBeenCalledWith("status", "active");
    expect(query.order).toHaveBeenCalledWith("sort_order", { ascending: true });
  });

  function programQueries() {
    const queries: Record<string, ReturnType<typeof chain>> = {
      programs: chain({ data: [linkedProgramRow()], error: null }),
      program_media: chain({ data: [], error: null }),
      contact_profile: chain({ data: [], error: null }),
    };
    mockFrom.mockImplementation((table: string) => queries[table]);
    return queries;
  }

  it("points a program at its open sign-up form while retaining the external fallback", async () => {
    const queries = programQueries();
    const loadForms = vi.fn(async () => new Map([[SIGNUP_FORM_ID, openForm]]));

    const program = await fetchProgramBySlug(CLUB_ID, "native-program", undefined, loadForms);
    expect(loadForms).toHaveBeenCalledExactlyOnceWith(CLUB_ID, [SIGNUP_FORM_ID]);
    expect(program?.signupForm).toEqual({ href: "/signup/native-registration", label: "Register", full: false });
    expect(program?.externalCta).toEqual({
      label: "Register",
      href: "https://registration.example.test/fallback",
    });
    for (const query of Object.values(queries)) {
      expect(query.eq).toHaveBeenCalledWith("club_id", CLUB_ID);
    }
  });

  it("marks a program's sign-up form as full without calling its sign-ups closed", async () => {
    programQueries();
    const program = await fetchProgramBySlug(CLUB_ID, "native-program", undefined, async () =>
      new Map([[SIGNUP_FORM_ID, { ...openForm, full: true }]]));
    expect(program?.signupForm).toMatchObject({ full: true });
    expect(program?.signUpsClosed).toBe(false);
  });

  it("offers no form when the owner closed the program's sign-ups", async () => {
    const queries = programQueries();
    queries.programs = chain({ data: [linkedProgramRow({ sign_ups_closed: true })], error: null });
    const program = await fetchProgramBySlug(CLUB_ID, "native-program", undefined, async () =>
      new Map([[SIGNUP_FORM_ID, openForm]]));
    expect(program?.signupForm).toBeNull();
    expect(program?.externalCta).toBeNull();
    expect(program?.signUpsClosed).toBe(true);
  });

  it("keeps a program's existing CTA when its linked form is draft, closed, archived or missing", async () => {
    programQueries();
    // The loader returns open forms only, so all four look the same here.
    const program = await fetchProgramBySlug(CLUB_ID, "native-program", undefined, async () => new Map());
    expect(program?.signupForm).toBeNull();
    expect(program?.externalCta).toEqual({
      label: "Register",
      href: "https://registration.example.test/fallback",
    });
  });

  it("never looks for forms when nothing is linked", async () => {
    const queries = programQueries();
    queries.programs = chain({ data: [linkedProgramRow({ registration_form_id: null })], error: null });
    queries.tryouts = chain({ data: [linkedTryoutRow({ registration_form_id: null })], error: null });
    const loadForms = vi.fn(async () => new Map());
    await fetchProgramBySlug(CLUB_ID, "native-program", undefined, loadForms);
    await fetchTryouts(CLUB_ID, undefined, "2026-08-01", loadForms);
    expect(loadForms).not.toHaveBeenCalled();
    expect([...new Set(mockFrom.mock.calls.map(([table]) => table))].sort()).toEqual([
      "contact_profile", "program_media", "programs", "tryouts",
    ]);
  });

  it("returns null for an unknown active program slug without dropping tenant scope", async () => {
    const query = chain({ data: [], error: null });
    mockFrom.mockReturnValue(query);

    await expect(
      fetchProgramBySlug(CLUB_ID, "removed-program"),
    ).resolves.toBeNull();
    expect(query.eq).toHaveBeenCalledWith("club_id", CLUB_ID);
    expect(query.eq).toHaveBeenCalledWith("slug", "removed-program");
    expect(query.eq).toHaveBeenCalledWith("status", "active");
  });

  it("requires an explicit UUID tenant identity for every new public query", async () => {
    await expect(fetchPrograms("" as string)).rejects.toThrow(
      /verified clubId/i,
    );
    await expect(fetchContactContent("not-a-club-id")).rejects.toThrow(
      /verified clubId/i,
    );
    await expect(fetchTryouts("" as string)).rejects.toThrow(
      /verified clubId/i,
    );
    expect(mockFrom).not.toHaveBeenCalled();
  });

  it("maps Contact's canonical profile, page copy, and existing social links", async () => {
    const queries = {
      contact_profile: chain({
        data: [
          {
            club_id: CLUB_ID,
            public_email: "hello@example.test",
            public_phone: "+1 555 0100",
            service_area: "Schaumburg, Illinois",
            hours: "",
            updated_at: "2026-08-01T00:00:00Z",
          },
        ],
        error: null,
      }),
      contact_page_content: chain({
        data: [
          {
            club_id: CLUB_ID,
            eyebrow: "Contact",
            headline: "Start a conversation.",
            intro: "Reach the club directly.",
            hero_media_asset_id: "contact-hero",
            updated_at: "2026-08-01T00:00:00Z",
          },
        ],
        error: null,
      }),
      site_social_links: chain({
        data: [
          {
            club_id: CLUB_ID,
            id: "instagram",
            label: "Instagram",
            href: "https://instagram.com/example",
            icon: "instagram",
            sort_order: 0,
            updated_at: "2026-08-01T00:00:00Z",
          },
        ],
        error: null,
      }),
    };
    mockFrom.mockImplementation(
      (table: keyof typeof queries) => queries[table],
    );

    await expect(fetchContactContent(CLUB_ID)).resolves.toMatchObject({
      profile: {
        publicEmail: "hello@example.test",
        publicPhone: "+1 555 0100",
        serviceArea: "Schaumburg, Illinois",
      },
      page: {
        eyebrow: "Contact",
        headline: "Start a conversation.",
        heroMediaUrl: "/media/contact-hero",
      },
      socialLinks: [expect.objectContaining({ id: "instagram" })],
    });
    for (const query of Object.values(queries)) {
      expect(query.eq).toHaveBeenCalledWith("club_id", CLUB_ID);
    }
  });

  it("uses registration only for safe non-closed Tryouts and otherwise fails closed to contact", async () => {
    const tryoutsQuery = chain({
      data: [
        {
          id: "tryout-open",
          club_id: CLUB_ID,
          program_id: null,
          status: "open",
          eyebrow: "Tryouts",
          headline: "Join the club",
          intro: "Open now.",
          hero_media_asset_id: null,
          eligibility_copy: "",
          what_to_expect_copy: "",
          preparation_copy: "",
          event_date: null,
          location: "",
          cost_text: "",
          cta_label: "Register",
          registration_href: "https://register.example.test",
          closed_message: "",
          sort_order: 0,
          created_at: "2026-08-01T00:00:00Z",
          updated_at: "2026-08-01T00:00:00Z",
        },
        {
          id: "tryout-unsafe",
          club_id: CLUB_ID,
          program_id: null,
          status: "upcoming",
          eyebrow: "",
          headline: "Coming soon",
          intro: "",
          hero_media_asset_id: null,
          eligibility_copy: "",
          what_to_expect_copy: "",
          preparation_copy: "",
          event_date: null,
          location: "",
          cost_text: "",
          cta_label: "Register",
          registration_href: "javascript:alert(1)",
          closed_message: "",
          sort_order: 1,
          created_at: "2026-08-01T00:00:00Z",
          updated_at: "2026-08-01T00:00:00Z",
        },
        {
          id: "tryout-closed",
          club_id: CLUB_ID,
          program_id: null,
          status: "closed",
          eyebrow: "",
          headline: "Closed",
          intro: "",
          hero_media_asset_id: null,
          eligibility_copy: "",
          what_to_expect_copy: "",
          preparation_copy: "",
          event_date: null,
          location: "",
          cost_text: "",
          cta_label: "Register",
          registration_href: "https://register.example.test/closed",
          closed_message: "Registration is closed.",
          sort_order: 2,
          created_at: "2026-08-01T00:00:00Z",
          updated_at: "2026-08-01T00:00:00Z",
        },
      ],
      error: null,
    });
    const contactQuery = chain({
      data: [{ public_email: "tryouts@example.test" }],
      error: null,
    });
    mockFrom.mockImplementation((table: string) =>
      table === "tryouts" ? tryoutsQuery : contactQuery,
    );

    const result = await fetchTryouts(CLUB_ID);
    expect(result.map((tryout) => tryout.action)).toEqual([
      {
        kind: "registration",
        label: "Register",
        href: "https://register.example.test",
      },
      {
        kind: "contact",
        label: "Contact the club",
        href: "mailto:tryouts@example.test",
      },
      {
        kind: "contact",
        label: "Contact the club",
        href: "mailto:tryouts@example.test",
      },
    ]);
    expect(tryoutsQuery.eq).toHaveBeenCalledWith("club_id", CLUB_ID);
    expect(contactQuery.eq).toHaveBeenCalledWith("club_id", CLUB_ID);
    expect(result.every((tryout) => tryout.signupForm === null)).toBe(
      true,
    );
  });

  it("points a tryout at its open sign-up form but never overrides a closed event", async () => {
    const queries = {
      tryouts: chain({
        data: [
          linkedTryoutRow(),
          linkedTryoutRow({ id: "tryout-closed-native", status: "closed" }),
        ],
        error: null,
      }),
      contact_profile: chain({
        data: [{ public_email: "tryouts@example.test" }],
        error: null,
      }),
    };
    mockFrom.mockImplementation(
      (table: keyof typeof queries) => queries[table],
    );

    const [openTryout, closedTryout] = await fetchTryouts(CLUB_ID, undefined, undefined, async () =>
      new Map([[SIGNUP_FORM_ID, openForm]]));
    expect(openTryout.signupForm).toEqual({ href: "/signup/native-registration", label: "Register", full: false });
    expect(openTryout.costText).toBe("$130");
    expect(openTryout.action).toEqual({
      kind: "registration",
      label: "Register",
      href: "https://registration.example.test/fallback",
    });
    expect(closedTryout.signupForm).toBeNull();
    expect(closedTryout.action).toEqual({
      kind: "contact",
      label: "Contact the club",
      href: "mailto:tryouts@example.test",
    });
  });

  it.each([
    ["Programs", () => fetchPrograms(CLUB_ID)],
    ["Contact", () => fetchContactContent(CLUB_ID)],
    ["Tryouts", () => fetchTryouts(CLUB_ID)],
  ])(
    "fails closed when the %s public query returns an error",
    async (_name, action) => {
      mockFrom.mockReturnValue(
        chain({ data: null, error: { message: "public content unavailable" } }),
      );
      await expect(action()).rejects.toThrow(/public content unavailable/);
    },
  );
});

describe("DCFC-204 protected mutation schemas", () => {
  it.each([
    [
      "programs",
      {
        slug: "youth-academy",
        display_title: "Youth Academy",
        highlights: ["Technical growth"],
        layout_variant: "statement_band",
        external_cta_href: "https://registration.example.test",
      },
    ],
    [
      "contact_profile",
      {
        public_email: "hello@example.test",
        public_phone: "+1 555 0100",
        service_area: "Schaumburg, Illinois",
      },
    ],
    [
      "contact_page_content",
      {
        eyebrow: "Contact",
        headline: "Start a conversation.",
        hero_media_asset_id: null,
      },
    ],
    [
      "tryouts",
      {
        status: "upcoming",
        event_date: null,
        registration_href: "mailto:tryouts@example.test",
      },
    ],
  ])("accepts a typed %s mutation payload", (table, payload) => {
    expect(
      adminDataRequestSchema.safeParse({
        table,
        operation: "insert",
        payload,
      }).success,
    ).toBe(true);
  });

  it.each([
    ["programs", { slug: "bad slug", display_title: "Bad" }],
    ["programs", { slug: "valid", display_title: "Bad", unknown: true }],
    ["programs", { registration_form_id: "not-a-uuid" }],
    ["contact_profile", { public_email: "not-an-email" }],
    ["contact_profile", { public_phone: "javascript:alert(1)" }],
    ["tryouts", { status: "accepting-payments" }],
    ["tryouts", { registration_form_id: "not-a-uuid" }],
    ["tryouts", { registration_href: "javascript:alert(1)" }],
    ["tryouts", { registration_href: "//evil.example/registration" }],
    ["tryouts", { registration_href: "/\\evil.example/registration" }],
    ["tryouts", { registration_href: "https:evil.example/registration" }],
  ])("rejects an invalid table-specific %s payload", (table, payload) => {
    expect(
      adminDataRequestSchema.safeParse({
        table,
        operation: "update",
        payload,
      }).success,
    ).toBe(false);
  });

  it("requires a payload for new-domain insert, update, and upsert operations", () => {
    for (const operation of ["insert", "update", "upsert"] as const) {
      expect(
        adminDataRequestSchema.safeParse({ table: "programs", operation })
          .success,
      ).toBe(false);
    }
  });

  it("preserves tenant, membership, and lifecycle checks without tier gating", async () => {
    await expect(
      authorizeMutation({
        club: clubs.alpha,
        userId: USER_IDS.adminAal2,
        memberships,
        aal: "aal2",
        feature: "contact",
        payload: { public_email: "hello@example.test" },
      }),
    ).resolves.toMatchObject({ clubId: CLUB_ID });

    for (const feature of ["programs", "tryouts"]) {
      await expect(
        authorizeMutation({
          club: clubs.alpha,
          userId: USER_IDS.adminAal2,
          memberships,
          aal: "aal2",
          feature,
          payload: {},
        }),
      ).resolves.toMatchObject({ clubId: CLUB_ID });
    }

    await expect(
      authorizeMutation({
        club: { ...clubs.alpha, lifecycle: "archived" },
        userId: USER_IDS.adminAal2,
        memberships,
        aal: "aal2",
        feature: "contact",
        payload: {},
      }),
    ).rejects.toMatchObject({ code: "CLUB_ARCHIVED" });

    await expect(
      authorizeMutation({
        club: clubs.alpha,
        userId: USER_IDS.ownerAal1,
        memberships,
        aal: "aal1",
        feature: "contact",
        payload: {},
      }),
    ).resolves.toMatchObject({ clubId: CLUB_ID });

    await expect(
      authorizeMutation({
        club: clubs.alpha,
        userId: USER_IDS.unaffiliated,
        memberships,
        aal: "aal2",
        feature: "contact",
        payload: {},
      }),
    ).rejects.toMatchObject({ code: "MEMBERSHIP_REQUIRED" });

    await expect(
      authorizeMutation({
        club: clubs.alpha,
        userId: USER_IDS.adminAal2,
        memberships,
        aal: "aal2",
        feature: "contact",
        payload: { club_id: clubs.bravo.id },
      }),
    ).rejects.toMatchObject({ code: "UNTRUSTED_TENANT_INPUT" });
  });

  it("keeps the server mutation route on the verified authorization boundary", async () => {
    const source = await readFile(
      resolve(process.cwd(), "app/api/admin/data/route.ts"),
      "utf8",
    );
    for (const requiredBoundary of [
      "requireFreshClubSession(supabase)",
      "getClubContext({",
      "authorizeMutation({",
      "ADMIN_TABLE_FEATURES[parsed.data.table]",
      "club_id: clubId",
    ]) {
      expect(source).toContain(requiredBoundary);
    }
  });
});
