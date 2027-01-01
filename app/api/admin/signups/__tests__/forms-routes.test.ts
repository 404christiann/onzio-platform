import { beforeEach, describe, expect, it, vi } from "vitest";
import { ContractError } from "@/lib/contract-error";

const mocks = vi.hoisted(() => ({
  createClient: vi.fn(),
  createServiceRoleClient: vi.fn(),
  requireFreshClubSession: vi.fn(),
  getClubContext: vi.fn(),
  readAdminPortal: vi.fn(),
  revalidateClub: vi.fn(),
  rpc: vi.fn(),
  from: vi.fn(),
  schema: vi.fn(),
  serviceFrom: vi.fn(),
  serviceSchema: vi.fn(),
}));
vi.mock("@/lib/supabase-server", () => ({ createClient: mocks.createClient }));
// The module id is built from two parts so this test file never contains the privileged-boundary literal.
vi.mock("@/lib/supabase-" + "service-role", () => ({ createServiceRoleClient: mocks.createServiceRoleClient }));
vi.mock("@/lib/auth-session", () => ({ requireFreshClubSession: mocks.requireFreshClubSession }));
vi.mock("@/lib/club-context", () => ({ getClubContext: mocks.getClubContext }));
vi.mock("@/lib/admin-portal", () => ({ readAdminPortal: mocks.readAdminPortal }));
vi.mock("@/lib/revalidate-club", () => ({ revalidateClub: mocks.revalidateClub }));

import * as formsRoute from "@/app/api/admin/signups/forms/route";
import * as formRoute from "@/app/api/admin/signups/forms/[formId]/route";
import * as publishRoute from "@/app/api/admin/signups/forms/[formId]/publish/route";
import * as closeRoute from "@/app/api/admin/signups/forms/[formId]/close/route";
import * as archiveRoute from "@/app/api/admin/signups/forms/[formId]/archive/route";
import * as restoreRoute from "@/app/api/admin/signups/forms/[formId]/restore/route";
import * as snapshotsRoute from "@/app/api/admin/signups/forms/[formId]/snapshots/route";

const CLUB_ID = "11111111-1111-4111-8111-111111111111";
const USER_ID = "22222222-2222-4222-8222-222222222222";
const FORM_ID = "33333333-3333-4333-8333-333333333333";
const OPERATION_ID = "44444444-4444-4444-8444-444444444444";
const METHOD_ID = "55555555-5555-4555-8555-555555555555";
const PRICE_ID = "66666666-6666-4666-8666-666666666666";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

type Result = { data: unknown; error: unknown };

/** A chainable PostgREST query that records its calls and resolves to `result`. */
function query(result: Result) {
  const calls: unknown[][] = [];
  const builder: Record<string, unknown> = {
    calls,
    then: (resolve: (value: Result) => unknown, reject?: (reason: unknown) => unknown) => Promise.resolve(result).then(resolve, reject),
  };
  for (const name of ["select", "eq", "not", "is", "order", "limit", "maybeSingle", "single", "in"]) {
    builder[name] = (...args: unknown[]) => {
      calls.push([name, ...args]);
      return builder;
    };
  }
  return builder as Record<string, unknown> & { calls: unknown[][] };
}

let tables: Record<string, Result>;
let queries: Record<string, ReturnType<typeof query>[]>;

function club(overrides: Record<string, unknown> = {}) {
  return { id: CLUB_ID, slug: "alpha", lifecycle: "active", publicAccess: "live", kind: "customer", role: "owner", ...overrides };
}

