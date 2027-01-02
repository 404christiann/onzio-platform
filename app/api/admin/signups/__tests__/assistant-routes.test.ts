import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  createClient: vi.fn(async () => ({})),
  requireFreshClubSession: vi.fn(),
  getClubContext: vi.fn(),
  readAdminPortal: vi.fn(),
  previewAsked: vi.fn(),
  applyAction: vi.fn(),
  undoAction: vi.fn(),
  listHistory: vi.fn(),
  answerMessage: vi.fn(),
}));
vi.mock("next/server", async (original) => ({ ...(await original<object>()), after: vi.fn() }));
vi.mock("@/lib/supabase-server", () => ({ createClient: mocks.createClient }));
vi.mock("@/lib/auth-session", () => ({ requireFreshClubSession: mocks.requireFreshClubSession }));
vi.mock("@/lib/club-context", () => ({ getClubContext: mocks.getClubContext }));
vi.mock("@/lib/admin-portal", () => ({ readAdminPortal: mocks.readAdminPortal }));
vi.mock("@/lib/assistant/service", () => ({
  previewAsked: mocks.previewAsked, applyAction: mocks.applyAction, undoAction: mocks.undoAction, listHistory: mocks.listHistory,
}));

vi.mock("@/lib/assistant/converse", () => ({ answerMessage: mocks.answerMessage }));

import * as historyRoute from "@/app/api/admin/signups/assistant/actions/route";
import * as applyRoute from "@/app/api/admin/signups/assistant/actions/[actionId]/apply/route";
import * as undoRoute from "@/app/api/admin/signups/assistant/actions/[actionId]/undo/route";
import * as chatRoute from "@/app/api/admin/signups/assistant/chat/route";
import * as previewRoute from "@/app/api/admin/signups/assistant/preview/route";

// The assistant's five routes: who gets in, and what each answer looks like. The engine itself is tested against the
// database in tests/database/signups-assistant-engine.test.ts.

const ACTION = "44444444-4444-4444-8444-444444444444";
const FORM = "33333333-3333-4333-8333-333333333333";
const CARD = { version: 1, rows: [] };
const ASKED = { operationId: ACTION, formId: FORM, asked: "open", names: { prices: {}, questions: {} } };
const SHOWN = { actionId: ACTION, card: CARD };
const engine = [mocks.previewAsked, mocks.applyAction, mocks.undoAction, mocks.listHistory, mocks.answerMessage];

