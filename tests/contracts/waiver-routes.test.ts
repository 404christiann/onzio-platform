import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ContractError } from "@/lib/contract-error";
import { WaiverError } from "@/lib/waiver-contracts";
import { hashWaiverContent, hashWaiverToken } from "@/lib/waiver-tokens";

type Row = Record<string, unknown>;

const mocks = vi.hoisted(() => ({
  requireAuth: vi.fn(),
  emailConfig: vi.fn(),
  emailSend: vi.fn(),
  submitSignature: vi.fn(),
  revalidateClub: vi.fn(),
  rpc: vi.fn(),
  tables: {} as Record<string, Row[]>,
  updates: [] as Array<{ table: string; values: Row; filters: Array<[string, unknown]> }>,
}));

vi.mock("@/lib/club-admin-route-auth", () => ({
  requireClubAdminRouteAuthorization: mocks.requireAuth,
}));

vi.mock("@/lib/revalidate-club", () => ({ revalidateClub: mocks.revalidateClub }));

vi.mock("@/lib/email/resend-client", () => ({
  getRegistrationEmailConfig: mocks.emailConfig,
  getRegistrationEmailClient: () => ({ emails: { send: mocks.emailSend } }),
}));

vi.mock("@/lib/waiver-service", () => ({
  submitStandaloneWaiverSignature: mocks.submitSignature,
}));

import { GET as listWaivers, POST as mutateWaivers } from "@/app/api/admin/waivers/route";
import { GET as listRequests, POST as createRequest } from "@/app/api/admin/waivers/[waiverId]/requests/route";
import { GET as listSignatures } from "@/app/api/admin/waivers/[waiverId]/signatures/route";
import { GET as listVersions } from "@/app/api/admin/waivers/[waiverId]/versions/route";
import { POST as signWaiver } from "@/app/api/waivers/sign/route";
import { isPublicTenantPath } from "@/lib/public-tenant-paths";
import { requiresTenantFallback } from "@/middleware";

const CLUB = "11111111-1111-4111-8111-111111111111";
const OTHER_CLUB = "22222222-2222-4222-8222-222222222222";
const WAIVER = "33333333-3333-4333-8333-333333333333";
const VERSION = "44444444-4444-4444-8444-444444444444";
const OPERATION = "99999999-9999-4999-8999-999999999999";
const TOKEN = "Z".repeat(43);
const BODY = "I understand the risks of participation.";

function fakeFrom(table: string) {
  const filters: Array<[string, unknown]> = [];
  let update: Row | null = null;
  const run = () => {
    const matched = (mocks.tables[table] ?? []).filter((row) =>
      filters.every(([key, value]) => (value === null ? (row[key] ?? null) === null : row[key] === value)),
    );
    if (update) {
      mocks.updates.push({ table, values: update, filters: [...filters] });
      for (const row of matched) Object.assign(row, update);
    }
    return matched;
  };
  const builder: Record<string, unknown> = {
    select: () => builder,
    eq: (key: string, value: unknown) => {
      filters.push([key, value]);
      return builder;
    },
    is: (key: string, value: unknown) => {
      filters.push([key, value]);
      return builder;
    },
    not: () => builder,
    order: () => builder,
    limit: () => builder,
    update: (values: Row) => {
      update = values;
      return builder;
    },
    maybeSingle: async () => ({ data: run()[0] ?? null, error: null }),
    then: (onFulfilled: (value: unknown) => unknown, onRejected?: (reason: unknown) => unknown) =>
      Promise.resolve({ data: run(), error: null }).then(onFulfilled, onRejected),
  };
  return builder;
}

const supabase = { schema: () => ({ from: fakeFrom, rpc: mocks.rpc }) };

