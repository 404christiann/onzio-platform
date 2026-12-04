import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const tenantState = vi.hoisted(() => ({
  runtimeAccess: "suspended" as string,
  clubAccess: null as Array<{ public_site: string; admin: string; reason: string }> | null,
  rpcError: null as { message: string } | null,
}));

vi.mock("@supabase/ssr", () => ({
  createServerClient: () => {
    const clubQuery = {
      select: () => clubQuery,
      eq: () => clubQuery,
      maybeSingle: async () => ({
        data: {
          id: "11111111-1111-4111-8111-111111111111",
          slug: "alpha",
          lifecycle: "active",
          public_access: "live",
        },
      }),
    };

    return {
      auth: {
        getUser: async () => ({
          data: { user: { id: "22222222-2222-4222-8222-222222222222" } },
        }),
      },
      schema: () => ({
        from: () => clubQuery,
        rpc: async (fn: string) => {
          if (fn === "get_club_runtime_access") {
            return { data: tenantState.runtimeAccess, error: null };
          }
          if (fn === "club_access") {
            return { data: tenantState.clubAccess, error: tenantState.rpcError };
          }
          return { data: null, error: { message: `unexpected rpc ${fn}` } };
        },
      }),
    };
  },
}));

import { middleware } from "@/middleware";

const adminRequest = (pathname: string) =>
  new NextRequest(`http://alpha.localhost${pathname}`, {
    headers: { host: "alpha.localhost" },
  });

describe("middleware: operator hold does not redirect to Payments", () => {
  beforeEach(() => {
    tenantState.runtimeAccess = "suspended";
    tenantState.clubAccess = null;
    tenantState.rpcError = null;
  });

  it("leaves the owner on the admin route when club_access reason is operator_hold", async () => {
    tenantState.clubAccess = [
      { public_site: "closed", admin: "billing_only", reason: "operator_hold" },
    ];

    const response = await middleware(adminRequest("/admin/roster"));

    expect(response.status).not.toBe(303);
    expect(response.headers.get("location")).toBeNull();
  });

  it("still redirects a billing-suspended club to /admin/payments", async () => {
    tenantState.clubAccess = [
      { public_site: "closed", admin: "billing_only", reason: "suspended" },
    ];

    const response = await middleware(adminRequest("/admin/roster"));

    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(
      "http://alpha.localhost/admin/payments",
    );
  });

  it("still redirects when club_access cannot be read", async () => {
    tenantState.clubAccess = null;
    tenantState.rpcError = { message: "unavailable" };

    const response = await middleware(adminRequest("/admin/roster"));

    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(
      "http://alpha.localhost/admin/payments",
    );
  });

  it("still 404s the public site under an operator hold", async () => {
    tenantState.clubAccess = [
      { public_site: "closed", admin: "billing_only", reason: "operator_hold" },
    ];

    const response = await middleware(
      new NextRequest("http://alpha.localhost/", {
        headers: { host: "alpha.localhost" },
      }),
    );

    expect(response.status).toBe(404);
  });
});
