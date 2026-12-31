import { beforeEach, describe, expect, it, vi } from "vitest";
import { WaiverError } from "@/lib/waiver-contracts";

const mocks = vi.hoisted(() => ({
  createClient: vi.fn(),
  requireFreshClubSession: vi.fn(),
  getClubContext: vi.fn(),
  readAdminPortal: vi.fn(),
  revalidateClub: vi.fn(),
  createClubWaiverRequest: vi.fn(),
  sendSignupPaymentReminderEmail: vi.fn(),
  closeOpenSignupCheckout: vi.fn(),
  verifiedClubRequestOrigin: vi.fn(),
  rpc: vi.fn(),
  from: vi.fn(),
  schema: vi.fn(),
}));
vi.mock("@/lib/supabase-server", () => ({ createClient: mocks.createClient }));
vi.mock("@/lib/auth-session", () => ({ requireFreshClubSession: mocks.requireFreshClubSession }));
vi.mock("@/lib/club-context", () => ({ getClubContext: mocks.getClubContext }));
vi.mock("@/lib/admin-portal", () => ({ readAdminPortal: mocks.readAdminPortal }));
vi.mock("@/lib/revalidate-club", () => ({ revalidateClub: mocks.revalidateClub }));
vi.mock("@/lib/waiver-admin", () => ({ createClubWaiverRequest: mocks.createClubWaiverRequest }));
vi.mock("@/lib/stripe-config", () => ({ verifiedClubRequestOrigin: mocks.verifiedClubRequestOrigin }));
vi.mock("@/lib/email/send-signup-payment-reminder-email", () => ({
  sendSignupPaymentReminderEmail: mocks.sendSignupPaymentReminderEmail,
}));
vi.mock("@/lib/signups/stripe-payment-provider", () => ({ closeOpenSignupCheckout: mocks.closeOpenSignupCheckout }));

import * as listRoute from "@/app/api/admin/signups/responses/route";
import * as exportRoute from "@/app/api/admin/signups/responses/export/route";
import * as detailRoute from "@/app/api/admin/signups/responses/[signupId]/route";
import * as markPaidRoute from "@/app/api/admin/signups/responses/[signupId]/mark-paid/route";
import * as undoRoute from "@/app/api/admin/signups/responses/[signupId]/undo-mark-paid/route";
import * as waiveRoute from "@/app/api/admin/signups/responses/[signupId]/waive/route";
import * as refundRoute from "@/app/api/admin/signups/responses/[signupId]/mark-refunded/route";
import * as cancelRoute from "@/app/api/admin/signups/responses/[signupId]/cancel/route";
import * as remindRoute from "@/app/api/admin/signups/responses/[signupId]/remind/route";
import { resetPaymentReminderSlots } from "@/lib/signups/responses-service";

const CLUB_ID = "11111111-1111-4111-8111-111111111111";
const USER_ID = "22222222-2222-4222-8222-222222222222";
const SIGNUP_ID = "33333333-3333-4333-8333-333333333333";
const OPERATION_ID = "44444444-4444-4444-8444-444444444444";
const METHOD_ID = "55555555-5555-4555-8555-555555555555";
const WAIVER_ID = "66666666-6666-4666-8666-666666666666";
const PAYMENT_ID = "77777777-7777-4777-8777-777777777777";
const FORM_ID = "88888888-8888-4888-8888-888888888888";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

type Result = { data: unknown; error: unknown; count?: number | null };

/** A chainable PostgREST query that records its calls and resolves to `result`. */
function query(result: Result) {
  const calls: unknown[][] = [];
  const builder: Record<string, unknown> = {
    calls,
    then: (resolve: (value: Result) => unknown, reject?: (reason: unknown) => unknown) => Promise.resolve(result).then(resolve, reject),
  };
  for (const name of ["select", "eq", "gt", "not", "is", "or", "order", "range", "limit", "maybeSingle", "single", "in"]) {
    builder[name] = (...args: unknown[]) => {
      calls.push([name, ...args]);
      return builder;
    };
  }
  return builder as Record<string, unknown> & { calls: unknown[][] };
}

let tables: Record<string, Result | Result[]>;
let queries: Record<string, ReturnType<typeof query>[]>;

function club(overrides: Record<string, unknown> = {}) {
  return {
    id: CLUB_ID,
    slug: "alpha",
    name: "Alpha FC",
    primaryDomain: "alpha.example",
    lifecycle: "active",
    publicAccess: "live",
    kind: "customer",
    role: "owner",
    ...overrides,
  };
}