function seed() {
  mocks.tables = {
    waivers: [
      {
        id: WAIVER,
        club_id: CLUB,
        title: "Season waiver",
        revision: 1,
        current_version_id: VERSION,
        archived_at: null,
        created_at: "2026-12-01T00:00:00.000Z",
        updated_at: "2026-12-01T00:00:00.000Z",
      },
    ],
    waiver_versions: [
      {
        id: VERSION,
        club_id: CLUB,
        waiver_id: WAIVER,
        version_number: 1,
        body: BODY,
        content_sha256: hashWaiverContent(BODY),
        published_at: "2026-12-01T00:00:00.000Z",
      },
    ],
    waiver_requests: [],
    waiver_signatures: [],
  };
  mocks.updates = [];
}

function adminRequest(path: string, init: { method?: string; body?: unknown } = {}) {
  return new Request(`https://alpha.example${path}`, {
    method: init.method ?? "GET",
    headers: { host: "alpha.example", "content-type": "application/json" },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
}

const params = (waiverId = WAIVER) => ({ params: Promise.resolve({ waiverId }) });

beforeEach(() => {
  seed();
  mocks.requireAuth.mockResolvedValue({
    supabase,
    user: { id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1" },
    club: { id: CLUB, name: "Alpha FC", slug: "alpha", primaryDomain: "alpha.example" },
  });
  mocks.emailConfig.mockReturnValue(null);
});

describe("admin waiver routes: RBAC", () => {
  const endpoints = [
    ["GET /api/admin/waivers", () => listWaivers(adminRequest("/api/admin/waivers"))],
    ["POST /api/admin/waivers", () => mutateWaivers(adminRequest("/api/admin/waivers", { method: "POST", body: { action: "archive", waiverId: WAIVER, expectedRevision: 1, operationId: OPERATION } }))],
    ["GET versions", () => listVersions(adminRequest(`/api/admin/waivers/${WAIVER}/versions`), params())],
    ["GET requests", () => listRequests(adminRequest(`/api/admin/waivers/${WAIVER}/requests`), params())],
    ["POST requests", () => createRequest(adminRequest(`/api/admin/waivers/${WAIVER}/requests`, { method: "POST", body: { recipientEmail: "parent@example.com", operationId: OPERATION } }), params())],
    ["GET signatures", () => listSignatures(adminRequest(`/api/admin/waivers/${WAIVER}/signatures`), params())],
  ] as const;

  it.each(endpoints.flatMap(([name, call]) => [
    [name, "AUTHENTICATION_REQUIRED", 401, call],
    [name, "SESSION_EXPIRED", 401, call],
    [name, "MEMBERSHIP_REQUIRED", 403, call],
    [name, "OWNER_REQUIRED", 403, call],
  ] as const))("%s rejects %s with %i", async (_name, code, status, call) => {
    mocks.requireAuth.mockRejectedValue(new ContractError(code));
    const response = await call();
    expect(response.status).toBe(status);
    expect(await response.json()).toMatchObject({ error: { code } });
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(mocks.updates).toEqual([]);
  });

  it.each([
    ["publish with club_id", { action: "publish", title: "T", body: "B", operationId: OPERATION, club_id: OTHER_CLUB }],
    ["archive with clubId", { action: "archive", waiverId: WAIVER, expectedRevision: 1, operationId: OPERATION, clubId: OTHER_CLUB }],
    ["unknown action", { action: "delete", waiverId: WAIVER }],
    ["publish without operationId", { action: "publish", title: "T", body: "B" }],
    ["publish of a new version without expectedRevision", { action: "publish", waiverId: WAIVER, title: "T", body: "B", operationId: OPERATION }],
    ["publish of a new waiver with expectedRevision", { action: "publish", title: "T", body: "B", expectedRevision: 1, operationId: OPERATION }],
    ["archive without expectedRevision", { action: "archive", waiverId: WAIVER, operationId: OPERATION }],
    ["archive without operationId", { action: "archive", waiverId: WAIVER, expectedRevision: 1 }],
    ["blank body", { action: "publish", title: "T", body: "   ", operationId: OPERATION }],
  ])("POST /api/admin/waivers rejects %s", async (_label, body) => {
    const response = await mutateWaivers(adminRequest("/api/admin/waivers", { method: "POST", body }));
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: { code: "INVALID_WAIVER_REQUEST", message: expect.any(String) } });
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("POST requests rejects a client-supplied club_id and unknown fields", async () => {
    for (const extra of [{ club_id: OTHER_CLUB }, { p_club_id: OTHER_CLUB }, { tokenHash: "0".repeat(64) }]) {
      const response = await createRequest(
        adminRequest(`/api/admin/waivers/${WAIVER}/requests`, {
          method: "POST",
          body: { recipientEmail: "parent@example.com", operationId: OPERATION, ...extra },
        }),
        params(),
      );
      expect(response.status).toBe(400);
    }
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("rejects a non-UUID waiver id and a waiver from another club", async () => {
    expect((await listVersions(adminRequest("/api/admin/waivers/nope/versions"), params("nope"))).status).toBe(400);
    mocks.tables.waivers[0].club_id = OTHER_CLUB;
    const response = await listVersions(adminRequest(`/api/admin/waivers/${WAIVER}/versions`), params());
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ error: { code: "WAIVER_NOT_FOUND" } });
  });
});

describe("POST /api/admin/waivers", () => {
  it("creates a waiver at v1 and then publishes v2 with an operation id", async () => {
    mocks.rpc.mockImplementation(async (_fn: string, args: Row) => ({
      data: {
        waiver_id: args.p_waiver_id ?? WAIVER,
        version_id: VERSION,
        version_number: args.p_waiver_id ? 2 : 1,
        content_sha256: hashWaiverContent(String(args.p_body)),
      },
      error: null,
    }));

    const created = await mutateWaivers(adminRequest("/api/admin/waivers", {
      method: "POST",
      body: { action: "publish", title: "Season waiver", body: BODY, operationId: OPERATION },
    }));
    expect(created.status).toBe(201);
    expect((await created.json()).version).toEqual({
      waiverId: WAIVER,
      versionId: VERSION,
      versionNumber: 1,
      contentSha256: hashWaiverContent(BODY),
    });
    expect(mocks.rpc).toHaveBeenLastCalledWith("publish_waiver_version", {
      p_club_id: CLUB,
      p_waiver_id: null,
      p_title: "Season waiver",
      p_body: BODY,
      p_operation_id: OPERATION,
      p_expected_revision: null,
    });

    const next = await mutateWaivers(adminRequest("/api/admin/waivers", {
      method: "POST",
      body: { action: "publish", waiverId: WAIVER, expectedRevision: 1, title: "Season waiver", body: `${BODY} v2`, operationId: OPERATION },
    }));
    expect(next.status).toBe(201);
    const payload = await next.json();
    expect(payload.version.versionNumber).toBe(2);
    expect(payload.waivers[0]).toMatchObject({ id: WAIVER, revision: 1, versionCount: 1, currentVersion: { versionNumber: 1 } });
    expect(mocks.rpc).toHaveBeenLastCalledWith("publish_waiver_version", expect.objectContaining({ p_waiver_id: WAIVER, p_club_id: CLUB, p_expected_revision: 1 }));
    expect(mocks.revalidateClub).toHaveBeenCalledWith(CLUB);
  });

  it("refuses a publish whose Postgres digest disagrees with the submitted body", async () => {
    mocks.rpc.mockResolvedValue({
      data: { waiver_id: WAIVER, version_id: VERSION, version_number: 2, content_sha256: "0".repeat(64) },
      error: null,
    });
    const response = await mutateWaivers(adminRequest("/api/admin/waivers", {
      method: "POST",
      body: { action: "publish", waiverId: WAIVER, expectedRevision: 1, title: "Season waiver", body: BODY, operationId: OPERATION },
    }));
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: { code: "WAIVER_CONTENT_HASH_MISMATCH" } });
  });

  it.each([
    ["WAIVER_ARCHIVED", 409],
    ["REVISION_CONFLICT", 409],
    ["IDEMPOTENCY_CONFLICT", 409],
    ["WAIVER_NOT_FOUND", 404],
  ] as const)("maps publish RPC error %s to %i", async (code, status) => {
    mocks.rpc.mockResolvedValue({ data: null, error: { code: "P0002", message: code } });
    const response = await mutateWaivers(adminRequest("/api/admin/waivers", {
      method: "POST",
      body: { action: "publish", waiverId: WAIVER, expectedRevision: 1, title: "Season waiver", body: BODY, operationId: OPERATION },
    }));
    expect(response.status).toBe(status);
    expect(await response.json()).toMatchObject({ error: { code } });
  });

  it("maps a NOT_AUTHORIZED (42501) editor rejection to 403", async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { code: "42501", message: "NOT_AUTHORIZED" } });
    const response = await mutateWaivers(adminRequest("/api/admin/waivers", {
      method: "POST",
      body: { action: "publish", title: "Season waiver", body: BODY, operationId: OPERATION },
    }));
    expect(response.status).toBe(403);
  });

  it("archives through archive_waiver with the revision the staff member saw, never a table write", async () => {
    const body = { action: "archive", waiverId: WAIVER, expectedRevision: 1, operationId: OPERATION };
    mocks.rpc.mockResolvedValue({ data: { waiver_id: WAIVER, revision: 2 }, error: null });
    const response = await mutateWaivers(adminRequest("/api/admin/waivers", { method: "POST", body }));
    expect(response.status).toBe(200);
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith("archive_waiver", {
      p_club_id: CLUB,
      p_waiver_id: WAIVER,
      p_expected_revision: 1,
      p_operation_id: OPERATION,
    });
    expect(mocks.updates).toEqual([]);

    mocks.rpc.mockResolvedValue({ data: null, error: { code: "55000", message: "WAIVER_ARCHIVED" } });
    const again = await mutateWaivers(adminRequest("/api/admin/waivers", { method: "POST", body }));
    expect(again.status).toBe(409);
    expect(await again.json()).toMatchObject({ error: { code: "WAIVER_ARCHIVED" } });
  });
});

