import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

// /api/admin/data drops the club's cached public pages after a committed write, never after a read
// or a failed write.
const mocks = vi.hoisted(() => ({
  createClient: vi.fn(),
  getClubContext: vi.fn(),
  requireFreshClubSession: vi.fn(),
  authorizeMutation: vi.fn(),
  authorizeAdminAccess: vi.fn(),
  revalidateClub: vi.fn(),
  result: vi.fn(),
}));
vi.mock("@/lib/supabase-server", () => ({ createClient: mocks.createClient }));
vi.mock("@/lib/club-context", () => ({ getClubContext: mocks.getClubContext }));
vi.mock("@/lib/auth-session", () => ({ requireFreshClubSession: mocks.requireFreshClubSession }));
vi.mock("@/lib/authorization", () => ({
  authorizeMutation: mocks.authorizeMutation,
  authorizeAdminAccess: mocks.authorizeAdminAccess,
}));
vi.mock("@/lib/revalidate-club", () => ({ revalidateClub: mocks.revalidateClub }));
vi.mock("@/lib/media-assets", () => ({ resolveMediaReferences: async (rows: unknown[]) => rows }));

import { POST } from "@/app/api/admin/data/route";

const clubId = "11111111-1111-4111-8111-111111111111";

// A chainable PostgREST stand-in; awaiting it yields the next queued result.
function query() {
  const chain: Record<string, unknown> = {};
  for (const name of ["select", "insert", "update", "upsert", "delete", "eq", "in", "order", "limit", "range", "single", "maybeSingle"]) {
    chain[name] = () => chain;
  }
  chain.then = (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) =>
    Promise.resolve(mocks.result()).then(resolve, reject);
  return chain;
}

const post = (body: unknown) =>
  new Request("https://alpha.example/api/admin/data", {
    method: "POST",
    headers: { host: "alpha.example", "content-type": "application/json" },
    body: JSON.stringify(body),
  });

const matchId = randomUUID();
const matchPayload = { season_id: randomUUID(), date: "2026-09-12", time: "19:30", opponent: "Rivals FC", venue: "Home Stadium" };
const filters = [{ kind: "eq", column: "id", value: matchId }];

beforeEach(() => {
  mocks.requireFreshClubSession.mockResolvedValue({ userId: "user" });
  mocks.getClubContext.mockResolvedValue({ id: clubId, role: "owner", lifecycle: "active" });
  mocks.authorizeMutation.mockResolvedValue(undefined);
  mocks.authorizeAdminAccess.mockResolvedValue(undefined);
  mocks.result.mockReturnValue({ data: [], error: null });
  mocks.createClient.mockResolvedValue({ schema: () => ({ from: () => query() }) });
});

describe("POST /api/admin/data revalidation", () => {
  it.each(["insert", "update", "upsert", "delete"] as const)("revalidates the club after a successful %s", async (operation) => {
    const response = await POST(post({ table: "matches", operation, payload: operation === "delete" ? undefined : operation === "update" ? { home: true } : matchPayload, filters: operation === "delete" || operation === "update" ? filters : [] }));
    expect(response.status).toBe(200);
    expect(mocks.revalidateClub).toHaveBeenCalledExactlyOnceWith(clubId);
  });

  it("does not revalidate on a select", async () => {
    const response = await POST(post({ table: "matches", operation: "select" }));
    expect(response.status).toBe(200);
    expect(mocks.revalidateClub).not.toHaveBeenCalled();
  });

  it("does not revalidate when the database rejects the write", async () => {
    mocks.result.mockReturnValue({ data: null, error: { message: "constraint" } });
    const response = await POST(post({ table: "matches", operation: "update", payload: { home: true }, filters }));
    expect(response.status).toBe(400);
    expect(mocks.revalidateClub).not.toHaveBeenCalled();
  });

  it("does not revalidate when authorization refuses the write", async () => {
    mocks.authorizeMutation.mockRejectedValue(new Error("NOT_AUTHORIZED"));
    const response = await POST(post({ table: "matches", operation: "update", payload: { home: true }, filters }));
    expect(response.status).toBe(403);
    expect(mocks.revalidateClub).not.toHaveBeenCalled();
  });
});
