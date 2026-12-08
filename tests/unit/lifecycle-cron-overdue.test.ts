import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// A healthy lifecycle ping must mean no club is publicly reachable while it should be closed. The route turns any overdue club into a 500 and a
// /fail ping. The result contract requires eligible and overdue; there is no kill-switch count.
vi.mock("@/lib/billing-drift", () => ({ runBillingDriftAlert: vi.fn() }));
vi.mock("@/lib/billing-lifecycle", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/billing-lifecycle")>()),
  runBillingLifecycle: vi.fn(),
  signalLifecycleHeartbeat: vi.fn(),
}));

import { GET } from "@/app/api/cron/lifecycle/route";
import { runBillingDriftAlert } from "@/lib/billing-drift";
import {
  parseBillingLifecycleResult,
  runBillingLifecycle,
  signalLifecycleHeartbeat,
} from "@/lib/billing-lifecycle";

const run = vi.mocked(runBillingLifecycle);
const heartbeat = vi.mocked(signalLifecycleHeartbeat);
const clubA = "11111111-1111-4111-8111-111111111111";
const clubB = "22222222-2222-4222-8222-222222222222";
const clean = {
  warnings: 0,
  suspensions: 0,
  divergences: 0,
  eligible: 0,
  overdue: [],
};
const overdue = {
  ...clean,
  eligible: 2,
  suspensions: 1,
  overdue: [
    { clubId: clubA, reason: "unresolved" },
    { clubId: clubB, reason: "not_converged" },
  ],
};

function request(token: string | null = "Bearer local-cron-secret"): Request {
  return new Request("https://onzio.example/api/cron/lifecycle", {
    headers: token ? { authorization: token } : undefined,
  });
}