describe("POST /api/admin/waivers/[waiverId]/requests", () => {
  function issueRpc() {
    mocks.rpc.mockImplementation(async (_fn: string, args: Row) => {
      mocks.tables.waiver_requests.push({
        id: "55555555-5555-4555-8555-555555555555",
        club_id: args.p_club_id,
        waiver_id: args.p_waiver_id,
        token_hash: args.p_token_hash,
        recipient_email: args.p_recipient_email,
      });
      return {
        data: {
          request_id: "55555555-5555-4555-8555-555555555555",
          waiver_id: args.p_waiver_id,
          signup_id: args.p_signup_id,
          expires_at: args.p_expires_at,
        },
        error: null,
      };
    });
  }

  function post(body: Row = {}) {
    return createRequest(
      adminRequest(`/api/admin/waivers/${WAIVER}/requests`, {
        method: "POST",
        body: { recipientEmail: "parent@example.com", operationId: OPERATION, ...body },
      }),
      params(),
    );
  }

  it("issues a standalone link (signup_id null) and sends only the token hash to the database", async () => {
    issueRpc();
    const response = await post();
    expect(response.status).toBe(201);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const { request } = await response.json();

    const match = /^https:\/\/alpha\.example\/waiver\/([A-Za-z0-9_-]{43})$/.exec(request.signingUrl);
    expect(match).not.toBeNull();
    const rawToken = match![1];
    const [fn, args] = mocks.rpc.mock.calls[0];
    expect(fn).toBe("create_waiver_request");
    expect(args).toMatchObject({
      p_club_id: CLUB,
      p_waiver_id: WAIVER,
      p_recipient_email: "parent@example.com",
      p_token_hash: hashWaiverToken(rawToken),
      p_signup_id: null,
      p_operation_id: OPERATION,
    });
    expect(JSON.stringify(mocks.rpc.mock.calls)).not.toContain(rawToken);
    const days = (Date.parse(String(args.p_expires_at)) - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(13.9);
    expect(days).toBeLessThanOrEqual(14);
    expect(request).toMatchObject({ signupId: null, recipientEmail: "parent@example.com", emailStatus: { status: "skipped" } });
  });

  it("sends through Resend with a per-request idempotency key when configured", async () => {
    issueRpc();
    mocks.emailConfig.mockReturnValue({ apiKey: "test-key", from: "Club <club@example.com>" });
    mocks.emailSend.mockResolvedValue({ data: { id: "msg_1" }, error: null });
    const response = await post({ expiresInDays: 7 });
    const { request } = await response.json();
    expect(response.status).toBe(201);
    expect(request.emailStatus).toEqual({ status: "sent", messageId: "msg_1" });
    const [message, options] = mocks.emailSend.mock.calls[0];
    expect(message).toMatchObject({ to: "parent@example.com", from: "Club <club@example.com>" });
    expect(message.html).toContain(request.signingUrl);
    expect(message.text).toContain("Season waiver");
    expect(options).toEqual({ idempotencyKey: "waiver-request:55555555-5555-4555-8555-555555555555" });
  });

  it("still returns the link when Resend fails or throws", async () => {
    mocks.emailConfig.mockReturnValue({ apiKey: "test-key", from: "Club <club@example.com>" });
    for (const failure of [
      () => mocks.emailSend.mockResolvedValue({ data: null, error: { message: "rate limited" } }),
      () => mocks.emailSend.mockRejectedValue(new Error("socket hang up")),
    ]) {
      seed();
      issueRpc();
      failure();
      const response = await post();
      expect(response.status).toBe(201);
      const { request } = await response.json();
      expect(request.signingUrl).toMatch(/\/waiver\//);
      expect(request.emailStatus.status).toBe("failed");
    }
  });

  it("skips email when the admin turns it off", async () => {
    issueRpc();
    mocks.emailConfig.mockReturnValue({ apiKey: "test-key", from: "Club <club@example.com>" });
    const response = await post({ sendEmail: false });
    expect((await response.json()).request.emailStatus.status).toBe("skipped");
    expect(mocks.emailSend).not.toHaveBeenCalled();
  });

  it("refuses an archived or unpublished waiver before issuing a token", async () => {
    mocks.tables.waivers[0].archived_at = "2026-12-10T00:00:00.000Z";
    const response = await post();
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: { code: "WAIVER_NOT_PUBLISHED" } });
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("refuses to show a link for a replayed operation whose token it never generated", async () => {
    mocks.rpc.mockImplementation(async () => {
      mocks.tables.waiver_requests.push({
        id: "55555555-5555-4555-8555-555555555555",
        club_id: CLUB,
        waiver_id: WAIVER,
        token_hash: "f".repeat(64),
        recipient_email: "parent@example.com",
      });
      return {
        data: { request_id: "55555555-5555-4555-8555-555555555555", waiver_id: WAIVER, signup_id: null, expires_at: "2027-01-01T00:00:00.000Z" },
        error: null,
      };
    });
    const response = await post();
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: { code: "WAIVER_REQUEST_REPLAYED" } });
  });

  it("validates expiry bounds", async () => {
    for (const expiresInDays of [0, 91, 1.5]) {
      expect((await post({ expiresInDays })).status).toBe(400);
    }
  });
});

