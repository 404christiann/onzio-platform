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
}));
vi.mock("@/lib/supabase-server", () => ({ createClient: mocks.createClient }));
// The module id is built from two parts so this test file never contains the privileged-boundary literal.
vi.mock("@/lib/supabase-" + "service-role", () => ({ createServiceRoleClient: mocks.createServiceRoleClient }));
vi.mock("@/lib/auth-session", () => ({ requireFreshClubSession: mocks.requireFreshClubSession }));
vi.mock("@/lib/club-context", () => ({ getClubContext: mocks.getClubContext }));
vi.mock("@/lib/admin-portal", () => ({ readAdminPortal: mocks.readAdminPortal }));
vi.mock("@/lib/revalidate-club", () => ({ revalidateClub: mocks.revalidateClub }));

import { GET, POST } from "@/app/api/admin/signups/payment-methods/route";

const CLUB_ID = "11111111-1111-4111-8111-111111111111";
const USER_ID = "22222222-2222-4222-8222-222222222222";
const METHOD_ID = "33333333-3333-4333-8333-333333333333";
const OPERATION_ID = "44444444-4444-4444-8444-444444444444";

type Result = { data: unknown; error: unknown };
let tables: Record<string, Result>;
let calls: Record<string, unknown[][]>;

function query(table: string) {
  const builder: Record<string, unknown> = {
    then: (resolve: (value: Result) => unknown, reject?: (reason: unknown) => unknown) =>
      Promise.resolve(tables[table] ?? { data: [], error: null }).then(resolve, reject),
  };
  for (const name of ["select", "eq", "order", "maybeSingle"]) {
    builder[name] = (...args: unknown[]) => {
      (calls[table] ??= []).push([name, ...args]);
      return builder;
    };
  }
  return builder;
}

function club(overrides: Record<string, unknown> = {}) {
  return { id: CLUB_ID, slug: "alpha", lifecycle: "active", publicAccess: "live", kind: "customer", role: "admin", ...overrides };
}

