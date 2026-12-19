import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { WaiverError } from "@/lib/waiver-contracts";
import { hashWaiverContent, hashWaiverToken } from "@/lib/waiver-tokens";

type Row = Record<string, unknown>;

const db = vi.hoisted(() => ({
  tables: {} as Record<string, Row[]>,
  inserts: {} as Record<string, Row[]>,
  insertBehavior: {} as Record<string, "error" | "throw">,
  rpc: null as unknown as Mock<(...args: unknown[]) => Promise<unknown>>,
  queries: [] as string[],
}));

function fakeFrom(table: string) {
  db.queries.push(table);
  const filters: Array<(row: Row) => boolean> = [];
  let order: { key: string; ascending: boolean } | null = null;
  let limit: number | null = null;
  const run = () => {
    const matched = (db.tables[table] ?? []).filter((row) => filters.every((filter) => filter(row)));
    if (order) {
      const { key, ascending } = order;
      matched.sort((a, b) => String(a[key]).localeCompare(String(b[key])) * (ascending ? 1 : -1));
    }
    return limit === null ? matched : matched.slice(0, limit);
  };
  const builder: Record<string, unknown> = {
    select: () => builder,
    eq: (key: string, value: unknown) => {
      filters.push((row) => row[key] === value);
      return builder;
    },
    is: (key: string, value: unknown) => {
      filters.push((row) => (row[key] ?? null) === value);
      return builder;
    },
    order: (key: string, options?: { ascending?: boolean }) => {
      order = { key, ascending: options?.ascending ?? true };
      return builder;
    },
    limit: (count: number) => {
      limit = count;
      return builder;
    },
    maybeSingle: async () => ({ data: run()[0] ?? null, error: null }),
    insert: (payload: Row) => {
      (db.inserts[table] ??= []).push(payload);
      if (db.insertBehavior[table] === "throw") throw new Error("network down");
      return Promise.resolve({
        error: db.insertBehavior[table] === "error" ? { code: "23514", message: "check violation" } : null,
      });
    },
  };
  return builder;
}

const fakeClient = {
  schema: (name: string) => {
    if (name !== "onzio") throw new Error(`unexpected schema ${name}`);
    return { from: fakeFrom, rpc: (...args: unknown[]) => db.rpc(...args) };
  },
} as unknown as WaiverServiceClient;

import {
  resolveStandaloneWaiverByToken as resolveWithClient,
  submitStandaloneWaiverSignature as submitWithClient,
  type WaiverServiceClient,
} from "@/lib/waiver-service";

// Every call goes through the injected fake client; nothing touches a real database.
function resolveStandaloneWaiverByToken(input: Omit<Parameters<typeof resolveWithClient>[0], "client">) {
  return resolveWithClient({ ...input, client: fakeClient });
}

function submitStandaloneWaiverSignature(input: Omit<Parameters<typeof submitWithClient>[0], "client">) {
  return submitWithClient({ ...input, client: fakeClient });
}

const CLUB_A = "11111111-1111-4111-8111-111111111111";
const CLUB_B = "22222222-2222-4222-8222-222222222222";
const WAIVER = "33333333-3333-4333-8333-333333333333";
const VERSION = "44444444-4444-4444-8444-444444444444";
const REQUEST = "55555555-5555-4555-8555-555555555555";
const SIGNATURE = "66666666-6666-4666-8666-666666666666";
const TOKEN = "A".repeat(20) + "b_c-" + "9".repeat(19);
const BODY = "Participation carries risk.\nI agree — ✓";
const DIGEST = hashWaiverContent(BODY);
const NOW = new Date("2026-12-19T12:00:00.000Z");
const IP = "203.0.113.42";
const UA = "Mozilla/5.0 (TestDevice) WaiverTest/1.0";

function seed(overrides: { request?: Row; waiver?: Row; version?: Row; signatures?: Row[] } = {}) {
  db.tables = {
    waiver_requests: [{
      id: REQUEST,
      club_id: CLUB_A,
      waiver_id: WAIVER,
      signup_id: null,
      recipient_email: "parent@example.com",
      token_hash: hashWaiverToken(TOKEN),
      expires_at: "2027-01-02T12:00:00.000Z",
      revoked_at: null,
      ...overrides.request,
    }],
    waivers: [{
      id: WAIVER,
      club_id: CLUB_A,
      title: "Season participation waiver",
      current_version_id: VERSION,
      archived_at: null,
      ...overrides.waiver,
    }],
    waiver_versions: [{
      id: VERSION,
      club_id: CLUB_A,
      waiver_id: WAIVER,
      version_number: 2,
      body: BODY,
      content_sha256: DIGEST,
      ...overrides.version,
    }],
    waiver_signatures: overrides.signatures ?? [],
  };
}

