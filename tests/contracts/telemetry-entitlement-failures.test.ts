import { beforeEach, describe, expect, it, vi } from "vitest";

// A failed add-on check must throw (never return or cache false) so the ISR layout cannot bake "telemetry off" into a page.
const db = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock("@/lib/supabase-server", () => ({
  createPublicClient: () => ({ schema: () => ({ rpc: db.rpc }) }),
}));

const { clubHasTelemetry, clearTelemetryEntitlementCache } = await import("@/lib/telemetry/entitlement");

beforeEach(() => {
  db.rpc.mockReset();
  clearTelemetryEntitlementCache();
});

describe("clubHasTelemetry", () => {
  it("caches a successful false (a real 'no add-on' answer)", async () => {
    db.rpc.mockResolvedValue({ data: false, error: null });
    await expect(clubHasTelemetry("club", 0)).resolves.toBe(false);
    await expect(clubHasTelemetry("club", 1_000)).resolves.toBe(false);
    expect(db.rpc).toHaveBeenCalledTimes(1);
  });

  it("returns true for an entitled club", async () => {
    db.rpc.mockResolvedValue({ data: true, error: null });
    await expect(clubHasTelemetry("club", 0)).resolves.toBe(true);
  });

  it("throws on a query error and stores nothing", async () => {
    db.rpc.mockResolvedValueOnce({ data: null, error: { code: "PGRST202", message: "missing" } });
    await expect(clubHasTelemetry("club", 0)).rejects.toThrow();
    db.rpc.mockResolvedValueOnce({ data: true, error: null });
    await expect(clubHasTelemetry("club", 1)).resolves.toBe(true);
    expect(db.rpc).toHaveBeenCalledTimes(2);
  });

  it("throws when the rpc throws", async () => {
    db.rpc.mockRejectedValue(new Error("network down"));
    await expect(clubHasTelemetry("club", 0)).rejects.toThrow("network down");
  });
});
