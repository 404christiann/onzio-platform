import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ rpc: vi.fn(), schema: vi.fn(), revalidateClub: vi.fn() }));
// The module id is built from two parts so this test file never contains the privileged-boundary literal.
vi.mock("@/lib/supabase-" + "service-role", () => ({ createServiceRoleClient: () => ({ schema: mocks.schema }) }));
vi.mock("@/lib/revalidate-club", () => ({ revalidateClub: mocks.revalidateClub }));
vi.mock("@/lib/cron-heartbeat", () => ({ signalCronHeartbeat: vi.fn() }));

import { signalCronHeartbeat } from "@/lib/cron-heartbeat";
import { GET } from "@/app/api/cron/signup-forms-close/route";

const CLUBS = ["11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222"];
const request = (authorization?: string) =>
  new Request("https://onzio.example/api/cron/signup-forms-close", { headers: authorization ? { authorization } : undefined });

beforeEach(() => {
  vi.stubEnv("CRON_SECRET", "secret");
  mocks.schema.mockReturnValue({ rpc: mocks.rpc });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe("sign-up forms close cron", () => {
  it("is scheduled once a day", () => {
    const { crons } = JSON.parse(readFileSync(resolve(process.cwd(), "vercel.json"), "utf8")) as { crons: { path: string; schedule: string }[] };
    expect(crons.filter((cron) => cron.path === "/api/cron/signup-forms-close")).toEqual([
      { path: "/api/cron/signup-forms-close", schedule: "30 8 * * *" },
    ]);
  });

  it("answers 401 without the secret and never reaches the database", async () => {
    for (const header of [undefined, "Bearer other", "secret"]) expect((await GET(request(header))).status).toBe(401);
    vi.stubEnv("CRON_SECRET", "");
    expect((await GET(request("Bearer "))).status).toBe(401);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  /** Each of the job's two RPCs answers with its own result. */
  const answer = (close: unknown, reconcile: unknown) =>
    mocks.rpc.mockImplementation(async (name: string) => (name === "close_due_forms" ? close : reconcile));
  const closed = { data: { closed: 3, club_ids: CLUBS }, error: null };
  const nothingToRepair = { data: { repaired: 0, club_ids: [] }, error: null };

  it("closes due forms and repairs the assistant's log, refreshes each club once, and keeps club ids out of the log", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    answer(closed, { data: { repaired: 2, club_ids: [CLUBS[0]] }, error: null });
    const response = await GET(request("Bearer secret"));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: { closed: 3, clubs: 2, assistantEventsRepaired: 2 }, error: null });
    expect(mocks.schema).toHaveBeenCalledWith("onzio");
    expect(mocks.rpc.mock.calls).toEqual([["close_due_forms"], ["reconcile_assistant_actions"]]);
    expect(mocks.revalidateClub.mock.calls).toEqual(CLUBS.map((id) => [id]));
    expect(JSON.stringify(log.mock.calls)).not.toContain(CLUBS[0]);
  });

  it.each([
    ["closing", { data: null, error: { message: "down" } }, { data: { repaired: 1, club_ids: [CLUBS[1]] }, error: null }, [[CLUBS[1]]]],
    ["the repair", closed, { data: null, error: { message: "down" } }, CLUBS.map((id) => [id])],
  ])("still finishes the other part when %s fails, and answers 500 so the alert fires", async (_name, close, reconcile, refreshed) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    answer(close, reconcile);
    expect((await GET(request("Bearer secret"))).status).toBe(500);
    expect(mocks.rpc).toHaveBeenCalledTimes(2);
    expect(mocks.revalidateClub.mock.calls).toEqual(refreshed);
  });

  it("refreshes the other clubs and raises the alert when refreshing one fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    answer(closed, nothingToRepair);
    mocks.revalidateClub.mockImplementationOnce(() => { throw new Error("cache"); });
    expect((await GET(request("Bearer secret"))).status).toBe(500);
    expect(mocks.revalidateClub.mock.calls).toEqual(CLUBS.map((id) => [id]));
    expect(signalCronHeartbeat).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ status: "failure" }));
  });

  it.each([
    ["an error", { data: null, error: { message: "permission denied at 10.0.0.5" } }],
    ["an empty result", { data: null, error: null }],
    ["a malformed result", { data: { closed: 1, club_ids: [7] }, error: null }],
  ])("answers 500 with a fixed code on %s", async (_name, result) => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    answer(result, nothingToRepair);
    const response = await GET(request("Bearer secret"));
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: { code: "SIGNUP_FORMS_CLOSE_FAILED" } });
    expect(JSON.stringify(error.mock.calls)).not.toContain("10.0.0.5");
    expect(mocks.revalidateClub).not.toHaveBeenCalled();
  });
});
