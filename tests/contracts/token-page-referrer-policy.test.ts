import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { FAKE_TOKEN } from "@/tests/helpers/fake-secrets";

// The signup status and waiver pages have a private token in the path. The browser must not send
// their address anywhere as a referrer, whatever the middleware answers with.

const TOKEN = FAKE_TOKEN;

const state = vi.hoisted(() => ({ club: null as Record<string, unknown> | null, access: "live" }));

vi.mock("@supabase/ssr", () => ({
  createServerClient: () => ({
    auth: { getUser: async () => ({ data: { user: null } }) },
    schema: () => ({
      from: (table: string) => {
        const query = {
          select: () => query,
          eq: () => query,
          not: () => query,
          maybeSingle: async () => ({ data: table === "clubs" ? state.club : state.club && { clubs: state.club, is_primary: true } }),
        };
        return query;
      },
      rpc: (name: string) => {
        const result = { data: name === "get_club_runtime_access" ? state.access : null, error: null };
        return Object.assign(Promise.resolve(result), { maybeSingle: async () => result });
      },
    }),
  }),
}));

import { middleware } from "@/middleware";

const run = (host: string, path: string, method = "GET") =>
  middleware(new NextRequest(`https://${host}${path}`, { headers: { host }, method }));

beforeEach(() => {
  state.club = { id: "33333333-3333-4333-8333-333333333333", slug: "club", lifecycle: "active", public_access: "live" };
  state.access = "live";
});

// A new host per case: resolved tenants are cached by hostname.
let hosts = 0;
const customDomain = () => `www.club-${(hosts += 1)}.example.test`;

describe.each([
  ["signup status", `/signup/status/${TOKEN}`],
  ["waiver", `/waiver/${TOKEN}`],
])("Referrer-Policy on the %s page", (_label, path) => {
  it("is no-referrer on a club custom domain, which rewrites to the internal route", async () => {
    const response = await run(customDomain(), `${path}?checkout=success`);
    expect(response.headers.get("x-middleware-rewrite")).toContain(`/_clubs/club${path}`);
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
  });

  it.each([`/_clubs/club${path}`, `/%5Fclubs/club${path}`, `/%5fclubs/club${path}`, `${path}/`, `${path}/extra`])(
    "is no-referrer on %s",
    async (variant) => {
      expect((await run("club.localhost", variant)).headers.get("referrer-policy")).toBe("no-referrer");
    },
  );

  it("is no-referrer on a 404: held site, unknown host, another club's internal path", async () => {
    state.access = "preview";
    const held = await run(customDomain(), path);
    state.access = "live";
    const otherClub = await run("club.localhost", `/_clubs/other${path}`);
    state.club = null;
    const unknown = await run(customDomain(), path);

    for (const response of [held, otherClub, unknown]) {
      expect(response.status).toBe(404);
      expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    }
  });
});

describe("Referrer-Policy everywhere else", () => {
  it.each(["/", "/signup/summer-camp", "/signup/waiver", "/news", "/news/waiver", "/programs/waiver", "/admin/signups/waivers", "/api/waivers/sign", "/api/t"])(
    "leaves %s on the browser default",
    async (path) => {
      expect((await run(customDomain(), path)).headers.get("referrer-policy")).toBeNull();
    },
  );
});