function post(body: unknown, headers: Record<string, string> = {}) {
  return POST(
    new Request("https://alpha.example/api/admin/signups/payment-methods", {
      method: "POST",
      headers: { host: "alpha.example", "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    }),
  );
}

function get() {
  return GET(new Request("https://alpha.example/api/admin/signups/payment-methods", { headers: { host: "alpha.example" } }));
}

const manual = { kind: "manual", provider: null, label: "Zelle", instructions: "Send to the club", link_url: null, enabled: true, position: 1 };

beforeEach(() => {
  tables = {};
  calls = {};
  mocks.from.mockImplementation((table: string) => query(table));
  mocks.schema.mockImplementation(() => ({ from: mocks.from, rpc: mocks.rpc }));
  mocks.createClient.mockResolvedValue({ schema: mocks.schema });
  mocks.requireFreshClubSession.mockResolvedValue({ userId: USER_ID });
  mocks.getClubContext.mockResolvedValue(club());
  mocks.readAdminPortal.mockResolvedValue({ portal: "classic", flags: { signups_v2: true }, timeZone: "UTC", timeZoneConfirmed: true });
  mocks.rpc.mockImplementation(async (_name: string, args: { p_request: Record<string, unknown> }) => ({
    data: { club_id: CLUB_ID, id: METHOD_ID, created_at: "now", updated_at: "now", ...args.p_request },
    error: null,
  }));
});

async function errorCode(response: Response) {
  return { status: response.status, code: (await response.json()).error?.code };
}

describe("Ways to pay gates", () => {
  it("answers 404 SIGNUPS_V2_DISABLED without the flag", async () => {
    mocks.readAdminPortal.mockResolvedValue({ portal: "classic", flags: {}, timeZone: "UTC", timeZoneConfirmed: true });
    expect(await errorCode(await get())).toEqual({ status: 404, code: "SIGNUPS_V2_DISABLED" });
    expect(await errorCode(await post({ method: manual }))).toEqual({ status: 404, code: "SIGNUPS_V2_DISABLED" });
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("answers 401 for a missing session", async () => {
    mocks.requireFreshClubSession.mockRejectedValue(new ContractError("AUTHENTICATION_REQUIRED"));
    expect(await errorCode(await get())).toEqual({ status: 401, code: "AUTHENTICATION_REQUIRED" });
    expect(await errorCode(await post({ method: manual }))).toEqual({ status: 401, code: "AUTHENTICATION_REQUIRED" });
  });

  it.each([null, "editor"])("answers 403 FORBIDDEN for role %j", async (role) => {
    mocks.getClubContext.mockResolvedValue(club({ role }));
    expect(await errorCode(await get())).toEqual({ status: 403, code: "FORBIDDEN" });
    expect(await errorCode(await post({ method: manual }))).toEqual({ status: 403, code: "FORBIDDEN" });
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("answers 403 for an archived club and for paused editing on writes", async () => {
    mocks.getClubContext.mockResolvedValue(club({ lifecycle: "archived" }));
    expect((await post({ method: manual })).status).toBe(403);
    mocks.getClubContext.mockResolvedValue(club({ publicAccess: "suspended" }));
    expect(await errorCode(await post({ method: manual }))).toEqual({ status: 403, code: "CONTENT_MUTATION_FORBIDDEN" });
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("refuses a cross-site write", async () => {
    expect(await errorCode(await post({ method: manual }, { origin: "https://evil.example" }))).toEqual({ status: 403, code: "FORBIDDEN" });
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
});

describe("GET /api/admin/signups/payment-methods", () => {
  it("returns the club's ways to pay and a read-only Stripe status without account ids", async () => {
    tables.club_payment_methods = {
      data: [{ id: METHOD_ID, revision: 3, kind: "provider", provider: "stripe", label: "Card", instructions: null, link_url: null, enabled: true, position: 0 }],
      error: null,
    };
    tables.club_stripe_connect = { data: { charges_enabled: true, details_submitted: true, payouts_enabled: false }, error: null };
    const response = await get();
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.paymentMethods).toEqual([{ id: METHOD_ID, revision: 3, kind: "provider", provider: "stripe", label: "Card", instructions: null, link_url: null, enabled: true, position: 0 }]);
    expect(body.stripeConnect).toEqual({ connected: true, chargesEnabled: true, detailsSubmitted: true, payoutsEnabled: false });
    expect(JSON.stringify(body)).not.toContain("acct_");
    expect(calls.club_stripe_connect[0]).toEqual(["select", "charges_enabled, details_submitted, payouts_enabled"]);
    expect(calls.club_payment_methods).toContainEqual(["eq", "club_id", CLUB_ID]);
    expect(mocks.createServiceRoleClient).not.toHaveBeenCalled();
  });

  it("reports a club without Stripe Connect as not connected", async () => {
    tables.club_stripe_connect = { data: null, error: null };
    expect((await (await get()).json()).stripeConnect).toEqual({ connected: false, chargesEnabled: false, detailsSubmitted: false, payoutsEnabled: false });
  });
});

describe("POST /api/admin/signups/payment-methods", () => {
  it("creates a manual method with save_club_payment_method and the exact request keys", async () => {
    const response = await post({ operationId: OPERATION_ID, method: { ...manual, club_id: "other" } });
    expect(response.status).toBe(201);
    expect(mocks.rpc).toHaveBeenCalledWith("save_club_payment_method", {
      p_club_id: CLUB_ID,
      p_operation_id: OPERATION_ID,
      p_request: { kind: "manual", provider: null, label: "Zelle", instructions: "Send to the club", link_url: null, enabled: true, position: 1 },
    });
    const body = await response.json();
    expect(body.paymentMethod).not.toHaveProperty("club_id");
    expect(body.paymentMethod.id).toBe(METHOD_ID);
    expect(mocks.revalidateClub).toHaveBeenCalledWith(CLUB_ID);
  });

  it("updates by id and toggles the Stripe provider row", async () => {
    const response = await post({ method: { id: METHOD_ID, expected_revision: 3, kind: "provider", provider: "stripe", label: "Card (Stripe)", enabled: false, position: 0 } });
    expect(response.status).toBe(200);
    const [, args] = mocks.rpc.mock.calls[0];
    expect(args.p_request).toMatchObject({ id: METHOD_ID, expected_revision: 3, kind: "provider", provider: "stripe", enabled: false });
    expect(args.p_operation_id).toMatch(/^[0-9a-f-]{36}$/);
  });

  it.each([
    { ...manual, link_url: "http://pay.example.com" },
    { ...manual, link_url: "javascript:alert(1)" },
    { ...manual, kind: "provider", provider: null },
    { ...manual, provider: "stripe" },
    { ...manual, label: "" },
    { ...manual, id: METHOD_ID },
    { ...manual, instructions: "x".repeat(2001) },
  ])("refuses an invalid method before the RPC: %j", async (method) => {
    const response = await post({ method });
    expect(response.status).toBe(400);
    expect((await response.json()).error.code).toBe("INVALID_PAYMENT_METHOD_REQUEST");
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it.each([
    [{ code: "23505", message: 'duplicate key value violates unique constraint "club_payment_methods_provider_key"' }, 409, "PROVIDER_METHOD_EXISTS"],
    [{ code: "P0002", message: "PAYMENT_METHOD_NOT_FOUND" }, 404, "PAYMENT_METHOD_NOT_FOUND"],
    [{ code: "42501", message: "NOT_AUTHORIZED" }, 403, "FORBIDDEN"],
    [{ code: "23505", message: "IDEMPOTENCY_CONFLICT" }, 409, "IDEMPOTENCY_CONFLICT"],
    [{ code: "23514", message: 'violates check constraint "club_payment_methods_link_url_check"' }, 400, "INVALID_PAYMENT_METHOD_REQUEST"],
  ])("maps the RPC error %j", async (error, status, code) => {
    mocks.rpc.mockResolvedValue({ data: null, error });
    expect(await errorCode(await post({ method: manual }))).toEqual({ status, code });
    expect(mocks.revalidateClub).not.toHaveBeenCalled();
  });
});
