import { describe, expect, it, vi } from "vitest";
import { ContractError } from "../contract-error";
import { getClubContextBySlug, resolveActivePresentationTemplateKey } from "../club-context";

describe("published presentation assignment", () => {
  it.each(["cinematic", "heritage", "editorial"])(
    "fails closed for a retired %s assignment",
    (id) => {
      expect(() => resolveActivePresentationTemplateKey({
        schemaVersion: 1,
        template: { id, version: 1 },
      })).toThrowError(new ContractError("UNKNOWN_TENANT"));
    },
  );

  it("fails closed for a malformed assignment", () => {
    expect(() => resolveActivePresentationTemplateKey({ template: null }))
      .toThrowError(new ContractError("UNKNOWN_TENANT"));
  });
});

const { createClient, createPublicClient } = vi.hoisted(() => ({
  createClient: vi.fn(),
  createPublicClient: vi.fn(),
}));
vi.mock("@/lib/supabase-server", () => ({ createClient, createPublicClient }));

it.each([null, { code: "42501" }])(
  "reads the public published document when membership state is unavailable (%j)",
  async (stateError) => {
    const publicRead = vi.fn().mockResolvedValue({
      data: { configuration: { template: { id: "editorial", version: 1 } } },
      error: null,
    });
    // No-userId path: one cookieless client serves clubs, club_domains and the document.
    const publicFrom = vi.fn((table: string) => {
      if (table === "clubs") {
        const query = { select: () => query, eq: () => query,
          maybeSingle: async () => ({ data: { id: "test-club", slug: "test-club" }, error: null }) };
        return query;
      }
      if (table === "club_domains") {
        const query = { select: () => query, eq: () => query, not: () => query,
          single: async () => ({ data: { hostname: "test-club.localhost" }, error: null }),
          maybeSingle: async () => ({ data: { hostname: "test-club.localhost" }, error: null }) };
        return query;
      }
      if (table === "presentation_state") {
        const query = { select: () => query, eq: () => query,
          maybeSingle: async () => ({ data: null, error: stateError }) };
        return query;
      }
      expect(table).toBe("presentation_documents");
      return { select: () => ({ eq: () => ({ maybeSingle: publicRead }) }) };
    });
    createPublicClient.mockReturnValue({ schema: () => ({ from: publicFrom }) });
    // Membership state is never consulted without a userId; the error only documents the scenario.
    createClient.mockRejectedValue(stateError ?? new Error("session client must not be used"));
    await expect(getClubContextBySlug("test-club")).rejects.toThrowError(new ContractError("UNKNOWN_TENANT"));
    expect(publicFrom).toHaveBeenCalledWith("presentation_documents");
    expect(publicRead).toHaveBeenCalledOnce();
  },
);
