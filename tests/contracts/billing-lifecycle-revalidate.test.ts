import { beforeEach, describe, expect, it, vi } from "vitest";

// runBillingLifecycle only gets counts back from the SQL RPC, so when it suspended clubs it looks up
// which ones (from the audit rows the RPC wrote) and drops each one's cached public pages.
const mocks = vi.hoisted(() => ({
  revalidateClub: vi.fn(),
  rpc: vi.fn(),
  audit: vi.fn(),
  gte: vi.fn(),
  state: { rows: { data: [] as unknown, error: null as unknown } },
}));
const { state } = mocks;
vi.mock("@/lib/revalidate-club", () => ({ revalidateClub: mocks.revalidateClub }));
vi.mock("@/lib/supabase-service-role", () => ({
  createServiceRoleClient: () => ({
    schema: () => ({
      rpc: mocks.rpc,
      from: (table: string) => {
        const chain = {
          select: () => chain,
          eq: (column: string, value: string) => {
            mocks.audit(table, column, value);
            return chain;
          },
          gte: (column: string, value: string) => {
            mocks.gte(column, value);
            return Promise.resolve(state.rows);
          },
        };
        return chain;
      },
    }),
  }),
}));

import { runBillingLifecycle } from "@/lib/billing-lifecycle";

const clubA = "11111111-1111-4111-8111-111111111111";
const clubB = "22222222-2222-4222-8222-222222222222";

beforeEach(() => {
  vi.stubEnv("LIFECYCLE_SUSPENSION_ENABLED", "true");
  vi.stubEnv("LIFECYCLE_RECONCILIATION_ENABLED", "true");
  state.rows = { data: [{ club_id: clubA }, { club_id: clubB }, { club_id: clubA }], error: null };
});

describe("runBillingLifecycle revalidation", () => {
  it("revalidates each club it just suspended, once, and keeps the return shape", async () => {
    mocks.rpc.mockResolvedValue({ data: { warnings: 1, suspensions: 2, divergences: 0, eligible: 0, overdue: [] }, error: null });
    await expect(runBillingLifecycle(new Date("2026-11-29T09:00:00Z"))).resolves.toEqual({
      warnings: 1,
      suspensions: 2,
      divergences: 0,
      eligible: 0,
      overdue: [],
    });
    expect(mocks.audit).toHaveBeenCalledWith("audit_events", "operation", "billing_suspended");
    expect(mocks.revalidateClub.mock.calls.map(([id]) => id).sort()).toEqual([clubA, clubB]);
  });

  it("does not look anything up or revalidate when nothing was suspended", async () => {
    mocks.rpc.mockResolvedValue({ data: { warnings: 3, suspensions: 0, divergences: 1, eligible: 0, overdue: [] }, error: null });
    await runBillingLifecycle(new Date("2026-11-29T09:00:00Z"));
    expect(mocks.audit).not.toHaveBeenCalled();
    expect(mocks.revalidateClub).not.toHaveBeenCalled();
  });

  it("does not revalidate when the RPC fails", async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { message: "boom" } });
    await expect(runBillingLifecycle()).rejects.toThrow("BILLING_LIFECYCLE_FAILED");
    expect(mocks.revalidateClub).not.toHaveBeenCalled();
  });

  it("still succeeds when the club lookup fails", async () => {
    mocks.rpc.mockResolvedValue({ data: { warnings: 0, suspensions: 1, divergences: 0, eligible: 0, overdue: [] }, error: null });
    state.rows = { data: null, error: { message: "lookup failed" } };
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await expect(runBillingLifecycle()).resolves.toMatchObject({ suspensions: 1 });
    expect(mocks.revalidateClub).not.toHaveBeenCalled();
  });
});