const request = (path: string, body?: unknown, headers: Record<string, string> = {}) =>
  new Request(`https://alpha.example/api/admin/signups/assistant/${path}`, {
    method: body === undefined && path.startsWith("actions?") ? "GET" : "POST",
    headers: { host: "alpha.example", ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
const params = (actionId = ACTION) => ({ params: Promise.resolve({ actionId }) });
type Headers = Record<string, string>;
const WRITES = [
  ["preview", (headers?: Headers) => previewRoute.POST(request("preview", ASKED, headers))],
  ["chat", (headers?: Headers) => chatRoute.POST(request("chat", {}, headers))],
  ["apply", (headers?: Headers) => applyRoute.POST(request(`actions/${ACTION}/apply`, undefined, headers), params())],
  ["undo", (headers?: Headers) => undoRoute.POST(request(`actions/${ACTION}/undo`, {}, headers), params())],
] as const;
const ALL = [...WRITES, ["history", (headers?: Headers) => historyRoute.GET(request("actions?", undefined, headers))]] as const;

const flags = (values: Record<string, boolean>) =>
  mocks.readAdminPortal.mockResolvedValue({ portal: "classic", flags: values, timeZone: "UTC", timeZoneConfirmed: true });
const club = (over = {}) =>
  mocks.getClubContext.mockResolvedValue({ id: "club", slug: "alpha", lifecycle: "active", publicAccess: "live", kind: "customer", role: "owner", ...over });
const answer = async (response: Response) => ({ status: response.status, body: await response.json() });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireFreshClubSession.mockResolvedValue({ userId: "user" });
  club();
  flags({ signups_v2: true, signups_assistant: true });
  mocks.listHistory.mockResolvedValue([]);
});

describe("who gets in", () => {
  it.each(ALL)("%s answers 404 unless both switches are on, and nobody has the assistant's by default", async (_name, call) => {
    for (const [values, code] of [
      [{ signups_v2: true }, "SIGNUPS_ASSISTANT_DISABLED"],
      [{ signups_v2: true, signups_assistant: false }, "SIGNUPS_ASSISTANT_DISABLED"],
      [{ signups_assistant: true }, "SIGNUPS_V2_DISABLED"],
    ] as const) {
      flags(values);
      expect(await answer(await call())).toMatchObject({ status: 404, body: { error: { code } } });
    }
    for (const mock of engine) expect(mock).not.toHaveBeenCalled();
  });

  it.each(ALL)("%s needs a fresh session and an owner or admin", async (_name, call) => {
    club({ role: "viewer" });
    expect((await call()).status).toBe(403);
    club();
    mocks.requireFreshClubSession.mockRejectedValue(new Error("none"));
    expect((await call()).status).toBe(401);
    for (const mock of engine) expect(mock).not.toHaveBeenCalled();
  });

  it.each(WRITES)("%s refuses another site, and a club that cannot change content", async (_name, call) => {
    expect((await call({ "sec-fetch-site": "cross-site" })).status).toBe(403);
    club({ lifecycle: "suspended", publicAccess: "suspended" });
    expect((await call()).status).toBe(403);
    for (const mock of engine) expect(mock).not.toHaveBeenCalled();
  });
});

describe("answers", () => {
  it("preview returns the card and its id, and refuses a malformed operation id", async () => {
    mocks.previewAsked.mockResolvedValue({ ok: true, shown: SHOWN });
    expect(await answer(await previewRoute.POST(request("preview", { ...ASKED, operationId: ACTION.toUpperCase() })))).toEqual({ status: 200, body: SHOWN });
    const { operationId, ...asked } = ASKED;
    expect(mocks.previewAsked).toHaveBeenCalledWith(expect.anything(), { actionId: operationId, ...asked });
    for (const wrong of [{ operationId: "x" }, { asked: "delete" }, { asked: [] }, { asked: [{ field: "waivers", waiverIds: [] }] }, { change: {} }]) {
      expect((await previewRoute.POST(request("preview", { ...ASKED, ...wrong }))).status).toBe(400);
    }
    expect((await previewRoute.POST(request("preview"))).status).toBe(400);
  });

  it("apply answers a conflict with the fresh card, or with the reason there is none", async () => {
    const conflict = { ok: false, code: "ASSISTANT_CONFLICT", status: 409 };
    mocks.applyAction.mockResolvedValueOnce({ ...conflict, fresh: { ok: true, shown: { ...SHOWN, actionId: FORM } } });
    expect(await answer(await WRITES[2][1]())).toMatchObject({
      status: 409, body: { error: { code: "ASSISTANT_CONFLICT", message: "This form changed since the preview." }, fresh: { actionId: FORM, card: CARD }, reason: null },
    });
    mocks.applyAction.mockResolvedValueOnce({ ...conflict, fresh: { ok: false, code: "FORM_ARCHIVED", status: 422 } });
    expect(await answer(await WRITES[2][1]())).toMatchObject({ status: 409, body: { fresh: null, reason: { code: "FORM_ARCHIVED" } } });
  });

  it("undo confirms a reopen only on confirmReopen: true, and says what would come back", async () => {
    const restores = { status: "open", opensAt: null, closesAt: null };
    mocks.undoAction.mockResolvedValue({ ok: false, code: "REOPEN_CONFIRMATION_REQUIRED", status: 409, restores });
    for (const body of [{}, { confirmReopen: "true" }, { confirmReopen: 1 }, undefined]) {
      expect(await answer(await undoRoute.POST(request(`actions/${ACTION}/undo`, body), params()))).toMatchObject({
        status: 409, body: { error: { code: "REOPEN_CONFIRMATION_REQUIRED", restores } },
      });
      expect(mocks.undoAction).toHaveBeenLastCalledWith(expect.anything(), { actionId: ACTION, confirmReopen: false });
    }
    await undoRoute.POST(request(`actions/${ACTION}/undo`, { confirmReopen: true }), params());
    expect(mocks.undoAction).toHaveBeenLastCalledWith(expect.anything(), { actionId: ACTION, confirmReopen: true });
  });

  it("says a write is unconfirmed, not failed, when the server loses track of it", async () => {
    mocks.applyAction.mockRejectedValue(new Error("private detail"));
    mocks.undoAction.mockRejectedValue(new Error("private detail"));
    for (const [, call] of WRITES.slice(2)) {
      const result = await answer(await call());
      expect(result).toMatchObject({ status: 503, body: { error: { code: "ASSISTANT_UNCONFIRMED" } } });
      expect(JSON.stringify(result)).not.toContain("private detail");
    }
  });

  it("refuses a malformed action or form id before the engine", async () => {
    expect((await applyRoute.POST(request("actions/x/apply"), params("x"))).status).toBe(404);
    expect((await undoRoute.POST(request("actions/x/undo", {}), params("x"))).status).toBe(404);
    expect((await historyRoute.GET(request("actions?formId=x"))).status).toBe(404);
    for (const mock of engine) expect(mock).not.toHaveBeenCalled();
    await historyRoute.GET(request(`actions?formId=${FORM}`));
    expect(mocks.listHistory).toHaveBeenCalledWith(expect.anything(), FORM);
  });

  it("chat answers with the reply, with the reason, or with one fixed code that never repeats what staff typed", async () => {
    mocks.answerMessage.mockResolvedValueOnce({ ok: true, reply: { kind: "nothing" } });
    expect(await answer(await WRITES[1][1]())).toEqual({ status: 200, body: { kind: "nothing" } });
    mocks.answerMessage.mockResolvedValueOnce({ ok: false, code: "ASSISTANT_CLUB_LIMIT", status: 429 });
    expect(await answer(await WRITES[1][1]())).toMatchObject({ status: 429, body: { error: { code: "ASSISTANT_CLUB_LIMIT" } } });
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    mocks.answerMessage.mockRejectedValueOnce(new Error("what staff typed"));
    const result = await answer(await WRITES[1][1]());
    expect(result).toMatchObject({ status: 503, body: { error: { code: "ASSISTANT_DOWN" } } });
    expect(JSON.stringify([result, log.mock.calls])).not.toContain("what staff typed");
    log.mockRestore();
  });
});
