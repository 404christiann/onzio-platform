import { beforeEach, describe, expect, it, vi } from "vitest";
import { ContractError } from "@/lib/contract-error";

const mocks = vi.hoisted(() => ({
  createClient: vi.fn(),
  requireFreshClubSession: vi.fn(),
  getClubContext: vi.fn(),
  readAdminPortal: vi.fn(),
}));
vi.mock("@/lib/supabase-server", () => ({ createClient: mocks.createClient }));
vi.mock("@/lib/auth-session", () => ({ requireFreshClubSession: mocks.requireFreshClubSession }));
vi.mock("@/lib/club-context", () => ({ getClubContext: mocks.getClubContext }));
vi.mock("@/lib/admin-portal", () => ({ readAdminPortal: mocks.readAdminPortal }));

import {
  ADMIN_ROUTE_MANIFEST,
  SIGNUPS_V2_FLAG,
  canSeeSignupsV2,
  getVisibleAdminNavigation,
  getVisibleAdminRoutes,
  type AdminRouteAccessContext,
} from "@/lib/admin-route-manifest";
import { isUuid, requireSignupsAdminAuthorization, resolveOperationId } from "@/lib/signups/admin-auth";

const CLUB_ID = "11111111-1111-4111-8111-111111111111";
const USER_ID = "22222222-2222-4222-8222-222222222222";
const supabase = { marker: "user-scoped" };

function club(overrides: Record<string, unknown> = {}) {
  return {
    id: CLUB_ID,
    slug: "alpha",
    name: "Alpha FC",
    lifecycle: "active",
    publicAccess: "live",
    kind: "customer",
    role: "owner",
    storeEnabled: true,
    presentationTemplateKey: "academy@1",
    ...overrides,
  };
}

function request(init: { method?: string; headers?: Record<string, string> } = {}) {
  return new Request("https://alpha.example/api/admin/signups/forms", {
    method: init.method ?? "GET",
    headers: { host: "alpha.example", ...init.headers },
  });
}

async function denial(promise: ReturnType<typeof requireSignupsAdminAuthorization>) {
  const result = await promise;
  if (result.ok) throw new Error("expected a denial");
  return { status: result.response.status, code: (await result.response.json()).error.code as string };
}

beforeEach(() => {
  mocks.createClient.mockResolvedValue(supabase);
  mocks.requireFreshClubSession.mockResolvedValue({ userId: USER_ID });
  mocks.getClubContext.mockResolvedValue(club());
  mocks.readAdminPortal.mockResolvedValue({ portal: "classic", flags: { signups_v2: true }, timeZone: "UTC", timeZoneConfirmed: true });
});

describe("requireSignupsAdminAuthorization", () => {
  it("passes an owner or admin of a flagged club and returns the user-scoped client", async () => {
    for (const role of ["owner", "admin"]) {
      mocks.getClubContext.mockResolvedValue(club({ role }));
      const result = await requireSignupsAdminAuthorization(request(), { requireContentMutation: true });
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.context.supabase).toBe(supabase);
        expect(result.context.userId).toBe(USER_ID);
        expect(result.context.club.id).toBe(CLUB_ID);
      }
    }
    expect(mocks.getClubContext).toHaveBeenCalledWith({ hostname: "alpha.example", userId: USER_ID });
    expect(mocks.readAdminPortal).toHaveBeenCalledWith(supabase, CLUB_ID);
  });

  it.each(["AUTHENTICATION_REQUIRED", "SESSION_EXPIRED"])("answers 401 %s for a missing or stale session", async (code) => {
    mocks.requireFreshClubSession.mockRejectedValue(new ContractError(code));
    expect(await denial(requireSignupsAdminAuthorization(request()))).toEqual({ status: 401, code });
    expect(mocks.getClubContext).not.toHaveBeenCalled();
  });

  it("answers 401 AUTHENTICATION_REQUIRED for an unexpected session failure", async () => {
    mocks.requireFreshClubSession.mockRejectedValue(new Error("network"));
    expect(await denial(requireSignupsAdminAuthorization(request()))).toEqual({ status: 401, code: "AUTHENTICATION_REQUIRED" });
  });

  it("answers 403 for an unknown or archived club", async () => {
    mocks.getClubContext.mockRejectedValue(new ContractError("UNKNOWN_TENANT"));
    expect(await denial(requireSignupsAdminAuthorization(request()))).toEqual({ status: 403, code: "CLUB_UNAVAILABLE" });
    mocks.getClubContext.mockResolvedValue(club({ lifecycle: "archived" }));
    expect(await denial(requireSignupsAdminAuthorization(request()))).toEqual({ status: 403, code: "CLUB_UNAVAILABLE" });
  });

  it.each([null, "editor", "member", "viewer"])("answers 403 FORBIDDEN for role %j", async (role) => {
    mocks.getClubContext.mockResolvedValue(club({ role }));
    expect(await denial(requireSignupsAdminAuthorization(request()))).toEqual({ status: 403, code: "FORBIDDEN" });
    expect(await denial(requireSignupsAdminAuthorization(request(), { requireContentMutation: true }))).toEqual({ status: 403, code: "FORBIDDEN" });
    expect(mocks.readAdminPortal).not.toHaveBeenCalled();
  });

  it("blocks writes, not reads, while the club cannot change content", async () => {
    mocks.getClubContext.mockResolvedValue(club({ publicAccess: "suspended" }));
    expect(await denial(requireSignupsAdminAuthorization(request(), { requireContentMutation: true })))
      .toEqual({ status: 403, code: "CONTENT_MUTATION_FORBIDDEN" });
    expect((await requireSignupsAdminAuthorization(request())).ok).toBe(true);
  });

  it.each([{}, { signups_v2: false }, { sponsor_insights: true }])("answers 404 SIGNUPS_V2_DISABLED for flags %j", async (flags) => {
    mocks.readAdminPortal.mockResolvedValue({ portal: "classic", flags, timeZone: "UTC", timeZoneConfirmed: true });
    expect(await denial(requireSignupsAdminAuthorization(request()))).toEqual({ status: 404, code: "SIGNUPS_V2_DISABLED" });
    expect(await denial(requireSignupsAdminAuthorization(request(), { requireContentMutation: true })))
      .toEqual({ status: 404, code: "SIGNUPS_V2_DISABLED" });
  });

  it("refuses a cross-site write before reading anything", async () => {
    const badHeaders: Record<string, string>[] = [{ origin: "https://evil.example" }, { "sec-fetch-site": "cross-site" }];
    for (const headers of badHeaders) {
      expect(await denial(requireSignupsAdminAuthorization(request({ method: "POST", headers }), { requireContentMutation: true })))
        .toEqual({ status: 403, code: "FORBIDDEN" });
    }
    expect(mocks.createClient).not.toHaveBeenCalled();
    const sameSite = await requireSignupsAdminAuthorization(
      request({ method: "POST", headers: { origin: "https://alpha.example", "sec-fetch-site": "same-origin" } }),
      { requireContentMutation: true },
    );
    expect(sameSite.ok).toBe(true);
  });

  it("sends no-store on every denial", async () => {
    mocks.requireFreshClubSession.mockRejectedValue(new ContractError("SESSION_EXPIRED"));
    const result = await requireSignupsAdminAuthorization(request());
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.response.headers.get("Cache-Control")).toBe("no-store");
  });
});