describe("GET request and signature lists", () => {
  it("derives pending, signed, expired and revoked request status", async () => {
    const base = { club_id: CLUB, waiver_id: WAIVER, signup_id: null, recipient_email: "parent@example.com", sent_at: "2026-12-01T00:00:00.000Z", last_reminded_at: null, reminder_count: 0 };
    mocks.tables.waiver_requests = [
      { ...base, id: "r-pending", expires_at: "2999-01-01T00:00:00.000Z", revoked_at: null },
      { ...base, id: "r-signed", expires_at: "2000-01-01T00:00:00.000Z", revoked_at: null },
      { ...base, id: "r-expired", expires_at: "2000-01-01T00:00:00.000Z", revoked_at: null },
      { ...base, id: "r-revoked", expires_at: "2999-01-01T00:00:00.000Z", revoked_at: "2026-12-02T00:00:00.000Z" },
    ];
    mocks.tables.waiver_signatures = [{
      id: "s-1",
      club_id: CLUB,
      waiver_id: WAIVER,
      waiver_version_id: VERSION,
      request_id: "r-signed",
      typed_name: "Pat Example",
      signed_for_name: "Sam Example",
      signed_at: "2026-12-03T00:00:00.000Z",
    }];
    const response = await listRequests(adminRequest(`/api/admin/waivers/${WAIVER}/requests`), params());
    const { requests } = await response.json();
    expect(requests.map((request: { id: string; status: string }) => [request.id, request.status])).toEqual([
      ["r-pending", "pending"],
      ["r-signed", "signed"],
      ["r-expired", "expired"],
      ["r-revoked", "revoked"],
    ]);
    expect(requests[1].signature).toMatchObject({ signedForName: "Sam Example", signedAt: "2026-12-03T00:00:00.000Z" });

    const signatures = await (await listSignatures(adminRequest(`/api/admin/waivers/${WAIVER}/signatures`), params())).json();
    expect(signatures.signatures[0]).toMatchObject({ id: "s-1", versionNumber: 1, signedForName: "Sam Example" });
  });
});