function signupRow(overrides: Record<string, unknown> = {}) {
  return {
    signup_id: SIGNUP_ID,
    form_id: FORM_ID,
    form_slug: "fall",
    form_title: "Fall registration",
    form_kind: "registration",
    form_capacity: 20,
    form_collect_payment: true,
    participant_type: "minor",
    answers: { participant_name: "Sam Rivera" },
    contact_email: "parent@example.com",
    contact_email_normalized: "parent@example.com",
    price_option_id: METHOD_ID,
    price_label: "Season",
    amount_cents: 12500,
    spot_confirmed_at: null,
    spot_confirmed: false,
    cancelled_at: null,
    cancelled_by: null,
    submitted_at: "2026-12-01T09:00:00.000Z",
    payment_id: PAYMENT_ID,
    payment_status: "unpaid",
    payment_method_id: null,
    payment_method_label: null,
    payment_method_kind: null,
    payment_provider: null,
    amount_refunded_cents: 0,
    payment_confirmed_at: null,
    payment_confirmed_via: null,
    has_active_hold: false,
    active_hold_capture_before: null,
    waivers_required_count: 1,
    waivers_signed_count: 0,
    all_waivers_signed: false,
    waiver_statuses: [{ waiver_id: WAIVER_ID, waiver_title: "Liability", signed: false, match_kind: null }],
    has_email_matched_waiver: false,
    email_matched_signed_for_names: [],
    ...overrides,
  };
}