beforeEach(() => {
  vi.stubEnv("CRON_SECRET", "local-cron-secret");
  vi.mocked(runBillingDriftAlert).mockResolvedValue(0);
  run.mockResolvedValue(clean);
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(() => {
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("lifecycle cron overdue alert", () => {
  it("returns 401 without the cron secret and runs nothing", async () => {
    expect((await GET(request(null))).status).toBe(401);
    expect((await GET(request("Bearer wrong"))).status).toBe(401);
    expect(run).not.toHaveBeenCalled();
    expect(heartbeat).not.toHaveBeenCalled();
  });

  it("returns 200 and pings success when nothing is overdue", async () => {
    const response = await GET(request());
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: clean, error: null });
    expect(heartbeat).toHaveBeenCalledWith("success", "BILLING_LIFECYCLE_CLEAN");
  });

  it.each([
    ["both overdue fields are missing", { warnings: 0, suspensions: 0, divergences: 0 }],
    ["eligible is missing", { warnings: 0, suspensions: 0, divergences: 0, overdue: [] }],
    ["overdue is missing", { warnings: 0, suspensions: 0, divergences: 0, eligible: 0 }],
  ])("returns 500 LIFECYCLE_RESULT_SHAPE_MISMATCH when %s", async (_label, value) => {
    run.mockResolvedValue(value as never);
    const response = await GET(request());
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: { code: "LIFECYCLE_RESULT_SHAPE_MISMATCH" } });
    expect(heartbeat).toHaveBeenCalledWith("failure", "LIFECYCLE_RESULT_SHAPE_MISMATCH");
  });

  it("returns 200 when clubs converged and nothing is overdue", async () => {
    const converged = { ...clean, eligible: 3, suspensions: 3 };
    run.mockResolvedValue(converged);
    const response = await GET(request());
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: converged, error: null });
    expect(heartbeat).toHaveBeenCalledWith("success", "BILLING_LIFECYCLE_CLEAN");
  });

  it("returns 200 and only the success ping for eligible clubs with nothing overdue", async () => {
    const closed = { ...clean, eligible: 1 };
    run.mockResolvedValue(closed);
    const response = await GET(request());
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: closed, error: null });
    expect(heartbeat).toHaveBeenCalledTimes(1);
    expect(heartbeat).toHaveBeenCalledWith("success", "BILLING_LIFECYCLE_CLEAN");
  });

  it("returns 500 LIFECYCLE_NOT_CONVERGED, with no fixes, for a lone not_converged entry", async () => {
    const only = {
      ...clean,
      eligible: 1,
      overdue: [{ clubId: clubA, reason: "not_converged" }],
    };
    run.mockResolvedValue(only);
    const response = await GET(request());
    expect(response.status).toBe(500);
    const body = await response.json();
    expect(body).toEqual({
      data: only,
      error: { code: "LIFECYCLE_NOT_CONVERGED", clubs: only.overdue },
    });
    expect(body.error).not.toHaveProperty("fixes");
    expect(heartbeat).toHaveBeenCalledTimes(1);
    expect(heartbeat).toHaveBeenCalledWith("failure", `LIFECYCLE_ALERT:${clubA}:not_converged`);
  });

  it("alerts on every run for an unresolved club, then goes green once it has an overdue-free result", async () => {
    const unresolved = {
      ...clean,
      eligible: 1,
      overdue: [{ clubId: clubA, reason: "unresolved" }],
    };
    run.mockResolvedValue(unresolved);
    const expected = {
      data: unresolved,
      error: {
        code: "LIFECYCLE_UNRESOLVED",
        clubs: unresolved.overdue,
        fixes: ["extend_club_grace", "operator_hold", "archive_club"],
      },
    };
    const failure = `LIFECYCLE_ALERT:${clubA}:unresolved;FIX:extend_club_grace|operator_hold|archive_club`;
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      const response = await GET(request());
      expect(response.status).toBe(500);
      expect(await response.json()).toEqual(expected);
      expect(heartbeat).toHaveBeenCalledTimes(attempt);
      expect(heartbeat).toHaveBeenLastCalledWith("failure", failure);
    }

    // After a hold or an extension the decider no longer reports the club.
    run.mockResolvedValue({ ...clean, eligible: 1 });
    const resolved = await GET(request());
    expect(resolved.status).toBe(200);
    expect(heartbeat).toHaveBeenCalledTimes(3);
    expect(heartbeat).toHaveBeenLastCalledWith("success", "BILLING_LIFECYCLE_CLEAN");
  });

  it("returns 500 LIFECYCLE_RESULT_SHAPE_MISMATCH when the run throws that code", async () => {
    run.mockRejectedValue(new Error("LIFECYCLE_RESULT_SHAPE_MISMATCH"));
    const response = await GET(request());
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: { code: "LIFECYCLE_RESULT_SHAPE_MISMATCH" } });
    expect(heartbeat).toHaveBeenCalledWith("failure", "LIFECYCLE_RESULT_SHAPE_MISMATCH");
  });

  it("returns 500, logs and pings failure naming every overdue club", async () => {
    run.mockResolvedValue(overdue);
    const response = await GET(request());
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({
      data: overdue,
      error: {
        code: "LIFECYCLE_NOT_CONVERGED",
        clubs: overdue.overdue,
        fixes: ["extend_club_grace", "operator_hold", "archive_club"],
      },
    });
    expect(heartbeat).toHaveBeenCalledTimes(1);
    expect(heartbeat).toHaveBeenCalledWith(
      "failure",
      `LIFECYCLE_ALERT:${clubA}:unresolved;LIFECYCLE_ALERT:${clubB}:not_converged;FIX:extend_club_grace|operator_hold|archive_club`,
    );
    const logged = vi.mocked(console.error).mock.calls.map((call) => String(call[0])).join("\n");
    expect(logged).toContain("billing.lifecycle_alert");
    expect(logged).toContain(clubA);
    expect(logged).toContain(clubB);
    expect(logged).toContain("unresolved");
    expect(logged).toContain("not_converged");
    expect(logged).toContain("extend_club_grace");
    expect(logged).not.toContain("local-cron-secret");
  });

  it.each([
    ["unresolved first", [{ clubId: clubA, reason: "unresolved" }, { clubId: clubB, reason: "not_converged" }]],
    ["not_converged first", [{ clubId: clubB, reason: "not_converged" }, { clubId: clubA, reason: "unresolved" }]],
  ])("reports LIFECYCLE_NOT_CONVERGED, keeping the fixes, when unresolved and not_converged mix (%s)", async (_label, entries) => {
    const mixed = { ...clean, eligible: 2, overdue: entries };
    run.mockResolvedValue(mixed);
    const response = await GET(request());
    expect(response.status).toBe(500);
    const body = await response.json();
    expect(body.error.code).toBe("LIFECYCLE_NOT_CONVERGED");
    expect(body.error.clubs).toEqual(entries);
    expect(body.error.fixes).toEqual(["extend_club_grace", "operator_hold", "archive_club"]);
    const logged = vi.mocked(console.error).mock.calls.map((call) => String(call[0])).join("\n");
    expect(logged).toContain("billing.lifecycle_alert");
    expect(logged).toContain("extend_club_grace");
  });

  it("reports LIFECYCLE_UNRESOLVED when only unresolved clubs are overdue", async () => {
    run.mockResolvedValue({ ...clean, eligible: 2, overdue: [{ clubId: clubA, reason: "unresolved" }, { clubId: clubB, reason: "unresolved" }] });
    const response = await GET(request());
    expect(response.status).toBe(500);
    expect((await response.json()).error.code).toBe("LIFECYCLE_UNRESOLVED");
  });

  it("still fails, and names the divergence, when overdue and drift happen together", async () => {
    run.mockResolvedValue({ ...overdue, divergences: 1 });
    const response = await GET(request());
    expect(response.status).toBe(500);
    expect(await response.json()).toMatchObject({ error: { code: "LIFECYCLE_NOT_CONVERGED" } });
    const [status, detail] = heartbeat.mock.calls[0];
    expect(status).toBe("failure");
    expect(detail).toMatch(/;FIX:extend_club_grace\|operator_hold\|archive_club;RECONCILIATION_DIVERGENCE$/);
    expect(detail).toContain(clubA);
  });

  it("caps the heartbeat detail and says how many clubs were left out", async () => {
    const many = Array.from({ length: 100 }, (_, index) => ({
      clubId: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
      reason: "unresolved",
    }));
    run.mockResolvedValue({ ...clean, eligible: 100, overdue: many, divergences: 1 });
    const response = await GET(request());
    expect(response.status).toBe(500);
    const detail = heartbeat.mock.calls[0][1];
    expect(detail.length).toBeLessThanOrEqual(2000);
    expect(detail).toMatch(
      /;\+\d+ more;FIX:extend_club_grace\|operator_hold\|archive_club;RECONCILIATION_DIVERGENCE$/,
    );
    expect((await response.json()).error.clubs).toHaveLength(100);
  });
});