describe("POST /api/waivers/sign", () => {
  const receipt = {
    signatureId: "66666666-6666-4666-8666-666666666666",
    waiverId: WAIVER,
    waiverTitle: "Season waiver",
    waiverVersionId: VERSION,
    versionNumber: 1,
    contentSha256: hashWaiverContent(BODY),
    signerEmail: "parent@example.com",
    typedName: "Pat Example",
    signedForName: "Sam Example",
    signedAt: "2026-12-19T12:00:00.000Z",
  };

  function body(overrides: Row = {}) {
    return {
      token: TOKEN,
      waiverId: WAIVER,
      waiverVersionId: VERSION,
      expectedContentSha256: hashWaiverContent(BODY),
      signerEmail: "parent@example.com",
      typedName: "Pat Example",
      signedForName: "Sam Example",
      consentAccepted: true,
      ...overrides,
    };
  }

  function sign(payload: unknown, host = "alpha-onzio.vercel.app", headers: Record<string, string> = {}) {
    return signWaiver(new Request(`https://${host}/api/waivers/sign`, {
      method: "POST",
      headers: { host, "content-type": "application/json", ...headers },
      body: JSON.stringify(payload),
    }));
  }

  it("returns 201 for a new signature with the host-resolved club and hashed-audit inputs", async () => {
    mocks.submitSignature.mockResolvedValue({ alreadySigned: false, receipt });
    const response = await sign(body(), "alpha-onzio.vercel.app", {
      "x-forwarded-for": "203.0.113.9, 10.0.0.1",
      "user-agent": "WaiverTest/1.0",
    });
    expect(response.status).toBe(201);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ alreadySigned: false, receipt });
    expect(mocks.submitSignature).toHaveBeenCalledWith({
      clubId: CLUB,
      input: expect.objectContaining({ token: TOKEN, consentAccepted: true }),
      auditContext: { ipAddress: "203.0.113.9", userAgent: "WaiverTest/1.0" },
    });
  });

  // The waiver page sends Referrer-Policy: no-referrer, under which a non-CORS POST carries Origin: null.
  it("signs with Origin: null and no Referer", async () => {
    mocks.submitSignature.mockResolvedValue({ alreadySigned: false, receipt });
    const response = await sign(body(), "alpha-onzio.vercel.app", { origin: "null" });
    expect(response.status).toBe(201);
  });

  it("returns 200 with alreadySigned for an idempotent repeat", async () => {
    mocks.submitSignature.mockResolvedValue({ alreadySigned: true, receipt });
    const response = await sign(body());
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect((await response.json()).alreadySigned).toBe(true);
  });

  it.each([
    ["consent false", body({ consentAccepted: false })],
    ["consent missing", (() => { const { consentAccepted: _omit, ...rest } = body(); return rest; })()],
    ["client club_id", body({ club_id: OTHER_CLUB })],
    ["client slug", body({ slug: "bravo" })],
    ["short typed name", body({ typedName: " P " })],
    ["bad digest", body({ expectedContentSha256: "ABC" })],
    ["malformed token", body({ token: "../admin" })],
    ["bad email", body({ signerEmail: "not-an-email" })],
  ])("rejects %s with 400 and no-store", async (_label, payload) => {
    const response = await sign(payload);
    expect(response.status).toBe(400);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(mocks.submitSignature).not.toHaveBeenCalled();
  });

  it.each([
    ["WAIVER_REQUEST_NOT_FOUND", 404],
    ["WAIVER_VERSION_NOT_FOUND", 404],
    ["WAIVER_REQUEST_EXPIRED", 410],
    ["WAIVER_REQUEST_REVOKED", 410],
    ["WAIVER_NOT_PUBLISHED", 409],
    ["WAIVER_CONTENT_HASH_MISMATCH", 409],
    ["WAIVER_REQUEST_MISMATCH", 409],
  ] as const)("maps %s to %i", async (code, status) => {
    mocks.submitSignature.mockRejectedValue(new WaiverError(code));
    const response = await sign(body());
    expect(response.status).toBe(status);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toMatchObject({ error: { code, message: expect.any(String) } });
  });

  it("returns a generic 500 for unexpected failures", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    mocks.submitSignature.mockRejectedValue(new Error("connection reset"));
    const response = await sign(body());
    expect(response.status).toBe(500);
    expect(await response.json()).toMatchObject({ error: { code: "WAIVER_OPERATION_FAILED" } });
  });

  it("rejects unknown and non-public clubs with 404", async () => {
    for (const host of ["unknown.example", "bravo-onzio.vercel.app"]) {
      const response = await sign(body(), host);
      expect(response.status).toBe(404);
      expect(response.headers.get("cache-control")).toBe("no-store");
    }
    expect(mocks.submitSignature).not.toHaveBeenCalled();
  });
});

describe("public waiver path wiring", () => {
  it("matches /waiver/<token> only for a well-formed token", () => {
    expect(isPublicTenantPath(`/waiver/${TOKEN}`)).toBe(true);
    expect(isPublicTenantPath(`/waiver/${"a_b-".repeat(8)}`)).toBe(true);
    for (const path of [
      "/waiver/short",
      "/waiver/../admin",
      `/waiver/${TOKEN}/extra`,
      `/waiver/${TOKEN}/../../admin`,
      "/waiver/",
      "/waiver",
      `/waiver/${"a".repeat(129)}`,
      `/waivers/${TOKEN}`,
    ]) {
      expect(isPublicTenantPath(path), path).toBe(false);
    }
  });

  it("routes admin waiver APIs through tenant fallback and holds public signing with the site", () => {
    expect(requiresTenantFallback("/api/admin/waivers")).toBe(true);
    expect(requiresTenantFallback(`/api/admin/waivers/${WAIVER}/requests`)).toBe(true);
    expect(requiresTenantFallback("/api/waivers/sign")).toBe(false);
    const source = readFileSync(resolve(process.cwd(), "middleware.ts"), "utf8");
    expect(source).toContain('(pathname === "/api/waivers/sign" && method === "POST")');
  });
});
