import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/media-cleanup", () => ({ cleanupAbandonedStagingMedia: vi.fn() }));
vi.mock("@/lib/media-orphan-sweep", () => ({ runMediaOrphanSweep: vi.fn() }));
vi.mock("@/lib/telemetry/retention", () => ({ runTelemetryRetention: vi.fn() }));
vi.mock("@/lib/hero-video-swap", () => ({ runHeroVideoBackstop: vi.fn() }));
vi.mock("@/lib/registration-service", () => ({ expirePendingRegistrations: vi.fn() }));
vi.mock("@/lib/telemetry/rollup", () => ({ runTelemetryRollup: vi.fn() }));
vi.mock("@/lib/signups/stripe-reconcile", () => ({ reconcileSignupPaymentAttempts: vi.fn() }));

import { GET as heroVideoGET } from "@/app/api/cron/hero-video/route";
import { GET as mediaCleanupGET } from "@/app/api/cron/media-cleanup/route";
import { GET as orphanSweepGET } from "@/app/api/cron/media-orphan-sweep/route";
import { GET as registrationExpiryGET } from "@/app/api/cron/registration-expiry/route";
import { GET as signupPaymentReconcileGET } from "@/app/api/cron/signup-payment-reconcile/route";
import { GET as rollupGET } from "@/app/api/cron/telemetry-rollup/route";
import { GET as retentionGET } from "@/app/api/cron/telemetry-retention/route";
import { signalCronHeartbeat } from "@/lib/cron-heartbeat";
import { runHeroVideoBackstop } from "@/lib/hero-video-swap";
import { cleanupAbandonedStagingMedia } from "@/lib/media-cleanup";
import { runMediaOrphanSweep } from "@/lib/media-orphan-sweep";
import { expirePendingRegistrations } from "@/lib/registration-service";
import { reconcileSignupPaymentAttempts } from "@/lib/signups/stripe-reconcile";
import { runTelemetryRetention } from "@/lib/telemetry/retention";
import { runTelemetryRollup } from "@/lib/telemetry/rollup";

const BASE = "https://hc-ping.example.test/11111111-1111-4111-8111-111111111111";
const ENV = "MEDIA_ORPHAN_SWEEP_CRON_HEARTBEAT_URL";
const fetchMock = vi.fn();
const sweep = vi.mocked(runMediaOrphanSweep);
const retention = vi.mocked(runTelemetryRetention);
let errors: { mock: { calls: unknown[][] } };

const request = (path: string, authorization = "Bearer local-cron-secret") =>
  new Request(`https://onzio.example/api/cron/${path}`, { headers: { authorization } });
const pinged = () => fetchMock.mock.calls.map((call) => (call[0] as URL).href);
const pingedBodies = () =>
  fetchMock.mock.calls.map((call) => JSON.parse((call[1] as RequestInit).body as string) as { status: string; detail: string });