function signInput(overrides: Record<string, unknown> = {}) {
  return {
    token: TOKEN,
    waiverId: WAIVER,
    waiverVersionId: VERSION,
    expectedContentSha256: DIGEST,
    signerEmail: "parent@example.com",
    typedName: "Pat Example",
    signedForName: "Sam Example",
    consentAccepted: true as const,
    ...overrides,
  };
}

function rpcSuccess() {
  db.rpc.mockResolvedValue({
    data: {
      signature_id: SIGNATURE,
      waiver_id: WAIVER,
      waiver_version_id: VERSION,
      content_sha256: DIGEST,
      signup_id: null,
      request_id: REQUEST,
      signed_at: "2026-12-19T12:00:01.000Z",
    },
    error: null,
  });
}

async function expectWaiverError(promise: Promise<unknown>, code: string, status: number) {
  const error = await promise.then(() => null, (caught: unknown) => caught);
  expect(error).toBeInstanceOf(WaiverError);
  expect(error).toMatchObject({ code, status });
}

beforeEach(() => {
  db.inserts = {};
  db.insertBehavior = {};
  db.queries = [];
  db.rpc = vi.fn<(...args: unknown[]) => Promise<unknown>>();
  seed();
});

describe("resolveStandaloneWaiverByToken", () => {
  it("returns not_found for a malformed token without touching the database", async () => {
    for (const rawToken of ["short", "../admin", `${TOKEN}/x`, ""]) {
      await expect(resolveStandaloneWaiverByToken({ clubId: CLUB_A, rawToken })).resolves.toEqual({ status: "not_found" });
    }
    expect(db.queries).toEqual([]);
  });

  it("returns the current immutable version for a pending link", async () => {
    const state = await resolveStandaloneWaiverByToken({ clubId: CLUB_A, rawToken: TOKEN, now: NOW });
    expect(state).toEqual({
      status: "ready",
      request: { id: REQUEST, recipientEmail: "parent@example.com", expiresAt: "2027-01-02T12:00:00.000Z" },
      waiver: { id: WAIVER, title: "Season participation waiver" },
      version: { id: VERSION, versionNumber: 2, body: BODY, contentSha256: DIGEST },
    });
  });

  it("isolates tenants: Club A's token on Club B's host is not_found", async () => {
    await expect(resolveStandaloneWaiverByToken({ clubId: CLUB_B, rawToken: TOKEN, now: NOW }))
      .resolves.toEqual({ status: "not_found" });
  });

  it("reports expired, revoked and archived links", async () => {
    seed({ request: { expires_at: NOW.toISOString() } });
    await expect(resolveStandaloneWaiverByToken({ clubId: CLUB_A, rawToken: TOKEN, now: NOW }))
      .resolves.toEqual({ status: "expired", expiresAt: NOW.toISOString() });

    seed({ request: { revoked_at: "2026-12-18T00:00:00.000Z" } });
    await expect(resolveStandaloneWaiverByToken({ clubId: CLUB_A, rawToken: TOKEN, now: NOW }))
      .resolves.toEqual({ status: "revoked" });

    seed({ waiver: { archived_at: "2026-12-18T00:00:00.000Z" } });
    await expect(resolveStandaloneWaiverByToken({ clubId: CLUB_A, rawToken: TOKEN, now: NOW }))
      .resolves.toEqual({ status: "unavailable" });

    seed({ waiver: { current_version_id: null } });
    await expect(resolveStandaloneWaiverByToken({ clubId: CLUB_A, rawToken: TOKEN, now: NOW }))
      .resolves.toEqual({ status: "unavailable" });
  });

  it("fails closed when the stored body no longer matches its digest", async () => {
    seed({ version: { body: `${BODY} (edited)` } });
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await expect(resolveStandaloneWaiverByToken({ clubId: CLUB_A, rawToken: TOKEN, now: NOW }))
      .resolves.toEqual({ status: "unavailable" });
  });

  it("shows the receipt for an already-signed link, even after it expires", async () => {
    seed({
      request: { expires_at: "2026-12-01T00:00:00.000Z" },
      signatures: [{
        id: SIGNATURE,
        club_id: CLUB_A,
        waiver_id: WAIVER,
        waiver_version_id: VERSION,
        request_id: REQUEST,
        content_sha256: DIGEST,
        signer_email: "parent@example.com",
        typed_name: "Pat Example",
        signed_for_name: "Sam Example",
        signed_at: "2026-11-30T09:00:00.000Z",
      }],
    });
    const state = await resolveStandaloneWaiverByToken({ clubId: CLUB_A, rawToken: TOKEN, now: NOW });
    expect(state).toEqual({
      status: "already_signed",
      receipt: {
        signatureId: SIGNATURE,
        waiverId: WAIVER,
        waiverTitle: "Season participation waiver",
        waiverVersionId: VERSION,
        versionNumber: 2,
        contentSha256: DIGEST,
        signerEmail: "parent@example.com",
        typedName: "Pat Example",
        signedForName: "Sam Example",
        signedAt: "2026-11-30T09:00:00.000Z",
      },
    });
  });
});

