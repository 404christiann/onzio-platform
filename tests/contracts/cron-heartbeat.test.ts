import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/media-orphan-sweep", () => ({ runMediaOrphanSweep: vi.fn() }));
vi.mock("@/lib/telemetry/retention", () => ({ runTelemetryRetention: vi.fn() }));

import { GET as orphanSweepGET } from "@/app/api/cron/media-orphan-sweep/route";
import { GET as retentionGET } from "@/app/api/cron/telemetry-retention/route";
import { signalCronHeartbeat } from "@/lib/cron-heartbeat";
import { runMediaOrphanSweep } from "@/lib/media-orphan-sweep";
import { runTelemetryRetention } from "@/lib/telemetry/retention";

const BASE = "https://hc-ping.example.test/11111111-1111-4111-8111-111111111111";
const ENV = "MEDIA_ORPHAN_SWEEP_CRON_HEARTBEAT_URL";
const fetchMock = vi.fn();
const sweep = vi.mocked(runMediaOrphanSweep);
const retention = vi.mocked(runTelemetryRetention);
let errors: { mock: { calls: unknown[][] } };

const request = (path: string, authorization = "Bearer local-cron-secret") =>
  new Request(`https://onzio.example/api/cron/${path}`, { headers: { authorization } });
const pinged = () => fetchMock.mock.calls.map((call) => (call[0] as URL).href);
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

describe("telemetry retention cron heartbeat", () => {
  it("pings success, not /fail, when a backlog remains (still a 200)", async () => {
    vi.stubEnv("TELEMETRY_RETENTION_CRON_HEARTBEAT_URL", BASE);
    retention.mockResolvedValueOnce({ maxEvents: 100000, eventsDeleted: 100000, moreEventsRemain: true } as never);
    expect((await retentionGET(request("telemetry-retention"))).status).toBe(200);
    expect(pinged()).toEqual([BASE]);
  });
});

describe("every scheduled cron reports to a heartbeat", () => {
  // media-cleanup is the one exception: tests/contracts/plat-102-lifecycle-cron.test.ts pins that its
  // route never mentions a heartbeat. Lifting that needs an approved contract change.
  const PINNED_WITHOUT_HEARTBEAT = new Set(["/api/cron/media-cleanup"]);

  it("wires each vercel.json cron route to its own heartbeat env var", () => {
    const { crons } = JSON.parse(readFileSync(resolve(process.cwd(), "vercel.json"), "utf8")) as {
      crons: Array<{ path: string }>;
    };
    const envVars = new Set<string>();
    for (const { path } of crons) {
      if (PINNED_WITHOUT_HEARTBEAT.has(path)) continue;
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
      ]),
    );
  });
});
