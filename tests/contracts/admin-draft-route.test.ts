import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  enable: vi.fn(),
  disable: vi.fn(),
}));

vi.mock("next/headers", () => ({
  draftMode: async () => ({ enable: mocks.enable, disable: mocks.disable }),
}));
vi.mock("@/lib/supabase-server", () => ({ createClient: async () => ({}) }));
vi.mock("@/lib/auth-session", () => ({ requireFreshClubSession: async () => ({ userId: "user-1" }) }));
vi.mock("@/lib/club-context", () => ({ getClubContext: async () => ({ role: "admin" }) }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw Object.assign(new Error("NEXT_REDIRECT"), { to });
  },
}));

import { GET } from "@/app/api/admin/draft/route";

const ORIGIN = "https://club.example";

// Build the URL from a raw query string so decoding matches production.
async function call(rawRedirect?: string) {
  const query = rawRedirect === undefined ? "mode=enable" : "mode=enable&redirect=" + rawRedirect;
  const request = new Request(ORIGIN + "/api/admin/draft?" + query, { headers: { host: "club.example" } });
  try {
    const response = await GET(request);
    return { redirectedTo: null as string | null, response };
  } catch (error) {
    const to = (error as { to?: string }).to;
    if (typeof to !== "string") throw error;
    return { redirectedTo: to, response: null };
  }
}

beforeEach(() => vi.clearAllMocks());

describe("draft route redirect", () => {
  it("returns JSON when no redirect is given", async () => {
    const { response, redirectedTo } = await call();
    expect(redirectedTo).toBeNull();
    expect(response?.status).toBe(200);
    expect(await response?.json()).toEqual({ draft: true });
  });

  it.each([
    ["/club/about", "/club/about"],
    ["/club/about?x=1", "/club/about?x=1"],
    [encodeURIComponent("/club/about?x=1"), "/club/about?x=1"],
    [encodeURIComponent(ORIGIN + "/club/about"), null],
  ])("redirects %s to a same-origin path (or is rejected)", async (raw, expected) => {
    const { redirectedTo } = await call(raw);
    // A full same-origin URL does not start with "/", so it is rejected rather than followed.
    expect(redirectedTo).toBe(expected);
  });

  it.each([
    "/%09/evil.com",
    "/%0a/evil.com",
    "/%0d/evil.com",
    "//evil.com",
    "/\\evil.com",
    "/%2F%2Fevil.com",
    "/%5Cevil.com",
    "https://evil.com/",
    "http://evil.com",
    "//evil.com/path",
    "/\\/evil.com",
    "/foo/..///evil.com",
    "/%20/evil.com",
    "https://user:pw@club.example/x",
  ])("never redirects %s", async (raw) => {
    const { redirectedTo, response } = await call(raw);
    expect(redirectedTo).toBeNull();
    expect(response?.headers.get("location")).toBeNull();
    expect(response?.status).toBe(200);
  });
});