describe("submitStandaloneWaiverSignature", () => {
  it("signs with the hashed token and the request's signup, then returns a receipt", async () => {
    rpcSuccess();
    const result = await submitStandaloneWaiverSignature({ clubId: CLUB_A, input: signInput(), now: NOW });

    expect(db.rpc).toHaveBeenCalledTimes(1);
    expect(db.rpc).toHaveBeenCalledWith("sign_waiver", {
      p_club_id: CLUB_A,
      p_waiver_id: WAIVER,
      p_waiver_version_id: VERSION,
      p_signer_email: "parent@example.com",
      p_typed_name: "Pat Example",
      p_signed_for_name: "Sam Example",
      p_signup_id: null,
      p_request_token_hash: hashWaiverToken(TOKEN),
    });
    expect(JSON.stringify(db.rpc.mock.calls)).not.toContain(TOKEN);
    expect(result).toEqual({
      alreadySigned: false,
      receipt: expect.objectContaining({
        signatureId: SIGNATURE,
        versionNumber: 2,
        contentSha256: DIGEST,
        signedForName: "Sam Example",
      }),
    });
  });

  it("trims signed_for_name and normalizes blank values to null", async () => {
    rpcSuccess();
    await submitStandaloneWaiverSignature({ clubId: CLUB_A, input: signInput({ signedForName: "  Sam Example  " }), now: NOW });
    expect(db.rpc.mock.calls[0][1]).toMatchObject({ p_signed_for_name: "Sam Example" });

    for (const blank of ["   ", "", null, undefined]) {
      db.rpc.mockClear();
      await submitStandaloneWaiverSignature({ clubId: CLUB_A, input: signInput({ signedForName: blank }), now: NOW });
      expect(db.rpc.mock.calls[0][1]).toMatchObject({ p_signed_for_name: null });
    }
  });

  it("rejects a digest the signer did not see, or a stored body that disagrees with its digest", async () => {
    await expectWaiverError(
      submitStandaloneWaiverSignature({ clubId: CLUB_A, input: signInput({ expectedContentSha256: "0".repeat(64) }), now: NOW }),
      "WAIVER_CONTENT_HASH_MISMATCH",
      409,
    );
    seed({ version: { body: `${BODY} tampered` } });
    await expectWaiverError(
      submitStandaloneWaiverSignature({ clubId: CLUB_A, input: signInput(), now: NOW }),
      "WAIVER_CONTENT_HASH_MISMATCH",
      409,
    );
    expect(db.rpc).not.toHaveBeenCalled();
  });

  it.each([
    ["expired", { request: { expires_at: NOW.toISOString() } }, "WAIVER_REQUEST_EXPIRED", 410],
    ["revoked", { request: { revoked_at: "2026-12-18T00:00:00.000Z" } }, "WAIVER_REQUEST_REVOKED", 410],
    ["archived", { waiver: { archived_at: "2026-12-18T00:00:00.000Z" } }, "WAIVER_NOT_PUBLISHED", 409],
    ["missing version", { version: { id: "77777777-7777-4777-8777-777777777777" } }, "WAIVER_VERSION_NOT_FOUND", 404],
  ] as const)("rejects a %s link before calling sign_waiver", async (_label, overrides, code, status) => {
    seed(overrides);
    await expectWaiverError(submitStandaloneWaiverSignature({ clubId: CLUB_A, input: signInput(), now: NOW }), code, status);
    expect(db.rpc).not.toHaveBeenCalled();
  });

  it("fails closed across tenants and for a waiver the link was not issued for", async () => {
    await expectWaiverError(
      submitStandaloneWaiverSignature({ clubId: CLUB_B, input: signInput(), now: NOW }),
      "WAIVER_REQUEST_NOT_FOUND",
      404,
    );
    await expectWaiverError(
      submitStandaloneWaiverSignature({
        clubId: CLUB_A,
        input: signInput({ waiverId: "88888888-8888-4888-8888-888888888888" }),
        now: NOW,
      }),
      "WAIVER_REQUEST_NOT_FOUND",
      404,
    );
    expect(db.rpc).not.toHaveBeenCalled();
  });

  it("returns the existing receipt for a repeat submission without signing twice", async () => {
    seed({
      signatures: [{
        id: SIGNATURE,
        club_id: CLUB_A,
        waiver_id: WAIVER,
        waiver_version_id: VERSION,
        request_id: REQUEST,
        content_sha256: DIGEST,
        signer_email: "parent@example.com",
        typed_name: "Pat Example",
        signed_for_name: null,
        signed_at: "2026-12-19T11:00:00.000Z",
      }],
    });
    const result = await submitStandaloneWaiverSignature({ clubId: CLUB_A, input: signInput(), now: NOW });
    expect(result.alreadySigned).toBe(true);
    expect(result.receipt).toMatchObject({ signatureId: SIGNATURE, versionNumber: 2, signedForName: null });
    expect(db.rpc).not.toHaveBeenCalled();
    expect(db.inserts.audit_events).toBeUndefined();
  });

  it("maps sign_waiver RPC errors to deterministic statuses", async () => {
    db.rpc.mockResolvedValue({ data: null, error: { code: "55000", message: "WAIVER_REQUEST_EXPIRED" } });
    await expectWaiverError(submitStandaloneWaiverSignature({ clubId: CLUB_A, input: signInput(), now: NOW }), "WAIVER_REQUEST_EXPIRED", 410);
    db.rpc.mockResolvedValue({ data: null, error: { code: "22023", message: "WAIVER_REQUEST_MISMATCH" } });
    await expectWaiverError(submitStandaloneWaiverSignature({ clubId: CLUB_A, input: signInput(), now: NOW }), "WAIVER_REQUEST_MISMATCH", 409);
  });

  it("records hashed audit metadata and never the raw IP or user agent", async () => {
    rpcSuccess();
    await submitStandaloneWaiverSignature({
      clubId: CLUB_A,
      input: signInput(),
      auditContext: { ipAddress: IP, userAgent: UA },
      now: NOW,
    });
    const [audit] = db.inserts.audit_events;
    expect(audit).toMatchObject({
      club_id: CLUB_A,
      actor_user_id: null,
      operation: "waiver_signed",
      resource_type: "waiver_signature",
      resource_id: SIGNATURE,
      payload: {
        actor: "public_signer",
        waiver_id: WAIVER,
        waiver_version_id: VERSION,
        request_id: REQUEST,
        content_sha256: DIGEST,
        ip_hash: expect.stringMatching(/^[0-9a-f]{64}$/),
        user_agent_hash: expect.stringMatching(/^[0-9a-f]{64}$/),
      },
    });
    const serialized = JSON.stringify(audit);
    expect(serialized).not.toContain(IP);
    expect(serialized).not.toContain(UA);
    expect(serialized).not.toContain(TOKEN);
  });

  it("returns the stored receipt without auditing when the RPC reports an already-signed request (race loser)", async () => {
    seed({
      signatures: [{
        id: SIGNATURE,
        club_id: CLUB_A,
        waiver_id: WAIVER,
        waiver_version_id: VERSION,
        // Not the request id, so the read-only pre-check sees nothing; only the id lookup finds it.
        request_id: "99999999-9999-4999-8999-999999999999",
        content_sha256: DIGEST,
        signer_email: "first.signer@example.com",
        typed_name: "First Signer",
        signed_for_name: null,
        signed_at: "2026-12-19T12:00:00.500Z",
      }],
    });
    db.rpc.mockResolvedValue({
      data: {
        signature_id: SIGNATURE,
        waiver_id: WAIVER,
        waiver_version_id: VERSION,
        content_sha256: DIGEST,
        signup_id: null,
        request_id: REQUEST,
        signed_at: "2026-12-19T12:00:00.500Z",
        already_signed: true,
      },
      error: null,
    });
    const result = await submitStandaloneWaiverSignature({ clubId: CLUB_A, input: signInput(), now: NOW });
    expect(db.rpc).toHaveBeenCalledTimes(1);
    expect(result).toEqual({
      alreadySigned: true,
      receipt: expect.objectContaining({
        signatureId: SIGNATURE,
        typedName: "First Signer",
        signerEmail: "first.signer@example.com",
        signedForName: null,
      }),
    });
    expect(db.inserts.audit_events ?? []).toHaveLength(0);
  });

  it.each(["error", "throw"] as const)("keeps a committed signature when the audit insert %ss", async (behavior) => {
    rpcSuccess();
    db.insertBehavior.audit_events = behavior;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const result = await submitStandaloneWaiverSignature({
      clubId: CLUB_A,
      input: signInput(),
      auditContext: { ipAddress: IP, userAgent: UA },
      now: NOW,
    });
    expect(result).toMatchObject({ alreadySigned: false, receipt: { signatureId: SIGNATURE } });
    expect(warn).toHaveBeenCalled();
    expect(JSON.stringify(warn.mock.calls)).not.toContain(IP);
  });
});