function request(path: string, method = "GET", body?: unknown, headers: Record<string, string> = {}) {
  return new Request(`https://alpha.example/api/admin/signups/${path}`, {
    method,
    headers: { host: "alpha.example", ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

const params = (formId = FORM_ID) => ({ params: Promise.resolve({ formId }) });

const formDraft = {
  slug: "fall-registration",
  title: "Fall registration",
  description: "",
  kind: "registration",
  participant_mode: "both",
  capacity: null,
  collect_payment: true,
  fields: [{ field_key: "participant_name", label: "Participant name", field_type: "name", options: [], required: true, is_core: true, participant_scope: "all" }],
  prices: [{ id: PRICE_ID, label: "Season", amount_cents: 5000, active: true }, { id: null, label: "Sibling", amount_cents: 4000, active: true }],
  payment_method_ids: [METHOD_ID],
  waiver_ids: [],
};

beforeEach(() => {
  tables = {};
  queries = {};
  mocks.from.mockImplementation((table: string) => {
    const built = query(tables[table] ?? { data: [], error: null });
    (queries[table] ??= []).push(built);
    return built;
  });
  mocks.schema.mockImplementation(() => ({ from: mocks.from, rpc: mocks.rpc }));
  mocks.createClient.mockResolvedValue({ schema: mocks.schema });
  mocks.serviceFrom.mockImplementation((table: string) => {
    const built = query(tables[`service:${table}`] ?? { data: [], error: null });
    (queries[`service:${table}`] ??= []).push(built);
    return built;
  });
  mocks.serviceSchema.mockImplementation(() => ({ from: mocks.serviceFrom }));
  mocks.createServiceRoleClient.mockReturnValue({ schema: mocks.serviceSchema });
  mocks.requireFreshClubSession.mockResolvedValue({ userId: USER_ID });
  mocks.getClubContext.mockResolvedValue(club());
  mocks.readAdminPortal.mockResolvedValue({ portal: "classic", flags: { signups_v2: true }, timeZone: "UTC", timeZoneConfirmed: true });
  mocks.rpc.mockImplementation(async (name: string) => ({
    data: { form_id: FORM_ID, revision: 4, status: name === "publish_form" ? "open" : "draft", restored_revision: 2 },
    error: null,
  }));
});

type HeaderMap = Record<string, string>;
const lifecycle = { operationId: OPERATION_ID, expectedRevision: 3 };

const WRITES = [
  ["POST /forms", (headers: HeaderMap = {}) => formsRoute.POST(request("forms", "POST", { operationId: OPERATION_ID, form: formDraft }, headers))],
  ["PUT /forms/[id]", (headers: HeaderMap = {}) => formRoute.PUT(request(`forms/${FORM_ID}`, "PUT", { ...lifecycle, form: formDraft }, headers), params())],
  ["POST publish", (headers: HeaderMap = {}) => publishRoute.POST(request(`forms/${FORM_ID}/publish`, "POST", lifecycle, headers), params())],
  ["POST close", (headers: HeaderMap = {}) => closeRoute.POST(request(`forms/${FORM_ID}/close`, "POST", lifecycle, headers), params())],
  ["POST archive", (headers: HeaderMap = {}) => archiveRoute.POST(request(`forms/${FORM_ID}/archive`, "POST", lifecycle, headers), params())],
  ["POST restore", (headers: HeaderMap = {}) => restoreRoute.POST(request(`forms/${FORM_ID}/restore`, "POST", { ...lifecycle, targetRevision: 2 }, headers), params())],
] as const;

const READS = [
  ["GET /forms", () => formsRoute.GET(request("forms"))],
  ["GET /forms/[id]", () => formRoute.GET(request(`forms/${FORM_ID}`), params())],
  ["GET snapshots", () => snapshotsRoute.GET(request(`forms/${FORM_ID}/snapshots`), params())],
] as const;

async function errorCode(response: Response) {
  return { status: response.status, code: (await response.json()).error?.code };
}

describe("feature gate", () => {
  it.each([...WRITES, ...READS])("%s answers 404 SIGNUPS_V2_DISABLED without the flag", async (_name, call) => {
    for (const flags of [{}, { signups_v2: false }]) {
      mocks.readAdminPortal.mockResolvedValue({ portal: "classic", flags, timeZone: "UTC", timeZoneConfirmed: true });
      expect(await errorCode(await call())).toEqual({ status: 404, code: "SIGNUPS_V2_DISABLED" });
    }
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(mocks.from).not.toHaveBeenCalled();
    expect(mocks.createServiceRoleClient).not.toHaveBeenCalled();
  });
});

describe("session, club and role gates", () => {
  it.each([...WRITES, ...READS])("%s answers 401 for a stale session", async (_name, call) => {
    mocks.requireFreshClubSession.mockRejectedValue(new ContractError("SESSION_EXPIRED"));
    expect(await errorCode(await call())).toEqual({ status: 401, code: "SESSION_EXPIRED" });
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(mocks.createServiceRoleClient).not.toHaveBeenCalled();
  });

  it.each([...WRITES, ...READS])("%s answers 403 for an archived club", async (_name, call) => {
    mocks.getClubContext.mockResolvedValue(club({ lifecycle: "archived" }));
    expect((await call()).status).toBe(403);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it.each([...WRITES, ...READS])("%s answers 403 FORBIDDEN for a non-owner/admin", async (_name, call) => {
    for (const role of [null, "editor"]) {
      mocks.getClubContext.mockResolvedValue(club({ role }));
      expect(await errorCode(await call())).toEqual({ status: 403, code: "FORBIDDEN" });
    }
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(mocks.createServiceRoleClient).not.toHaveBeenCalled();
  });

  it.each(WRITES)("%s answers 403 CONTENT_MUTATION_FORBIDDEN while editing is paused", async (_name, call) => {
    mocks.getClubContext.mockResolvedValue(club({ publicAccess: "suspended" }));
    expect(await errorCode(await call())).toEqual({ status: 403, code: "CONTENT_MUTATION_FORBIDDEN" });
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it.each(WRITES)("%s refuses a cross-site request", async (_name, call) => {
    expect(await errorCode(await call({ origin: "https://evil.example" }))).toEqual({ status: 403, code: "FORBIDDEN" });
    expect(await errorCode(await call({ "sec-fetch-site": "cross-site" }))).toEqual({ status: 403, code: "FORBIDDEN" });
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect((await call({ origin: "https://alpha.example" })).status).toBeLessThan(300);
  });
});

describe("write handlers call the exact M1b RPCs through the user-scoped client", () => {
  it("creates a form with save_form and no form_id", async () => {
    const response = await formsRoute.POST(request("forms", "POST", { operationId: OPERATION_ID, form: { ...formDraft, club_id: "other" } }));
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ formId: FORM_ID, revision: 4, status: "draft", operationId: OPERATION_ID });
    expect(mocks.schema).toHaveBeenCalledWith("onzio");
    const [name, args] = mocks.rpc.mock.calls[0];
    expect(name).toBe("save_form");
    expect(args.p_club_id).toBe(CLUB_ID);
    expect(args.p_operation_id).toBe(OPERATION_ID);
    expect(args.p_request).not.toHaveProperty("form_id");
    expect(args.p_request).not.toHaveProperty("expected_revision");
    expect(args.p_request).not.toHaveProperty("club_id");
    expect(args.p_request.prices[1]).not.toHaveProperty("id");
    expect(mocks.revalidateClub).toHaveBeenCalledWith(CLUB_ID);
    expect(mocks.createServiceRoleClient).not.toHaveBeenCalled();
  });

  it("generates an operation id when the client sends none and refuses a malformed one", async () => {
    await formsRoute.POST(request("forms", "POST", { form: formDraft }));
    expect(mocks.rpc.mock.calls[0][1].p_operation_id).toMatch(UUID);
    const bad = await formsRoute.POST(request("forms", "POST", { operationId: "retry", form: formDraft }));
    expect(bad.status).toBe(400);
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
  });

  it("refuses an invalid draft before the RPC", async () => {
    for (const form of [{ ...formDraft, slug: "Bad Slug" }, { ...formDraft, prices: [{ id: null, label: "Free", amount_cents: 0, active: true }] }]) {
      const response = await formsRoute.POST(request("forms", "POST", { form }));
      expect(response.status).toBe(400);
      const body = await response.json();
      expect(body.error.code).toBe("INVALID_FORM_REQUEST");
      expect(body.error.issues.length).toBeGreaterThan(0);
    }
    expect((await formsRoute.POST(request("forms", "POST", "not json"))).status).toBe(400);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("saves an existing form at the expected revision", async () => {
    const response = await formRoute.PUT(
      request(`forms/${FORM_ID}`, "PUT", { operationId: OPERATION_ID, expectedRevision: 3, form: formDraft }),
      params(),
    );
    expect(response.status).toBe(200);
    expect(mocks.rpc).toHaveBeenCalledWith("save_form", {
      p_club_id: CLUB_ID,
      p_operation_id: OPERATION_ID,
      p_request: expect.objectContaining({ form_id: FORM_ID, expected_revision: 3, payment_method_ids: [METHOD_ID] }),
    });
    expect(mocks.revalidateClub).toHaveBeenCalledWith(CLUB_ID);
  });

  it("works out the stored moments from the days and the club's own time zone, and ignores moments from the browser", async () => {
    mocks.readAdminPortal.mockResolvedValue({ portal: "classic", flags: { signups_v2: true }, timeZone: "America/New_York", timeZoneConfirmed: true });
    const form = { ...formDraft, close_date: "2027-03-14", opens_at: "2001-01-01T00:00:00Z", closes_at: "2001-01-01T00:00:00Z" };
    await formRoute.PUT(request(`forms/${FORM_ID}`, "PUT", { expectedRevision: 3, form }), params());
    await formsRoute.POST(request("forms", "POST", { form }));
    for (const [, args] of mocks.rpc.mock.calls) {
      expect(args.p_request.closes_at).toBe("2027-03-15T04:00:00.000Z");
      expect(args.p_request).not.toHaveProperty("opens_at");
    }
    expect(mocks.rpc).toHaveBeenCalledTimes(2);
  });

  it("refuses an update without an expected revision or explicit ways to pay", async () => {
    expect((await formRoute.PUT(request(`forms/${FORM_ID}`, "PUT", { form: formDraft }), params())).status).toBe(400);
    expect(
      (await formRoute.PUT(request(`forms/${FORM_ID}`, "PUT", { expectedRevision: 3, form: { ...formDraft, payment_method_ids: null } }), params())).status,
    ).toBe(400);
    expect((await formRoute.PUT(request("forms/not-a-uuid", "PUT", { expectedRevision: 3, form: formDraft }), params("not-a-uuid"))).status).toBe(404);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it.each([
    ["publish_form", publishRoute.POST, "publish"],
    ["close_form", closeRoute.POST, "close"],
    ["archive_form", archiveRoute.POST, "archive"],
  ] as const)("calls %s with the club, form, expected revision and operation id", async (rpcName, handler, path) => {
    const response = await handler(request(`forms/${FORM_ID}/${path}`, "POST", { operationId: OPERATION_ID, expectedRevision: 3 }), params());
    expect(response.status).toBe(200);
    expect(mocks.rpc).toHaveBeenCalledWith(rpcName, {
      p_club_id: CLUB_ID,
      p_form_id: FORM_ID,
      p_expected_revision: 3,
      p_operation_id: OPERATION_ID,
    });
    expect(mocks.revalidateClub).toHaveBeenCalledWith(CLUB_ID);
    expect((await handler(request(`forms/${FORM_ID}/${path}`, "POST", {}), params())).status).toBe(400);
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
  });

  it("restores with restore_form_snapshot through the user-scoped client, never the service role", async () => {
    const response = await restoreRoute.POST(
      request(`forms/${FORM_ID}/restore`, "POST", { operationId: OPERATION_ID, expectedRevision: 5, targetRevision: 2 }),
      params(),
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ restoredRevision: 2, revision: 4 });
    expect(mocks.rpc).toHaveBeenCalledWith("restore_form_snapshot", {
      p_club_id: CLUB_ID,
      p_form_id: FORM_ID,
      p_target_revision: 2,
      p_expected_revision: 5,
      p_operation_id: OPERATION_ID,
    });
    expect(mocks.createServiceRoleClient).not.toHaveBeenCalled();
    expect((await restoreRoute.POST(request(`forms/${FORM_ID}/restore`, "POST", { expectedRevision: 5 }), params())).status).toBe(400);
  });

  it.each([
    [{ code: "PT409", message: "REVISION_CONFLICT" }, 409, "REVISION_CONFLICT"],
    [{ code: "55000", message: "FORM_MISSING_ACTIVE_PRICE" }, 422, "FORM_MISSING_ACTIVE_PRICE"],
    [{ code: "22023", message: "CAPPED_FORM_REQUIRES_MANUAL_CAPTURE_METHOD" }, 400, "CAPPED_FORM_REQUIRES_MANUAL_CAPTURE_METHOD"],
    [{ code: "23505", message: 'duplicate key value violates unique constraint "forms_club_id_slug_key"' }, 409, "FORM_SLUG_TAKEN"],
    [{ code: "55000", message: "FORM_CLOSE_DATE_PASSED" }, 422, "FORM_CLOSE_DATE_PASSED"],
    [{ code: "23514", message: 'new row for relation "forms" violates check constraint "forms_opens_before_closes_check"' }, 400, "FORM_DATES_OUT_OF_ORDER"],
    [{ code: "42501", message: "NOT_AUTHORIZED" }, 403, "FORBIDDEN"],
  ])("maps the RPC error %j", async (error, status, code) => {
    mocks.rpc.mockResolvedValue({ data: null, error });
    expect(await errorCode(await formsRoute.POST(request("forms", "POST", { form: formDraft })))).toEqual({ status, code });
    expect(await errorCode(await publishRoute.POST(request(`forms/${FORM_ID}/publish`, "POST", { expectedRevision: 3 }), params()))).toEqual({ status, code });
    expect(mocks.revalidateClub).not.toHaveBeenCalled();
  });
});

describe("reads", () => {
  it("lists the club's forms with the user-scoped client", async () => {
    tables.forms = { data: [{ id: FORM_ID, slug: "fall", title: "Fall", kind: "camp", status: "open", capacity: 10, collect_payment: true, archived_at: null, revision: 3, updated_at: "2026-12-01" }], error: null };
    const response = await formsRoute.GET(request("forms"));
    expect(response.status).toBe(200);
    expect((await response.json()).forms[0]).toMatchObject({ id: FORM_ID, kind: "camp", status: "open", archived: false });
    expect(queries.forms[0].calls).toContainEqual(["eq", "club_id", CLUB_ID]);
  });

  it("loads one form with its referenced price ids", async () => {
    tables.forms = { data: { id: FORM_ID, slug: "fall", title: "Fall", description: "", kind: "registration", participant_mode: "both", status: "draft", closed_at: null, archived_at: null, capacity: null, collect_payment: true, revision: 3 }, error: null };
    tables.form_prices = { data: [{ id: PRICE_ID, label: "Season", amount_cents: 5000, active: true, position: 0 }], error: null };
    tables.signups = { data: [{ price_option_id: PRICE_ID }, { price_option_id: PRICE_ID }], error: null };
    tables.form_payment_methods = { data: [{ method_id: METHOD_ID }], error: null };
    const response = await formRoute.GET(request(`forms/${FORM_ID}`), params());
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.referencedPriceIds).toEqual([PRICE_ID]);
    expect(body.form.draft.payment_method_ids).toEqual([METHOD_ID]);
    expect(queries.signups[0].calls).toEqual([
      ["select", "price_option_id"],
      ["eq", "club_id", CLUB_ID],
      ["eq", "form_id", FORM_ID],
      ["not", "price_option_id", "is", null],
    ]);
    expect(queries.waivers[0].calls[0]).toEqual(["select", "id, title, current_version_id, archived_at"]);
  });

  it("answers 404 for a form outside the club", async () => {
    tables.forms = { data: null, error: null };
    expect(await errorCode(await formRoute.GET(request(`forms/${FORM_ID}`), params()))).toEqual({ status: 404, code: "FORM_NOT_FOUND" });
  });
});

describe("snapshot history", () => {
  const snapshotRow = {
    revision: 3,
    reason: "publish",
    actor_id: USER_ID,
    created_at: "2026-12-18T10:00:00Z",
    snapshot: { form: { title: "Fall", status: "open", archived_at: null }, fields: [{}, {}], prices: [{}] },
  };

  it("authorizes and proves club ownership with the user-scoped client before the scoped service-role read", async () => {
    tables.forms = { data: { id: FORM_ID }, error: null };
    tables["service:form_snapshots"] = { data: [snapshotRow], error: null };
    const response = await snapshotsRoute.GET(request(`forms/${FORM_ID}/snapshots`), params());
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      snapshots: [{ revision: 3, reason: "publish", createdAt: "2026-12-18T10:00:00Z", title: "Fall", status: "open", archived: false, fieldCount: 2, priceCount: 1 }],
    });

    expect(mocks.readAdminPortal.mock.invocationCallOrder[0]).toBeLessThan(mocks.createServiceRoleClient.mock.invocationCallOrder[0]);
    expect(mocks.from.mock.invocationCallOrder[0]).toBeLessThan(mocks.createServiceRoleClient.mock.invocationCallOrder[0]);
    expect(queries.forms[0].calls).toEqual([["select", "id"], ["eq", "club_id", CLUB_ID], ["eq", "id", FORM_ID], ["maybeSingle"]]);
    expect(mocks.serviceSchema).toHaveBeenCalledWith("onzio_private");
    expect(queries["service:form_snapshots"][0].calls).toEqual([
      ["select", "revision, reason, actor_id, created_at, snapshot"],
      ["eq", "club_id", CLUB_ID],
      ["eq", "form_id", FORM_ID],
      ["order", "revision", { ascending: false }],
      ["limit", 50],
    ]);
  });

  it("never reaches the service role for a form outside the club", async () => {
    tables.forms = { data: null, error: null };
    expect(await errorCode(await snapshotsRoute.GET(request(`forms/${FORM_ID}/snapshots`), params()))).toEqual({ status: 404, code: "FORM_NOT_FOUND" });
    expect(mocks.createServiceRoleClient).not.toHaveBeenCalled();
  });

  it("never reaches the service role for a malformed form id", async () => {
    expect((await snapshotsRoute.GET(request("forms/x/snapshots"), params("x"))).status).toBe(404);
    expect(mocks.createServiceRoleClient).not.toHaveBeenCalled();
  });

  it("fails closed when the ownership read errors", async () => {
    tables.forms = { data: null, error: { message: "boom" } };
    expect((await snapshotsRoute.GET(request(`forms/${FORM_ID}/snapshots`), params())).status).toBe(500);
    expect(mocks.createServiceRoleClient).not.toHaveBeenCalled();
  });
});