const pingedDetails = () => pingedBodies().map((body) => body.detail);
const errorLines = () => errors.mock.calls.map((call) => String(call[0]));

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockResolvedValue(new Response("OK", { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);
  vi.stubEnv("CRON_SECRET", "local-cron-secret");
  vi.stubEnv(ENV, BASE);
  sweep.mockResolvedValue({ mode: "dry-run", failed: 0 } as never);
  errors = vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("signalCronHeartbeat", () => {
  const ping = (status: "success" | "failure") =>
    signalCronHeartbeat({ name: "media_orphan_sweep", envVar: ENV, status, detail: "D" });

  it("posts success to the URL and failure to <url>/fail with a 5s timeout", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    await ping("success");
    vi.stubEnv(ENV, `${BASE}/`);
    await ping("failure");
    expect(pinged()).toEqual([BASE, `${BASE}/fail`]);
    const init = fetchMock.mock.calls[0][1] as RequestInit;
    expect(init.method).toBe("POST");
    expect(init.body).toBe('{"status":"success","detail":"D"}');
    expect(timeout).toHaveBeenCalledWith(5000);
  });

  it("never throws and logs cron.<name>_heartbeat_failed without the URL", async () => {
    vi.stubEnv(ENV, "");
    await expect(ping("success")).resolves.toBeUndefined();
    vi.stubEnv(ENV, "http://hc-ping.example.test/x");
    await expect(ping("success")).resolves.toBeUndefined();
    vi.stubEnv(ENV, "not a url");
    await expect(ping("success")).resolves.toBeUndefined();
    vi.stubEnv(ENV, BASE);
    fetchMock.mockResolvedValueOnce(new Response("down", { status: 503 }));
    await expect(ping("failure")).resolves.toBeUndefined();
    fetchMock.mockRejectedValueOnce(new DOMException("timed out", "TimeoutError"));
    await expect(ping("success")).resolves.toBeUndefined();

    const logs = errorLines();
    expect(logs).toHaveLength(5);
    for (const line of logs) {
      expect(line).toContain('"event":"cron.media_orphan_sweep_heartbeat_failed"');
      expect(line).not.toContain("hc-ping");
    }
    for (const line of logs.slice(0, 3)) expect(line).toContain("MEDIA_ORPHAN_SWEEP_HEARTBEAT_CONFIGURATION_INVALID");
    expect(logs[3]).toContain('"httpStatus":503');
    expect(logs[4]).toContain("TimeoutError");
  });

  it("accepts http only on 127.0.0.1", async () => {
    vi.stubEnv(ENV, "http://127.0.0.1:8000/ping/x");
    await ping("success");
    expect(pinged()).toEqual(["http://127.0.0.1:8000/ping/x"]);
  });
});

describe("media orphan sweep cron heartbeat", () => {
  it("pings success after a clean run", async () => {
    const response = await orphanSweepGET(request("media-orphan-sweep"));
    expect(response.status).toBe(200);
    expect(pinged()).toEqual([BASE]);
    expect((fetchMock.mock.calls[0][1] as RequestInit).body).toBe(
      '{"status":"success","detail":"MEDIA_ORPHAN_SWEEP_CLEAN"}',
    );
  });

  it("pings /fail on an incomplete run and on a thrown run, keeping the 500", async () => {
    sweep.mockResolvedValueOnce({ mode: "enforce", failed: 2 } as never);
    expect((await orphanSweepGET(request("media-orphan-sweep"))).status).toBe(500);
    sweep.mockRejectedValueOnce(new Error("private db detail"));
    const failed = await orphanSweepGET(request("media-orphan-sweep"));
    expect(failed.status).toBe(500);
    expect(await failed.json()).toEqual({ error: { code: "MEDIA_ORPHAN_SWEEP_FAILED" } });
    expect(pinged()).toEqual([`${BASE}/fail`, `${BASE}/fail`]);
    expect(fetchMock.mock.calls.map((call) => JSON.parse((call[1] as RequestInit).body as string).detail)).toEqual([
      "MEDIA_ORPHAN_SWEEP_INCOMPLETE",
      "MEDIA_ORPHAN_SWEEP_FAILED",
    ]);
  });

  it("keeps a clean run at 200 when the monitor times out or answers 5xx", async () => {
    fetchMock.mockRejectedValueOnce(new DOMException("timed out", "TimeoutError"));
    expect((await orphanSweepGET(request("media-orphan-sweep"))).status).toBe(200);
    fetchMock.mockResolvedValueOnce(new Response("down", { status: 503 }));
    expect((await orphanSweepGET(request("media-orphan-sweep"))).status).toBe(200);
    expect(errorLines().every((line) => line.includes("cron.media_orphan_sweep_heartbeat_failed"))).toBe(true);
  });

  it("keeps a failed run at 500 when the failure ping itself fails", async () => {
    sweep.mockRejectedValueOnce(new Error("db"));
    fetchMock.mockRejectedValueOnce(new Error("network down"));
    expect((await orphanSweepGET(request("media-orphan-sweep"))).status).toBe(500);
  });

  it("does not fail the cron when the heartbeat URL is not configured", async () => {
    vi.stubEnv(ENV, "");
    expect((await orphanSweepGET(request("media-orphan-sweep"))).status).toBe(200);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("does not ping on a 401: nothing ran", async () => {
    expect((await orphanSweepGET(request("media-orphan-sweep", "Bearer wrong"))).status).toBe(401);
    vi.stubEnv("CRON_SECRET", "");
    expect((await orphanSweepGET(request("media-orphan-sweep"))).status).toBe(401);
    expect(sweep).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("media cleanup cron heartbeat failure modes", () => {
  const MEDIA_ENV = "MEDIA_CLEANUP_CRON_HEARTBEAT_URL";
  const cleanup = vi.mocked(cleanupAbandonedStagingMedia);
  const clean = { inspected: 0, removed: 0, failed: 0, hasMore: false };
  const incomplete = { inspected: 1, removed: 0, failed: 1, hasMore: false };
  const run = () => mediaCleanupGET(request("media-cleanup"));
  const expectClean = async (response: Response) => {
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: clean, error: null });
  };
  const heartbeatLogs = () => errorLines().filter((line) => line.includes("cron.media_cleanup_heartbeat_failed"));

  beforeEach(() => {
    vi.stubEnv(MEDIA_ENV, BASE);
    cleanup.mockResolvedValue(clean as never);
  });

  it("keeps a clean run at 200 with the success body and no fetch when the URL is unset", async () => {
    vi.stubEnv(MEDIA_ENV, "");
    await expectClean(await run());
    delete process.env[MEDIA_ENV];
    await expectClean(await run());
    expect(fetchMock).not.toHaveBeenCalled();
    expect(cleanup).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["a non-https host", "http://hc-ping.example.test/x"],
    ["an unparseable string", "not a url"],
  ])("keeps a clean run at 200 with the success body when the URL is %s", async (_label, url) => {
    vi.stubEnv(MEDIA_ENV, url);
    await expectClean(await run());
    expect(fetchMock).not.toHaveBeenCalled();
    expect(heartbeatLogs()).toHaveLength(1);
  });

  it.each([
    ["times out", () => fetchMock.mockRejectedValueOnce(new DOMException("timed out", "TimeoutError"))],
    ["hits a network error", () => fetchMock.mockRejectedValueOnce(new Error("network down"))],
    ["answers 503", () => fetchMock.mockResolvedValueOnce(new Response("down", { status: 503 }))],
  ])("keeps a clean run at 200 with the success body when the success ping %s", async (_label, failPing) => {
    failPing();
    await expectClean(await run());
    expect(pinged()).toEqual([BASE]);
    expect(heartbeatLogs()).toHaveLength(1);
  });

  const failedPings = [
    ["is rejected", () => fetchMock.mockRejectedValueOnce(new Error("network down"))],
    ["answers 503", () => fetchMock.mockResolvedValueOnce(new Response("down", { status: 503 }))],
  ] as const;

  it.each(failedPings)("keeps a thrown run at 500 with MEDIA_STAGING_CLEANUP_FAILED when the /fail ping %s", async (_label, failPing) => {
    cleanup.mockRejectedValueOnce(new Error("private db detail"));
    failPing();
    const response = await run();
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: { code: "MEDIA_STAGING_CLEANUP_FAILED" } });
    expect(pinged()).toEqual([`${BASE}/fail`]);
    expect(heartbeatLogs()).toHaveLength(1);
  });

  it.each(failedPings)("keeps an incomplete run at 500 with MEDIA_STAGING_CLEANUP_INCOMPLETE when the /fail ping %s", async (_label, failPing) => {
    cleanup.mockResolvedValueOnce(incomplete as never);
    failPing();
    const response = await run();
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({
      data: incomplete,
      error: { code: "MEDIA_STAGING_CLEANUP_INCOMPLETE" },
    });
    expect(pinged()).toEqual([`${BASE}/fail`]);
    expect(heartbeatLogs()).toHaveLength(1);
  });
});

describe("telemetry retention cron heartbeat", () => {
  it("pings success, not /fail, when a backlog remains (still a 200)", async () => {
    vi.stubEnv("TELEMETRY_RETENTION_CRON_HEARTBEAT_URL", BASE);
    retention.mockResolvedValueOnce({ maxEvents: 100000, eventsDeleted: 100000, moreEventsRemain: true } as never);
    expect((await retentionGET(request("telemetry-retention"))).status).toBe(200);
    expect(pinged()).toEqual([BASE]);
  });

  it("pings /fail with TELEMETRY_RETENTION_FAILED when the retention run throws", async () => {
    vi.stubEnv("TELEMETRY_RETENTION_CRON_HEARTBEAT_URL", BASE);
    retention.mockRejectedValueOnce(new Error("private db detail"));
    expect((await retentionGET(request("telemetry-retention"))).status).toBe(500);
    expect(pinged()).toEqual([`${BASE}/fail`]);
    expect(pingedDetails()).toEqual(["TELEMETRY_RETENTION_FAILED"]);
  });
});

describe("each heartbeat cron route pings its own monitor", () => {
  const HEARTBEAT_ENV_VARS = [
    "HERO_VIDEO_CRON_HEARTBEAT_URL",
    "MEDIA_ORPHAN_SWEEP_CRON_HEARTBEAT_URL",
    "TELEMETRY_ROLLUP_CRON_HEARTBEAT_URL",
    "TELEMETRY_RETENTION_CRON_HEARTBEAT_URL",
    "REGISTRATION_EXPIRY_CRON_HEARTBEAT_URL",
    "MEDIA_CLEANUP_CRON_HEARTBEAT_URL",
    "SIGNUP_PAYMENT_RECONCILE_CRON_HEARTBEAT_URL",
  ] as const;
  const DECOY = "https://hc-ping.example.test/99999999-9999-4999-8999-999999999999";

  type RouteCase = {
    path: string;
    GET: (request: Request) => Promise<Response>;
    runner: { mockResolvedValue: (value: never) => unknown; mockRejectedValue: (error: unknown) => unknown };
    envVar: (typeof HEARTBEAT_ENV_VARS)[number];
    clean: unknown;
    incomplete?: unknown;
    details: { clean: string; incomplete?: string; failed: string };
  };

  const ROUTES: RouteCase[] = [
    {
      path: "hero-video",
      GET: heroVideoGET,
      runner: vi.mocked(runHeroVideoBackstop),
      envVar: "HERO_VIDEO_CRON_HEARTBEAT_URL",
      clean: { configured: true, inspected: 0, finalized: 0, swept: 0, failed: 0, posters: { inspected: 0, attached: 0, failed: 0 } },
      incomplete: { configured: true, inspected: 1, finalized: 0, swept: 0, failed: 1, posters: { inspected: 0, attached: 0, failed: 0 } },
      details: {
        clean: "HERO_VIDEO_BACKSTOP_CLEAN",
        incomplete: "HERO_VIDEO_BACKSTOP_INCOMPLETE",
        failed: "HERO_VIDEO_BACKSTOP_FAILED",
      },
    },
    {
      path: "registration-expiry",
      GET: registrationExpiryGET,
      runner: vi.mocked(expirePendingRegistrations),
      envVar: "REGISTRATION_EXPIRY_CRON_HEARTBEAT_URL",
      clean: { inspected: 0, expired: 0, failed: 0 },
      incomplete: { inspected: 1, expired: 0, failed: 1 },
      details: {
        clean: "REGISTRATION_EXPIRY_CLEAN",
        incomplete: "REGISTRATION_EXPIRY_INCOMPLETE",
        failed: "REGISTRATION_EXPIRY_FAILED",
      },
    },
    {
      path: "signup-payment-reconcile",
      GET: signupPaymentReconcileGET,
      runner: vi.mocked(reconcileSignupPaymentAttempts),
      envVar: "SIGNUP_PAYMENT_RECONCILE_CRON_HEARTBEAT_URL",
      clean: { scanned: 0, eligible: 0, confirmed: 0, captured: 0, cancelled: 0, expired: 0, refunded: 0, skipped: 0, failed: 0 },
      incomplete: { scanned: 2, eligible: 2, confirmed: 1, captured: 0, cancelled: 0, expired: 0, refunded: 0, skipped: 0, failed: 1 },
      details: {
        clean: "SIGNUP_PAYMENT_RECONCILE_CLEAN",
        incomplete: "SIGNUP_PAYMENT_RECONCILE_INCOMPLETE",
        failed: "SIGNUP_PAYMENT_RECONCILE_FAILED",
      },
    },
    {
      path: "telemetry-rollup",
      GET: rollupGET,
      runner: vi.mocked(runTelemetryRollup),
      envVar: "TELEMETRY_ROLLUP_CRON_HEARTBEAT_URL",
      clean: { clubs: 0, days: 0, rowsWritten: 0 },
      details: { clean: "TELEMETRY_ROLLUP_CLEAN", failed: "TELEMETRY_ROLLUP_FAILED" },
    },
    {
      path: "media-orphan-sweep",
      GET: orphanSweepGET,
      runner: sweep,
      envVar: "MEDIA_ORPHAN_SWEEP_CRON_HEARTBEAT_URL",
      clean: { mode: "dry-run", failed: 0 },
      incomplete: { mode: "enforce", failed: 1 },
      details: {
        clean: "MEDIA_ORPHAN_SWEEP_CLEAN",
        incomplete: "MEDIA_ORPHAN_SWEEP_INCOMPLETE",
        failed: "MEDIA_ORPHAN_SWEEP_FAILED",
      },
    },
    {
      path: "telemetry-retention",
      GET: retentionGET,
      runner: retention,
      envVar: "TELEMETRY_RETENTION_CRON_HEARTBEAT_URL",
      clean: { maxEvents: 100000, eventsDeleted: 0, moreEventsRemain: false },
      details: { clean: "TELEMETRY_RETENTION_CLEAN", failed: "TELEMETRY_RETENTION_FAILED" },
    },
    {
      path: "media-cleanup",
      GET: mediaCleanupGET,
      runner: vi.mocked(cleanupAbandonedStagingMedia),
      envVar: "MEDIA_CLEANUP_CRON_HEARTBEAT_URL",
      clean: { inspected: 0, removed: 0, failed: 0, hasMore: false },
      incomplete: { inspected: 1, removed: 0, failed: 1, hasMore: false },
      details: {
        clean: "MEDIA_STAGING_CLEANUP_CLEAN",
        incomplete: "MEDIA_STAGING_CLEANUP_INCOMPLETE",
        failed: "MEDIA_STAGING_CLEANUP_FAILED",
      },
    },
  ];

  // Every other route's monitor points at a decoy, so a route reading the wrong env var pings DECOY, not BASE.
  const stubOnly = (route: RouteCase) => {
    for (const name of HEARTBEAT_ENV_VARS) vi.stubEnv(name, DECOY);
    vi.stubEnv(route.envVar, BASE);
    route.runner.mockResolvedValue(route.clean as never);
  };

  describe.each(ROUTES)("$path", (route) => {
    beforeEach(() => stubOnly(route));

    it("returns 401 without running or pinging on a wrong bearer or an unset CRON_SECRET", async () => {
      expect((await route.GET(request(route.path, "Bearer wrong"))).status).toBe(401);
      vi.stubEnv("CRON_SECRET", "");
      expect((await route.GET(request(route.path))).status).toBe(401);
      expect(route.runner).not.toHaveBeenCalled();
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("pings exactly its own URL with the clean detail after a clean run", async () => {
      const response = await route.GET(request(route.path));
      expect(response.status).toBe(200);
      expect(route.runner).toHaveBeenCalledTimes(1);
      expect(pinged()).toEqual([BASE]);
      expect(pingedBodies()).toEqual([{ status: "success", detail: route.details.clean }]);
    });

    if (route.incomplete !== undefined) {
      it("pings /fail with the incomplete detail and keeps the 500 when the run reports failed > 0", async () => {
        route.runner.mockResolvedValue(route.incomplete as never);
        const response = await route.GET(request(route.path));
        expect(response.status).toBe(500);
        expect(pinged()).toEqual([`${BASE}/fail`]);
        expect(pingedBodies()).toEqual([{ status: "failure", detail: route.details.incomplete }]);
      });
    }

    it("pings /fail with the failed detail and keeps the 500 when the run throws", async () => {
      route.runner.mockRejectedValue(new Error("private db detail"));
      const response = await route.GET(request(route.path));
      expect(response.status).toBe(500);
      expect(await response.json()).toEqual({ error: { code: route.details.failed } });
      expect(pinged()).toEqual([`${BASE}/fail`]);
      expect(pingedBodies()).toEqual([{ status: "failure", detail: route.details.failed }]);
    });

    // Holds the ping fetch open and proves GET stays pending until it settles, so a
    // fire-and-forget `void heartbeat(...)` on this path fails the test.
    const expectRespondsOnlyAfterPing = async (expectedStatus: number, expectedUrl: string) => {
      let release!: (response: Response) => void;
      fetchMock.mockReturnValueOnce(new Promise<Response>((resolveFetch) => (release = resolveFetch)));
      let settled = false;
      const pending = route.GET(request(route.path)).finally(() => {
        settled = true;
      });

      await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
      for (let i = 0; i < 20; i += 1) await Promise.resolve();
      await new Promise((tick) => setTimeout(tick, 0));
      expect(settled).toBe(false);

      release(new Response("OK", { status: 200 }));
      const response = await pending;
      expect(settled).toBe(true);
      expect(response.status).toBe(expectedStatus);
      expect(pinged()).toEqual([expectedUrl]);
    };

    it("does not respond until the heartbeat fetch settles", async () => {
      await expectRespondsOnlyAfterPing(200, BASE);
    });

    it("does not respond until the /fail heartbeat fetch settles when the run throws", async () => {
      route.runner.mockRejectedValue(new Error("private db detail"));
      await expectRespondsOnlyAfterPing(500, `${BASE}/fail`);
    });

    if (route.incomplete !== undefined) {
      it("does not respond until the /fail heartbeat fetch settles when the run reports failed > 0", async () => {
        route.runner.mockResolvedValue(route.incomplete as never);
        await expectRespondsOnlyAfterPing(500, `${BASE}/fail`);
      });
    }
  });
});

describe("every scheduled cron reports to a heartbeat", () => {
  it("wires each vercel.json cron route to its own heartbeat env var", () => {
    const { crons } = JSON.parse(readFileSync(resolve(process.cwd(), "vercel.json"), "utf8")) as {
      crons: Array<{ path: string }>;
    };
    const envVars = new Set<string>();
    for (const { path } of crons) {
      const source = readFileSync(resolve(process.cwd(), `app${path}/route.ts`), "utf8");
      if (path === "/api/cron/lifecycle") {
        expect(source, path).toContain("signalLifecycleHeartbeat(");
        continue;
      }
      expect(source, path).toContain("signalCronHeartbeat(");
      const envVar = source.match(/envVar: "([A-Z_]+_CRON_HEARTBEAT_URL)"/)?.[1];
      expect(envVar, path).toBeDefined();
      if (envVar) envVars.add(envVar);
    }
    expect(envVars).toEqual(
      new Set([
        "HERO_VIDEO_CRON_HEARTBEAT_URL",
        "MEDIA_ORPHAN_SWEEP_CRON_HEARTBEAT_URL",
        "TELEMETRY_ROLLUP_CRON_HEARTBEAT_URL",
        "TELEMETRY_RETENTION_CRON_HEARTBEAT_URL",
        "REGISTRATION_EXPIRY_CRON_HEARTBEAT_URL",
        "MEDIA_CLEANUP_CRON_HEARTBEAT_URL",
        "SIGNUP_PAYMENT_RECONCILE_CRON_HEARTBEAT_URL",
      ]),
    );
  });

  it("schedules the sign-ups payment reconcile daily", () => {
    const { crons } = JSON.parse(readFileSync(resolve(process.cwd(), "vercel.json"), "utf8")) as {
      crons: Array<{ path: string; schedule: string }>;
    };
    expect(crons).toContainEqual({ path: "/api/cron/signup-payment-reconcile", schedule: "15 11 * * *" });
  });
});