describe("parseBillingLifecycleResult", () => {
  const raw = {
    warnings: 1,
    suspensions: 0,
    divergences: 0,
    eligible: 1,
    reopened: 0,
    overdue: [{ club_id: clubA, reason: "unresolved" }],
  };

  it("maps the overdue fields to camelCase and drops the informational reopened count", () => {
    expect(parseBillingLifecycleResult(raw)).toEqual({
      warnings: 1,
      suspensions: 0,
      divergences: 0,
      eligible: 1,
      overdue: [{ clubId: clubA, reason: "unresolved" }],
    });
  });

  it("does not require reopened, and ignores a legacy skipped_kill_switch key", () => {
    const withoutReopened: Record<string, unknown> = { ...raw };
    delete withoutReopened.reopened;
    expect(parseBillingLifecycleResult(withoutReopened)).toMatchObject({ eligible: 1 });
    expect(parseBillingLifecycleResult({ ...raw, skipped_kill_switch: 1 })).not.toHaveProperty(
      "skippedKillSwitch",
    );
  });

  it.each([
    ["no overdue fields", { warnings: 0, suspensions: 2, divergences: 0 }],
    ["eligible without overdue", { warnings: 0, suspensions: 0, divergences: 0, eligible: 1 }],
    ["overdue without eligible", { warnings: 0, suspensions: 0, divergences: 0, overdue: [] }],
    [
      "the old kill-switch key in place of eligible",
      { warnings: 0, suspensions: 0, divergences: 0, skipped_kill_switch: 0, overdue: [] },
    ],
  ])("rejects %s as LIFECYCLE_RESULT_SHAPE_MISMATCH", (_label, value) => {
    expect(() => parseBillingLifecycleResult(value)).toThrow("LIFECYCLE_RESULT_SHAPE_MISMATCH");
  });

  it.each([
    ["a non-object", null],
    ["a string count", { ...raw, warnings: "1" }],
    ["a negative count", { ...raw, eligible: -1 }],
    ["a fractional count", { ...raw, eligible: 0.5 }],
    ["a null eligible", { ...raw, eligible: null }],
    ["a non-array overdue", { ...raw, overdue: {} }],
    ["a non-uuid club id", { ...raw, overdue: [{ club_id: "x", reason: "not_converged" }] }],
    ["an empty reason", { ...raw, overdue: [{ club_id: clubA, reason: "" }] }],
    ["a null entry", { ...raw, overdue: [null] }],
  ])("rejects %s", (_label, value) => {
    expect(() => parseBillingLifecycleResult(value)).toThrow("BILLING_LIFECYCLE_RESULT_INVALID");
  });
});