describe("operation ids", () => {
  it("keeps a client operation id and generates one when absent", () => {
    expect(resolveOperationId("AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA")).toBe("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa");
    expect(isUuid(resolveOperationId(undefined))).toBe(true);
    expect(isUuid(resolveOperationId(null))).toBe(true);
    expect(resolveOperationId("retry-1")).toBeNull();
    expect(resolveOperationId(42)).toBeNull();
  });
});

describe("Sign-ups v2 navigation gate", () => {
  const base: AdminRouteAccessContext = {
    role: "owner",
    presentationTemplateKey: "academy@1",
    isBillingAuthorized: true,
    canMutateContent: true,
    storeEnabled: true,
  };
  const ids = (context: AdminRouteAccessContext) => getVisibleAdminRoutes(context).map((route) => route.id);
  const navIds = (context: AdminRouteAccessContext) =>
    getVisibleAdminNavigation(context).flatMap((entry) => (entry.type === "link" ? [entry.route.id] : entry.routes.map((route) => route.id)));

  it("uses the signups_v2 flag", () => {
    expect(SIGNUPS_V2_FLAG).toBe("signups_v2");
    expect(ADMIN_ROUTE_MANIFEST.find((route) => route.id === "signups")).toMatchObject({ label: "Sign-ups", href: "/admin/signups", groupId: null });
  });

  const hiddenCases: Array<[string, AdminRouteAccessContext["adminFlags"]]> = [
    ["no flags", undefined],
    ["empty flags", {}],
    ["flag off", { signups_v2: false }],
    ["other flags only", { sponsor_insights: true }],
  ];

  it.each(hiddenCases)("hides Sign-ups from the sidebar and search with %s", (_name, adminFlags) => {
    for (const role of ["owner", "admin"] as const) {
      const context = { ...base, role, adminFlags };
      expect(canSeeSignupsV2(context)).toBe(false);
      expect(ids(context)).not.toContain("signups");
      expect(navIds(context)).not.toContain("signups");
    }
  });

  it("shows Sign-ups where Registrations was for an owner or admin of a flagged club", () => {
    for (const role of ["owner", "admin"] as const) {
      const context = { ...base, role, adminFlags: { signups_v2: true } };
      expect(canSeeSignupsV2(context)).toBe(true);
      const nav = navIds(context);
      expect(nav).not.toContain("registrations");
      expect(nav.indexOf("signups")).toBe(navIds({ ...base, role, adminFlags: {} }).indexOf("registrations"));
      expect(getVisibleAdminRoutes(context).find((route) => route.id === "signups")?.searchKeywords).toContain("ways to pay");
    }
  });

  it("never shows Sign-ups without an owner or admin role", () => {
    const context = { ...base, role: null, adminFlags: { signups_v2: true } };
    expect(canSeeSignupsV2(context)).toBe(false);
    expect(ids(context)).toEqual([]);
  });

  // SIGNUPS P8 (M2 switch): turning the flag on swaps legacy Registrations for Sign-ups and nothing else.
  it("replaces Registrations with Sign-ups and leaves every other route unchanged when the flag turns on", () => {
    const without = navIds({ ...base, adminFlags: {} });
    const withFlag = navIds({ ...base, adminFlags: { signups_v2: true } });
    expect(without).toContain("registrations");
    expect(without).not.toContain("signups");
    expect(withFlag).toContain("signups");
    expect(withFlag).not.toContain("registrations");
    expect(withFlag.filter((id) => id !== "signups")).toEqual(without.filter((id) => id !== "registrations"));
    expect(getVisibleAdminRoutes({ ...base, adminFlags: { signups_v2: true } }).find((route) => route.id === "signups")?.href).toBe(
      "/admin/signups",
    );
  });
});