function request(path: string, method = "GET", body?: unknown, headers: Record<string, string> = {}) {
  return new Request(`https://alpha.example/api/admin/signups/responses${path}`, {
    method,
    headers: { host: "alpha.example", ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

const params = (signupId = SIGNUP_ID) => ({ params: Promise.resolve({ signupId }) });

beforeEach(() => {
  tables = {};
  queries = {};
  resetPaymentReminderSlots();
  mocks.from.mockImplementation((table: string) => {
    const configured = tables[table];
    const index = queries[table]?.length ?? 0;
    const result = Array.isArray(configured) ? configured[Math.min(index, configured.length - 1)] : configured;
    const built = query(result ?? { data: [], error: null });
    (queries[table] ??= []).push(built);
    return built;
  });
  mocks.schema.mockImplementation(() => ({ from: mocks.from, rpc: mocks.rpc }));
  mocks.createClient.mockResolvedValue({ schema: mocks.schema });
  mocks.requireFreshClubSession.mockResolvedValue({ userId: USER_ID });
  mocks.getClubContext.mockResolvedValue(club());
  mocks.readAdminPortal.mockResolvedValue({ portal: "classic", flags: { signups_v2: true }, timeZone: "UTC", timeZoneConfirmed: true });
  mocks.verifiedClubRequestOrigin.mockReturnValue("https://alpha.example");
  mocks.sendSignupPaymentReminderEmail.mockResolvedValue({ status: "sent", messageId: "msg_1" });
  mocks.rpc.mockImplementation(async (name: string) => ({
    data: name === "cancel_signup"
      ? { signup_id: SIGNUP_ID, cancelled_at: "2026-12-02T00:00:00Z", cancelled_by: USER_ID, has_active_hold: false }
      : name === "mark_signup_payment_refunded"
        ? { signup_id: SIGNUP_ID, payment_id: PAYMENT_ID, status: "refunded", amount_refunded_cents: 500, cancelled_at: null }
        : { signup_id: SIGNUP_ID, payment_id: PAYMENT_ID, status: name === "waive_signup_payment" ? "waived" : "paid", spot_confirmed_at: "2026-12-02T00:00:00Z" },
    error: null,
  }));
});

type HeaderMap = Record<string, string>;

const ACTIONS = [
  ["mark-paid", "mark_signup_payment_paid", (body: unknown, headers: HeaderMap = {}) => markPaidRoute.POST(request(`/${SIGNUP_ID}/mark-paid`, "POST", body, headers), params())],
  ["undo-mark-paid", "undo_mark_signup_payment_paid", (body: unknown, headers: HeaderMap = {}) => undoRoute.POST(request(`/${SIGNUP_ID}/undo-mark-paid`, "POST", body, headers), params())],
  ["waive", "waive_signup_payment", (body: unknown, headers: HeaderMap = {}) => waiveRoute.POST(request(`/${SIGNUP_ID}/waive`, "POST", body, headers), params())],
  ["mark-refunded", "mark_signup_payment_refunded", (body: unknown, headers: HeaderMap = {}) => refundRoute.POST(request(`/${SIGNUP_ID}/mark-refunded`, "POST", body, headers), params())],
  ["cancel", "cancel_signup", (body: unknown, headers: HeaderMap = {}) => cancelRoute.POST(request(`/${SIGNUP_ID}/cancel`, "POST", body, headers), params())],
] as const;

const VALID_BODY: Record<string, unknown> = {
  "mark-paid": { operationId: OPERATION_ID },
  "undo-mark-paid": { operationId: OPERATION_ID },
  waive: { operationId: OPERATION_ID },
  "mark-refunded": { amountRefundedCents: 500, operationId: OPERATION_ID },
  cancel: { operationId: OPERATION_ID },
};

const WRITES = [
  ...ACTIONS.map(([name, , call]) => [`POST ${name}`, (headers?: HeaderMap) => call(VALID_BODY[name], headers)] as const),
  ["POST remind", (headers: HeaderMap = {}) => remindRoute.POST(request(`/${SIGNUP_ID}/remind`, "POST", { kind: "payment" }, headers), params())] as const,
];

const READS = [
  ["GET list", () => listRoute.GET(request(""))],
  ["GET export", () => exportRoute.GET(request("/export"))],
  ["GET detail", () => detailRoute.GET(request(`/${SIGNUP_ID}`), params())],
] as const;

async function errorCode(response: Response) {
  return { status: response.status, code: (await response.json()).error?.code };
}

describe("gates", () => {
  it.each([...WRITES, ...READS])("%s answers 404 SIGNUPS_V2_DISABLED without the flag", async (_name, call) => {
    mocks.readAdminPortal.mockResolvedValue({ portal: "classic", flags: {}, timeZone: "UTC", timeZoneConfirmed: true });
    expect(await errorCode(await call())).toEqual({ status: 404, code: "SIGNUPS_V2_DISABLED" });
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(mocks.from).not.toHaveBeenCalled();
  });

  it.each([...WRITES, ...READS])("%s requires a fresh session", async (_name, call) => {
    mocks.requireFreshClubSession.mockRejectedValue(new Error("no session"));
    expect(await errorCode(await call())).toEqual({ status: 401, code: "AUTHENTICATION_REQUIRED" });
  });

  it.each([...WRITES, ...READS])("%s refuses staff who are not owners or admins", async (_name, call) => {
    mocks.getClubContext.mockResolvedValue(club({ role: "editor" }));
    expect(await errorCode(await call())).toEqual({ status: 403, code: "FORBIDDEN" });
  });

  it.each(WRITES)("%s refuses a cross-site request before any work", async (_name, call) => {
    expect(await errorCode(await call({ "sec-fetch-site": "cross-site" }))).toEqual({ status: 403, code: "FORBIDDEN" });
    expect(await errorCode(await call({ origin: "https://evil.example" }))).toEqual({ status: 403, code: "FORBIDDEN" });
    expect(mocks.requireFreshClubSession).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it.each(WRITES)("%s still works while content editing is paused (owners and admins settle payments)", async (_name, call) => {
    mocks.getClubContext.mockResolvedValue(club({ lifecycle: "suspended", publicAccess: "paused" }));
    tables.signup_list = { data: signupRow(), error: null };
    const response = await call();
    expect(response.status).toBe(200);
  });
});

describe("money buttons and cancel call the exact M1b RPCs through the user-scoped client", () => {
  it("marks paid with the method, note and operation id", async () => {
    const response = await markPaidRoute.POST(
      request(`/${SIGNUP_ID}/mark-paid`, "POST", { methodId: METHOD_ID, reason: " cash at practice ", operationId: OPERATION_ID }),
      params(SIGNUP_ID.toUpperCase()),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(mocks.schema).toHaveBeenCalledWith("onzio");
    expect(mocks.rpc).toHaveBeenCalledWith("mark_signup_payment_paid", {
      p_club_id: CLUB_ID,
      p_signup_id: SIGNUP_ID,
      p_method_id: METHOD_ID,
      p_reason: "cash at practice",
      p_operation_id: OPERATION_ID,
    });
    expect(await response.json()).toEqual({
      signupId: SIGNUP_ID,
      paymentId: PAYMENT_ID,
      status: "paid",
      spotConfirmedAt: "2026-12-02T00:00:00Z",
      operationId: OPERATION_ID,
    });
    expect(mocks.revalidateClub).toHaveBeenCalledWith(CLUB_ID);
  });

  it("undoes and waives with a note", async () => {
    await undoRoute.POST(request(`/${SIGNUP_ID}/undo-mark-paid`, "POST", { reason: "mistake", operationId: OPERATION_ID }), params());
    expect(mocks.rpc).toHaveBeenLastCalledWith("undo_mark_signup_payment_paid", {
      p_club_id: CLUB_ID, p_signup_id: SIGNUP_ID, p_reason: "mistake", p_operation_id: OPERATION_ID,
    });
    await waiveRoute.POST(request(`/${SIGNUP_ID}/waive`, "POST", {}), params());
    expect(mocks.rpc).toHaveBeenLastCalledWith("waive_signup_payment", {
      p_club_id: CLUB_ID, p_signup_id: SIGNUP_ID, p_reason: null, p_operation_id: expect.stringMatching(UUID),
    });
    expect(mocks.revalidateClub).toHaveBeenCalledTimes(2);
  });

  it("records a cumulative refund, releasing the spot by default, with no provider event", async () => {
    const response = await refundRoute.POST(request(`/${SIGNUP_ID}/mark-refunded`, "POST", { amountRefundedCents: 500 }), params());
    expect(response.status).toBe(200);
    expect(mocks.rpc).toHaveBeenCalledWith("mark_signup_payment_refunded", {
      p_club_id: CLUB_ID,
      p_signup_id: SIGNUP_ID,
      p_amount_refunded_cents: 500,
      p_release_spot: true,
      p_provider_event_id: null,
      p_reason: null,
      p_operation_id: expect.stringMatching(UUID),
    });
    await refundRoute.POST(request(`/${SIGNUP_ID}/mark-refunded`, "POST", { amountRefundedCents: 500, releaseSpot: false }), params());
    expect(mocks.rpc).toHaveBeenLastCalledWith("mark_signup_payment_refunded", expect.objectContaining({ p_release_spot: false }));
  });

  it("closes a checkout left open once the sign-up is settled or canceled, never when the database refused", async () => {
    const actions = [
      () => markPaidRoute.POST(request(`/${SIGNUP_ID}/mark-paid`, "POST", { operationId: OPERATION_ID }), params()),
      () => waiveRoute.POST(request(`/${SIGNUP_ID}/waive`, "POST", { operationId: OPERATION_ID }), params()),
      () => cancelRoute.POST(request(`/${SIGNUP_ID}/cancel`, "POST", { operationId: OPERATION_ID }), params()),
    ];
    mocks.closeOpenSignupCheckout.mockClear();
    for (const [index, action] of actions.entries()) {
      expect((await action()).status).toBe(200);
      expect(mocks.closeOpenSignupCheckout).toHaveBeenCalledTimes(index + 1);
      expect(mocks.closeOpenSignupCheckout).toHaveBeenLastCalledWith({ clubId: CLUB_ID, signupId: SIGNUP_ID });
    }
    mocks.closeOpenSignupCheckout.mockClear();
    mocks.rpc.mockResolvedValue({ data: null, error: { message: "PAYMENT_NOT_UNPAID", code: "55000" } });
    for (const action of actions) expect((await action()).status).toBeGreaterThanOrEqual(400);
    expect(mocks.closeOpenSignupCheckout).not.toHaveBeenCalled();
  });

  it("returns who canceled the sign-up and when", async () => {
    mocks.rpc.mockResolvedValue({
      data: { signup_id: SIGNUP_ID, cancelled_at: "2026-12-02T00:00:00Z", cancelled_by: USER_ID, has_active_hold: false },
      error: null,
    });
    const response = await cancelRoute.POST(request(`/${SIGNUP_ID}/cancel`, "POST", { operationId: OPERATION_ID }), params());
    expect(await response.json()).toEqual({
      signupId: SIGNUP_ID,
      cancelledAt: "2026-12-02T00:00:00Z",
      cancelledBy: USER_ID,
      operationId: OPERATION_ID,
    });
    expect(mocks.rpc).toHaveBeenCalledWith("cancel_signup", { p_club_id: CLUB_ID, p_signup_id: SIGNUP_ID, p_operation_id: OPERATION_ID });
    expect(mocks.revalidateClub).toHaveBeenCalledWith(CLUB_ID);
  });

  it.each([
    ["mark-paid", "FORM_FULL", "P0001", 409],
    ["mark-paid", "PAYMENT_HOLD_ACTIVE", "55000", 409],
    ["cancel", "PAYMENT_HOLD_ACTIVE", "55000", 409],
    ["waive", "SIGNUP_CANCELLED", "55000", 409],
    ["undo-mark-paid", "CANNOT_UNDO_PROVIDER_PAYMENT", "55000", 409],
    ["undo-mark-paid", "PAYMENT_NOT_PAID", "55000", 409],
    ["mark-refunded", "INVALID_REFUND_AMOUNT", "22023", 400],
    ["cancel", "SIGNUP_NOT_FOUND", "P0002", 404],
  ] as const)("%s maps %s to HTTP %i with its message and no revalidation", async (action, code, sqlstate, status) => {
    mocks.rpc.mockResolvedValue({ data: null, error: { code: sqlstate, message: code } });
    const call = ACTIONS.find(([name]) => name === action)![2];
    const response = await call(VALID_BODY[action]);
    const body = await response.json();
    expect(response.status).toBe(status);
    expect(body.error.code).toBe(code);
    expect(body.error.message).toBeTruthy();
    expect(mocks.revalidateClub).not.toHaveBeenCalled();
  });

  it("maps a bare P0002 to SIGNUP_NOT_FOUND", async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { code: "P0002", message: "query returned no rows" } });
    expect(await errorCode(await waiveRoute.POST(request(`/${SIGNUP_ID}/waive`, "POST", {}), params())))
      .toEqual({ status: 404, code: "SIGNUP_NOT_FOUND" });
  });

  it.each(ACTIONS)("%s refuses a malformed sign-up id or body before the RPC", async (name, _rpc, call) => {
    const route = { "mark-paid": markPaidRoute, "undo-mark-paid": undoRoute, waive: waiveRoute, "mark-refunded": refundRoute, cancel: cancelRoute }[name];
    expect(await errorCode(await route.POST(request(`/nope/${name}`, "POST", VALID_BODY[name]), params("nope"))))
      .toEqual({ status: 404, code: "SIGNUP_NOT_FOUND" });
    expect(await errorCode(await call({ operationId: "nope", amountRefundedCents: 500 })))
      .toEqual({ status: 400, code: "INVALID_SIGNUP_ACTION_REQUEST" });
    expect(await errorCode(await call({ ...(VALID_BODY[name] as object), club_id: CLUB_ID })))
      .toEqual({ status: 400, code: "INVALID_SIGNUP_ACTION_REQUEST" });
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("refuses refunds that are not a positive whole number of cents", async () => {
    for (const amountRefundedCents of [0, -5, 12.5, "500"]) {
      expect(await errorCode(await refundRoute.POST(request(`/${SIGNUP_ID}/mark-refunded`, "POST", { amountRefundedCents }), params())))
        .toEqual({ status: 400, code: "INVALID_SIGNUP_ACTION_REQUEST" });
    }
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
});

describe("reads", () => {
  it("lists one filtered page from signup_list, scoped to the club, newest first", async () => {
    tables.signup_list = { data: [signupRow()], error: null, count: 51 };
    const response = await listRoute.GET(request("?q=sam&paymentStatus=hold_active&waiverStatus=signed&page=2&pageSize=25"));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const body = await response.json();
    expect(body).toMatchObject({ totalCount: 51, page: 2, pageSize: 25, totalPages: 3 });
    expect(body.items[0]).toMatchObject({ signup_id: SIGNUP_ID, payment_status: "unpaid" });
    expect(body.items[0]).not.toHaveProperty("club_id");
    const calls = queries.signup_list[0].calls;
    expect(calls[0][0]).toBe("select");
    expect(String(calls[0][1])).not.toMatch(/club_id|token/);
    expect(calls[0][2]).toEqual({ count: "exact" });
    expect(calls).toEqual(expect.arrayContaining([
      ["eq", "club_id", CLUB_ID],
      ["eq", "has_active_hold", true],
      ["eq", "all_waivers_signed", true],
      ["gt", "waivers_required_count", 0],
      ["is", "cancelled_at", null],
      ["order", "submitted_at", { ascending: false }],
      ["order", "signup_id", { ascending: false }],
      ["range", 25, 49],
    ]));
    expect(calls.find((call) => call[0] === "or")?.[1]).toContain("contact_email.ilike.%sam%");
  });

  it.each([
    ["paymentStatus=free", ["is", "payment_status", null]],
    ["paymentStatus=refunded", ["eq", "payment_status", "refunded"]],
    ["waiverStatus=unsigned", ["eq", "all_waivers_signed", false]],
    ["waiverStatus=email_matched", ["eq", "has_email_matched_waiver", true]],
    ["spotConfirmed=confirmed", ["eq", "spot_confirmed", true]],
    ["spotConfirmed=unconfirmed", ["eq", "spot_confirmed", false]],
    ["cancelled=cancelled", ["not", "cancelled_at", "is", null]],
    [`formId=${FORM_ID}`, ["eq", "form_id", FORM_ID]],
  ])("applies %s", async (search, expected) => {
    tables.signup_list = { data: [], error: null, count: 0 };
    await listRoute.GET(request(`?${search}`));
    expect(queries.signup_list[0].calls).toContainEqual(expected);
  });

  it("shows every sign-up when cancelled=all", async () => {
    tables.signup_list = { data: [], error: null, count: 0 };
    await listRoute.GET(request("?cancelled=all"));
    expect(queries.signup_list[0].calls.some((call) => String(call[1]) === "cancelled_at")).toBe(false);
  });

  it("refuses an invalid filter and a page size over 100", async () => {
    expect(await errorCode(await listRoute.GET(request("?pageSize=101")))).toEqual({ status: 400, code: "INVALID_REQUEST" });
    expect(await errorCode(await listRoute.GET(request("?club_id=x")))).toEqual({ status: 400, code: "INVALID_REQUEST" });
    expect(mocks.from).not.toHaveBeenCalled();
  });

  it("answers an empty page past the end with the real total", async () => {
    tables.signup_list = [{ data: null, error: { code: "PGRST103", message: "range" } }, { data: null, error: null, count: 3 }];
    const body = await (await listRoute.GET(request("?page=9"))).json();
    expect(body).toMatchObject({ items: [], totalCount: 3, page: 9, totalPages: 1 });
  });

  it("fails closed on a read error", async () => {
    tables.signup_list = { data: null, error: { code: "42501", message: "denied" } };
    expect(await errorCode(await listRoute.GET(request("")))).toEqual({ status: 500, code: "DATABASE_OPERATION_FAILED" });
  });

  it("loads one sign-up with labels, payment history, attempts, links and manual methods (no token hashes)", async () => {
    tables.signup_list = { data: signupRow(), error: null };
    tables.form_fields = { data: [{ field_key: "participant_name", label: "Participant name", field_type: "name" }], error: null };
    tables.signup_payment_events = { data: [{ id: 1, from_status: null, to_status: "unpaid", actor_type: "system", created_at: "2026-12-01T09:00:00Z" }], error: null };
    tables.signup_payment_attempts = { data: [], error: null };
    tables.waiver_requests = { data: [{ id: "r1", waiver_id: WAIVER_ID, recipient_email: "parent@example.com", expires_at: "x", sent_at: "y" }], error: null };
    tables.club_payment_methods = { data: [{ id: METHOD_ID, label: "Zelle" }], error: null };
    const response = await detailRoute.GET(request(`/${SIGNUP_ID}`), params());
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.fields).toEqual([{ key: "participant_name", label: "Participant name", fieldType: "name" }]);
    expect(body.paymentEvents[0]).toMatchObject({ id: "1", toStatus: "unpaid" });
    expect(body.waiverRequests).toEqual([{ id: "r1", waiverId: WAIVER_ID, recipientEmail: "parent@example.com", expiresAt: "x", sentAt: "y" }]);
    expect(body.manualPaymentMethods).toEqual([{ id: METHOD_ID, label: "Zelle" }]);
    for (const table of Object.keys(queries)) {
      for (const built of queries[table]) {
        const select = built.calls.find((call) => call[0] === "select");
        expect(String(select?.[1]), table).not.toMatch(/token_hash|status_token/);
        expect(built.calls).toContainEqual(["eq", "club_id", CLUB_ID]);
      }
    }
    expect(queries.club_payment_methods[0].calls).toEqual(expect.arrayContaining([["eq", "kind", "manual"], ["eq", "enabled", true]]));
    expect(queries.signup_payment_events[0].calls).toContainEqual(["eq", "payment_id", PAYMENT_ID]);
  });

  it("answers 404 for a sign-up outside the club or a malformed id", async () => {
    tables.signup_list = { data: null, error: null };
    expect(await errorCode(await detailRoute.GET(request(`/${SIGNUP_ID}`), params()))).toEqual({ status: 404, code: "SIGNUP_NOT_FOUND" });
    expect(await errorCode(await detailRoute.GET(request("/x"), params("x")))).toEqual({ status: 404, code: "SIGNUP_NOT_FOUND" });
  });
});

describe("CSV export", () => {
  it("sends a hardened CSV with download headers", async () => {
    tables.signup_list = { data: [signupRow({ answers: { participant_name: "=1+1" } })], error: null };
    const response = await exportRoute.GET(request("?paymentStatus=unpaid&page=4"));
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/csv; charset=utf-8");
    expect(response.headers.get("content-disposition")).toMatch(/^attachment; filename="signups-\d{4}-\d{2}-\d{2}\.csv"$/);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("x-export-truncated")).toBeNull();
    const text = await response.text();
    expect(text.split("\r\n")).toHaveLength(2);
    expect(text).toContain(",'=1+1,");
    expect(text).not.toContain(PAYMENT_ID);
    expect(queries.signup_list[0].calls).toContainEqual(["eq", "payment_status", "unpaid"]);
    expect(queries.signup_list[0].calls).toContainEqual(["range", 0, 999]);
  });

  it("caps the file at 5,000 rows and says so", async () => {
    const batch = (size: number) => ({ data: Array.from({ length: size }, () => signupRow()), error: null });
    tables.signup_list = [batch(1000), batch(1000), batch(1000), batch(1000), batch(1000), batch(1)];
    const response = await exportRoute.GET(request(""));
    expect(response.headers.get("x-export-truncated")).toBe("true");
    expect((await response.text()).split("\r\n")).toHaveLength(5001);
    expect(queries.signup_list.at(-1)!.calls).toContainEqual(["range", 5000, 5000]);
  });
});

describe("payment reminders", () => {
  const CARD_METHOD_ID = "99999999-9999-4999-8999-999999999998";

  beforeEach(() => {
    tables.signup_list = { data: signupRow(), error: null };
    tables.form_payment_methods = { data: [{ method_id: METHOD_ID }], error: null };
    tables.club_payment_methods = {
      data: [
        { id: METHOD_ID, kind: "manual", label: "Zelle", instructions: "Send to pay@example.com", link_url: null },
        { id: "99999999-9999-4999-8999-999999999999", kind: "manual", label: "Cash", instructions: null, link_url: null },
        { id: CARD_METHOD_ID, kind: "provider", label: "Card", instructions: null, link_url: null },
      ],
      error: null,
    };
  });
  const remind = (body: unknown = { kind: "payment", operationId: OPERATION_ID }) =>
    remindRoute.POST(request(`/${SIGNUP_ID}/remind`, "POST", body), params());

  it("emails the form's manual ways to pay, with no status link, and revalidates", async () => {
    const response = await remind();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ kind: "payment", emailStatus: { status: "sent", messageId: "msg_1" } });
    expect(mocks.sendSignupPaymentReminderEmail).toHaveBeenCalledWith({
      signupId: SIGNUP_ID,
      reminderId: OPERATION_ID,
      recipientEmail: "parent@example.com",
      clubName: "Alpha FC",
      formTitle: "Fall registration",
      priceLabel: "Season",
      amountCents: 12500,
      methods: [{ label: "Zelle", instructions: "Send to pay@example.com", linkUrl: null }],
      paysOnline: false,
    });
    expect(JSON.stringify(mocks.sendSignupPaymentReminderEmail.mock.calls)).not.toMatch(/token|status_/i);
    expect(queries.club_payment_methods[0].calls).toEqual(expect.arrayContaining([["eq", "club_id", CLUB_ID], ["eq", "enabled", true]]));
    expect(mocks.revalidateClub).toHaveBeenCalledWith(CLUB_ID);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("names no way to pay the form does not offer", async () => {
    tables.form_payment_methods = { data: [], error: null };
    await remind();
    expect(mocks.sendSignupPaymentReminderEmail.mock.calls[0][0]).toMatchObject({ methods: [], paysOnline: false });
  });

  it("offers only online payment when that is all the form takes", async () => {
    tables.form_payment_methods = { data: [{ method_id: CARD_METHOD_ID }], error: null };
    await remind();
    expect(mocks.sendSignupPaymentReminderEmail.mock.calls[0][0]).toMatchObject({ methods: [], paysOnline: true });
  });

  it("allows one reminder per sign-up every five minutes", async () => {
    expect((await remind()).status).toBe(200);
    expect(await errorCode(await remind())).toEqual({ status: 429, code: "REMINDER_COOLDOWN_ACTIVE" });
    expect(mocks.sendSignupPaymentReminderEmail).toHaveBeenCalledTimes(1);
  });

  it("does not start the cooldown when the send fails", async () => {
    mocks.sendSignupPaymentReminderEmail.mockResolvedValueOnce({ status: "failed", error: "provider down" });
    const first = await remind();
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ kind: "payment", emailStatus: { status: "failed", error: "provider down" } });
    expect((await remind()).status).toBe(200);
    expect(mocks.sendSignupPaymentReminderEmail).toHaveBeenCalledTimes(2);
  });

  it("does not start the cooldown when the send is skipped", async () => {
    mocks.sendSignupPaymentReminderEmail.mockResolvedValueOnce({ status: "skipped", reason: "RESEND_API_KEY_MISSING" });
    expect((await remind()).status).toBe(200);
    expect((await remind()).status).toBe(200);
    expect(mocks.sendSignupPaymentReminderEmail).toHaveBeenCalledTimes(2);
  });

  it("does not start the cooldown when the payment methods read fails", async () => {
    const methods = tables.club_payment_methods;
    tables.club_payment_methods = { data: null, error: { message: "boom" } };
    expect((await remind()).status).toBe(500);
    expect(mocks.sendSignupPaymentReminderEmail).not.toHaveBeenCalled();
    tables.club_payment_methods = methods;
    expect((await remind()).status).toBe(200);
  });

  it.each([
    ["canceled", { cancelled_at: "2026-12-02T00:00:00Z" }],
    ["paid", { payment_status: "paid" }],
    ["free", { payment_status: null, amount_cents: null }],
    ["on a card hold", { has_active_hold: true }],
  ])("refuses a sign-up that is %s", async (_name, overrides) => {
    tables.signup_list = { data: signupRow(overrides), error: null };
    expect(await errorCode(await remind())).toEqual({ status: 422, code: "REMINDER_NOT_APPLICABLE" });
    expect(mocks.sendSignupPaymentReminderEmail).not.toHaveBeenCalled();
    expect(mocks.revalidateClub).not.toHaveBeenCalled();
  });

  it("answers 404 for a sign-up outside the club", async () => {
    tables.signup_list = { data: null, error: null };
    expect(await errorCode(await remind())).toEqual({ status: 404, code: "SIGNUP_NOT_FOUND" });
  });

  it("refuses a malformed body", async () => {
    expect(await errorCode(await remind({ kind: "sms" }))).toEqual({ status: 400, code: "INVALID_SIGNUP_ACTION_REQUEST" });
    expect(await errorCode(await remind({ kind: "waiver" }))).toEqual({ status: 400, code: "INVALID_SIGNUP_ACTION_REQUEST" });
  });
});

describe("waiver reminders", () => {
  const created = {
    requestId: "r1",
    waiverId: WAIVER_ID,
    signupId: SIGNUP_ID,
    recipientEmail: "parent@example.com",
    expiresAt: "2027-01-04T00:00:00Z",
    signingUrl: "https://alpha.example/waiver/raw",
    emailStatus: { status: "sent", messageId: "msg_2" },
  };
  beforeEach(() => {
    tables.signup_list = { data: signupRow(), error: null };
    tables.waiver_requests = { data: null, error: null };
    mocks.createClubWaiverRequest.mockResolvedValue(created);
  });
  const remind = (body: unknown = { kind: "waiver", waiverId: WAIVER_ID, operationId: OPERATION_ID }) =>
    remindRoute.POST(request(`/${SIGNUP_ID}/remind`, "POST", body), params());

  it("delegates to createClubWaiverRequest with the sign-up's email and a 14-day link", async () => {
    const response = await remind();
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({
      kind: "waiver",
      requestId: "r1",
      waiverId: WAIVER_ID,
      expiresAt: "2027-01-04T00:00:00Z",
      signingUrl: "https://alpha.example/waiver/raw",
      emailStatus: { status: "sent", messageId: "msg_2" },
    });
    expect(mocks.createClubWaiverRequest).toHaveBeenCalledWith(
      expect.objectContaining({ schema: mocks.schema }),
      CLUB_ID,
      WAIVER_ID,
      { recipientEmail: "parent@example.com", signupId: SIGNUP_ID, expiresInDays: 14, sendEmail: true, operationId: OPERATION_ID },
      "https://alpha.example",
      { clubName: "Alpha FC" },
    );
    expect(mocks.verifiedClubRequestOrigin).toHaveBeenCalledWith({ primaryDomain: "alpha.example", clubSlug: "alpha", requestHost: "alpha.example" });
    expect(queries.waiver_requests[0].calls).toEqual(expect.arrayContaining([
      ["select", "sent_at"],
      ["eq", "club_id", CLUB_ID],
      ["eq", "signup_id", SIGNUP_ID],
      ["eq", "waiver_id", WAIVER_ID],
      ["order", "sent_at", { ascending: false }],
      ["limit", 1],
    ]));
    expect(mocks.revalidateClub).toHaveBeenCalledWith(CLUB_ID);
  });

  it("refuses within five minutes of the last link sent", async () => {
    tables.waiver_requests = { data: { sent_at: new Date(Date.now() - 60_000).toISOString() }, error: null };
    expect(await errorCode(await remind())).toEqual({ status: 429, code: "REMINDER_COOLDOWN_ACTIVE" });
    tables.waiver_requests = { data: { sent_at: new Date(Date.now() - 6 * 60_000).toISOString() }, error: null };
    expect((await remind()).status).toBe(201);
    expect(mocks.createClubWaiverRequest).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["signed already", { waiver_statuses: [{ waiver_id: WAIVER_ID, waiver_title: "Liability", signed: true }] }],
    ["not on the form", { waiver_statuses: [] }],
    ["canceled", { cancelled_at: "2026-12-02T00:00:00Z" }],
  ])("refuses a waiver that is %s", async (_name, overrides) => {
    tables.signup_list = { data: signupRow(overrides), error: null };
    expect(await errorCode(await remind())).toEqual({ status: 422, code: "REMINDER_NOT_APPLICABLE" });
    expect(mocks.createClubWaiverRequest).not.toHaveBeenCalled();
  });

  it("needs content editing allowed (assert_signups_editor)", async () => {
    mocks.getClubContext.mockResolvedValue(club({ lifecycle: "suspended", publicAccess: "paused" }));
    expect(await errorCode(await remind())).toEqual({ status: 403, code: "CONTENT_MUTATION_FORBIDDEN" });
    expect(mocks.createClubWaiverRequest).not.toHaveBeenCalled();
  });

  it("maps waiver errors", async () => {
    mocks.createClubWaiverRequest.mockRejectedValue(new WaiverError("WAIVER_NOT_PUBLISHED"));
    expect(await errorCode(await remind())).toEqual({ status: 422, code: "WAIVER_NOT_PUBLISHED" });
    mocks.createClubWaiverRequest.mockRejectedValue(new WaiverError("WAIVER_REQUEST_REPLAYED"));
    expect(await errorCode(await remind())).toEqual({ status: 409, code: "WAIVER_REQUEST_REPLAYED" });
    mocks.createClubWaiverRequest.mockRejectedValue(new WaiverError("IDEMPOTENCY_CONFLICT"));
    expect(await errorCode(await remind())).toEqual({ status: 409, code: "IDEMPOTENCY_CONFLICT" });
    mocks.createClubWaiverRequest.mockRejectedValue(new Error("boom"));
    expect(await errorCode(await remind())).toEqual({ status: 500, code: "DATABASE_OPERATION_FAILED" });
    expect(mocks.revalidateClub).not.toHaveBeenCalled();
  });
});
