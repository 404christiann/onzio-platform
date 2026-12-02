import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

// PR 1a: public club page GET/HEAD never touches the session. Scoped by host + path + method,
// not by whether the browser sent a cookie. club_public_access still runs every request.

const CLUB_HOST = "club.localhost";
const APP_HOST = "onzio-platform-abc123.vercel.app";
const PREVIEW_HOST = "onzio-platform-git-rc-preview-404christianns-projects.vercel.app";

const state = vi.hoisted(() => ({
  getUser: vi.fn(),
  setAllCalled: false,
  rpcCalls: [] as string[],
  domainLookups: 0,
  slugLookups: 0,
  access: "live" as unknown,
}));

const CLUB = {
  id: "33333333-3333-4333-8333-333333333333",
  slug: "club",
  lifecycle: "active",
  public_access: "live",
};

// onzio.club_public_access row for a customer club's stored public_access.
const publicAccessRow = vi.hoisted(() => (access: unknown) =>
  access === "live"
    ? { public_site: "open", indexable: true, billing_locked: false }
    : access === "grace"
      ? { public_site: "open", indexable: false, billing_locked: false }
      : access === "preview"
        ? { public_site: "prelaunch", indexable: false, billing_locked: false }
        : { public_site: "closed", indexable: false, billing_locked: true });

vi.mock("@supabase/ssr", () => ({
  createServerClient: () => ({
    auth: { getUser: state.getUser },
    schema: () => ({
      from: (table: string) => {
        const filters: Record<string, unknown> = {};
        const query = {
          select: () => query,
          eq: (column: string, value: unknown) => {
            filters[column] = value;
            return query;
          },
          not: () => query,
          maybeSingle: async () => {
            if (table === "clubs") {
              state.slugLookups += 1;
              return { data: CLUB };
            }
            if (table === "club_domains") {
              state.domainLookups += 1;
              return filters.hostname === "club.example"
                ? { data: { is_primary: true, clubs: CLUB } }
                : { data: null };
            }
            return { data: null };
          },
        };
        return query;
      },
      rpc: (name: string) => {
        state.rpcCalls.push(name);
        const result =
          name === "club_public_access"
            ? { data: [publicAccessRow(state.access)], error: null }
            : { data: null, error: null };
        return Object.assign(Promise.resolve(result), { maybeSingle: async () => result });
      },
    }),
  }),
}));

import { isPublicClubPageRequest, middleware, shouldSkipPublicAuth } from "@/middleware";
import { resetPublicTenantCache } from "@/lib/public-tenant-cache";

function request(pathname: string, method = "GET", host = CLUB_HOST, cookie?: string) {
  const headers: Record<string, string> = { host };
  if (cookie) headers.cookie = cookie;
  return new NextRequest(`https://${host}${pathname}`, { headers, method });
}

const SESSION_COOKIE = "sb-localhost-auth-token=base64-eyJhY2Nlc3NfdG9rZW4iOiJ4In0";

describe("public club page auth skip (middleware)", () => {
  beforeEach(() => {
    resetPublicTenantCache();
    state.getUser.mockReset();
    state.getUser.mockResolvedValue({ data: { user: null } });
    state.rpcCalls = [];
    state.access = "live";
    vi.stubEnv("ONZIO_ENVIRONMENT", "production");
  });
  afterEach(() => vi.unstubAllEnvs());

  it.each(["/", "/schedule", "/roster", "/programs/fall", "/_clubs/club", "/_clubs/club/schedule"])(
    "GET %s on a club host does not call getUser and sets no cookie",
    async (pathname) => {
      const response = await middleware(request(pathname));
      expect(response.status).toBe(200);
      expect(state.getUser).not.toHaveBeenCalled();
      expect(response.headers.get("set-cookie")).toBeNull();
      expect(state.rpcCalls).toContain("get_club_runtime_access");
    },
  );

  it("HEAD / does not call getUser and sets no cookie", async () => {
    const response = await middleware(request("/", "HEAD"));
    expect(response.status).toBe(200);
    expect(state.getUser).not.toHaveBeenCalled();
    expect(response.headers.get("set-cookie")).toBeNull();
  });

  it("GET / with a session cookie still skips getUser (host/path/method, not anonymity)", async () => {
    const response = await middleware(request("/", "GET", CLUB_HOST, SESSION_COOKIE));
    expect(response.status).toBe(200);
    expect(state.getUser).not.toHaveBeenCalled();
    expect(response.headers.get("set-cookie")).toBeNull();
    expect(response.headers.get("x-middleware-rewrite")).toContain("/_clubs/club");
  });

  it("GET /r/<sponsorId> with a session runs auth and forwards the user id", async () => {
    const userId = "44444444-4444-4444-8444-444444444444";
    state.getUser.mockResolvedValue({ data: { user: { id: userId } } });
    const response = await middleware(
      request("/r/55555555-5555-4555-8555-555555555555", "GET", "club.example", SESSION_COOKIE),
    );
    expect(state.getUser).toHaveBeenCalled();
    expect(response.headers.get("x-middleware-request-x-onzio-user-id")).toBe(userId);
  });

  it("a verified club_domains host skips too", async () => {
    const response = await middleware(request("/", "GET", "club.example"));
    expect(response.status).toBe(200);
    expect(state.getUser).not.toHaveBeenCalled();
  });

  it("the Rose City preview host skips for public pages", async () => {
    vi.stubEnv("RC_PREVIEW_UNHOLD", "1");
    vi.stubEnv("VERCEL_ENV", "preview");
    vi.stubEnv("RC_PREVIEW_HOST", PREVIEW_HOST);
    const response = await middleware(request("/", "GET", PREVIEW_HOST));
    expect(response.status).toBe(200);
    expect(state.getUser).not.toHaveBeenCalled();
  });

  it("a suspended club is still 404 on the skip path (runtime access is live)", async () => {
    state.access = "suspended";
    const response = await middleware(request("/"));
    expect(response.status).toBe(404);
    expect(state.getUser).not.toHaveBeenCalled();
    expect(state.rpcCalls).toContain("get_club_runtime_access");
  });

  it.each(["/admin", "/admin/login", "/admin/roster"])("GET %s on the same club host still calls getUser", async (pathname) => {
    await middleware(request(pathname));
    expect(state.getUser).toHaveBeenCalledTimes(1);
  });

  it("POST /api/register still calls getUser", async () => {
    await middleware(request("/api/register", "POST"));
    expect(state.getUser).toHaveBeenCalledTimes(1);
  });

  it("POST on a public page path still calls getUser", async () => {
    await middleware(request("/", "POST"));
    expect(state.getUser).toHaveBeenCalledTimes(1);
  });

  it("an app/vercel host that is not a club domain keeps today's behavior (getUser runs)", async () => {
    const response = await middleware(request("/", "GET", APP_HOST, SESSION_COOKIE));
    expect(response.status).toBe(404);
    expect(state.getUser).toHaveBeenCalledTimes(1);
  });
});

describe("public tenant identity cache", () => {
  beforeEach(() => {
    resetPublicTenantCache();
    state.getUser.mockReset();
    state.getUser.mockResolvedValue({ data: { user: null } });
    state.rpcCalls = [];
    state.access = "live";
    state.domainLookups = 0;
    state.slugLookups = 0;
    vi.stubEnv("ONZIO_ENVIRONMENT", "production");
    vi.stubEnv("ONZIO_TENANT_CACHE_IN_TEST", "1");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    resetPublicTenantCache();
  });

  it("looks the host up once but calls get_club_runtime_access every request", async () => {
    await middleware(request("/", "GET", "club.example"));
    await middleware(request("/schedule", "GET", "club.example"));
    expect(state.domainLookups).toBe(1);
    expect(state.rpcCalls.filter((name) => name === "get_club_runtime_access")).toHaveLength(2);
  });

  it("does not cache a miss", async () => {
    await middleware(request("/", "GET", "unknown.example"));
    await middleware(request("/", "GET", "unknown.example"));
    expect(state.domainLookups).toBe(2);
  });

  it("only public GET/HEAD reads the cache; admin bypasses it", async () => {
    await middleware(request("/", "GET", "club.example"));
    expect(state.domainLookups).toBe(1);
    await middleware(request("/admin", "GET", "club.example"));
    expect(state.domainLookups).toBe(2);
    await middleware(request("/schedule", "GET", "club.example"));
    expect(state.domainLookups).toBe(2);
  });

  it("expires after the TTL", async () => {
    vi.useFakeTimers();
    try {
      await middleware(request("/", "GET", "club.example"));
      vi.advanceTimersByTime(20_000);
      await middleware(request("/", "GET", "club.example"));
      expect(state.domainLookups).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("shouldSkipPublicAuth", () => {
  const club = { slug: "club", via: "domain" as const };

  it("skips GET/HEAD of public paths and internal club paths for a real club host", () => {
    expect(shouldSkipPublicAuth({ method: "GET", pathname: "/", tenant: club })).toBe(true);
    expect(shouldSkipPublicAuth({ method: "HEAD", pathname: "/schedule", tenant: { slug: "club", via: "slug" } })).toBe(true);
    expect(shouldSkipPublicAuth({ method: "GET", pathname: "/_clubs/club/roster", tenant: club })).toBe(true);
  });

  it("never skips sponsor click redirects (auth must run for isStaff)", () => {
    const id = "55555555-5555-4555-8555-555555555555";
    expect(shouldSkipPublicAuth({ method: "GET", pathname: `/r/${id}`, tenant: club })).toBe(false);
    expect(shouldSkipPublicAuth({ method: "GET", pathname: `/_clubs/club/r/${id}`, tenant: club })).toBe(false);
    expect(isPublicClubPageRequest("GET", `/r/${id}`, null)).toBe(false);
    expect(isPublicClubPageRequest("GET", `/_clubs/club/r/${id}`, "club")).toBe(false);
  });

  it("never skips other methods, admin, api, other tenants' internal paths, the rpc fallback or no tenant", () => {
    expect(shouldSkipPublicAuth({ method: "POST", pathname: "/", tenant: club })).toBe(false);
    expect(shouldSkipPublicAuth({ method: "GET", pathname: "/admin", tenant: club })).toBe(false);
    expect(shouldSkipPublicAuth({ method: "GET", pathname: "/admin/payments", tenant: club })).toBe(false);
    expect(shouldSkipPublicAuth({ method: "GET", pathname: "/api/stripe/checkout", tenant: club })).toBe(false);
    expect(shouldSkipPublicAuth({ method: "GET", pathname: "/_clubs/other/roster", tenant: club })).toBe(false);
    expect(shouldSkipPublicAuth({ method: "GET", pathname: "/", tenant: { slug: "club", via: "rpc" } })).toBe(false);
    expect(shouldSkipPublicAuth({ method: "GET", pathname: "/", tenant: null })).toBe(false);
  });

  it("isPublicClubPageRequest pre-filters by method and path before the tenant is known", () => {
    expect(isPublicClubPageRequest("GET", "/", null)).toBe(true);
    expect(isPublicClubPageRequest("GET", "/_clubs/anything", null)).toBe(true);
    expect(isPublicClubPageRequest("POST", "/", null)).toBe(false);
    expect(isPublicClubPageRequest("GET", "/admin", null)).toBe(false);
    expect(isPublicClubPageRequest("GET", "/api/register", null)).toBe(false);
  });
});
