import { describe, expect, it, vi } from "vitest";
import {
  clubs,
  memberships,
  USER_IDS,
} from "../fixtures/entities";
import { expectContractError, loadContract } from "../helpers/contract";

type AuthorizeAdminAccess = (input: {
  club: Record<string, unknown>;
  userId: string;
  memberships: readonly Record<string, unknown>[];
  aal: "aal1" | "aal2";
  capability: "content" | "billing";
}) => Promise<{ allowed: true; role: "owner" | "admin" }>;
type AuthorizeMutation = (input: {
  club: Record<string, unknown>;
  userId: string;
  memberships: readonly Record<string, unknown>[];
  aal: "aal1" | "aal2";
  feature: string;
  payload: Record<string, unknown>;
}) => Promise<{ clubId: string; actorId: string }>;

describe("admin authentication and role contract", () => {
  it("allows an AAL1 owner to manage content and billing", async () => {
    const authorizeAdminAccess = await loadContract<AuthorizeAdminAccess>(
      "@/lib/authorization",
      "authorizeAdminAccess",
    );
    for (const capability of ["content", "billing"] as const) {
      await expect(
        authorizeAdminAccess({
          club: clubs.alpha,
          userId: USER_IDS.ownerAal2,
          memberships,
          aal: "aal1",
          capability,
        }),
      ).resolves.toMatchObject({ allowed: true, role: "owner" });
    }
  });

  it("allows an AAL1 admin to manage content", async () => {
    const authorizeAdminAccess = await loadContract<AuthorizeAdminAccess>(
      "@/lib/authorization",
      "authorizeAdminAccess",
    );
    await expect(
      authorizeAdminAccess({
        club: clubs.alpha,
        userId: USER_IDS.adminAal2,
        memberships,
        aal: "aal1",
        capability: "content",
      }),
    ).resolves.toMatchObject({ allowed: true, role: "admin" });
  });

  it("allows an onboarding owner to begin billing from private preview", async () => {
    const authorizeAdminAccess = await loadContract<AuthorizeAdminAccess>(
      "@/lib/authorization",
      "authorizeAdminAccess",
    );
    await expect(
      authorizeAdminAccess({
        club: clubs.bravo,
        userId: USER_IDS.multiClub,
        memberships,
        aal: "aal1",
        capability: "billing",
      }),
    ).resolves.toMatchObject({ allowed: true, role: "owner" });
  });

  it("allows an onboarding owner to manage content from private preview", async () => {
    const authorizeAdminAccess = await loadContract<AuthorizeAdminAccess>(
      "@/lib/authorization",
      "authorizeAdminAccess",
    );
    await expect(
      authorizeAdminAccess({
        club: clubs.bravo,
        userId: USER_IDS.multiClub,
        memberships,
        aal: "aal1",
        capability: "content",
      }),
    ).resolves.toMatchObject({ allowed: true, role: "owner" });
  });

  it("rejects an admin attempting billing", async () => {
    const authorizeAdminAccess = await loadContract<AuthorizeAdminAccess>(
      "@/lib/authorization",
      "authorizeAdminAccess",
    );
    await expectContractError(
      () =>
        authorizeAdminAccess({
          club: clubs.alpha,
          userId: USER_IDS.adminAal2,
          memberships,
          aal: "aal2",
          capability: "billing",
        }),
      "OWNER_REQUIRED",
    );
  });

  it("allows an owner at AAL1 because content access is single-factor", async () => {
    const authorizeAdminAccess = await loadContract<AuthorizeAdminAccess>(
      "@/lib/authorization",
      "authorizeAdminAccess",
    );
    await expect(
      authorizeAdminAccess({
        club: clubs.alpha,
        userId: USER_IDS.ownerAal1,
        memberships,
        aal: "aal1",
        capability: "content",
      }),
    ).resolves.toMatchObject({ allowed: true, role: "owner" });
  });

  it.each([
    [USER_IDS.removed, "MEMBERSHIP_INACTIVE"],
    [USER_IDS.unaffiliated, "MEMBERSHIP_REQUIRED"],
  ])("rejects member state for %s", async (userId, code) => {
    const authorizeAdminAccess = await loadContract<AuthorizeAdminAccess>(
      "@/lib/authorization",
      "authorizeAdminAccess",
    );
    await expectContractError(
      () =>
        authorizeAdminAccess({
          club: clubs.alpha,
          userId,
          memberships,
          aal: "aal2",
          capability: "content",
        }),
      code,
    );
  });

  it("rejects every admin action for an archived club", async () => {
    const authorizeAdminAccess = await loadContract<AuthorizeAdminAccess>(
      "@/lib/authorization",
      "authorizeAdminAccess",
    );
    await expectContractError(
      () =>
        authorizeAdminAccess({
          club: { ...clubs.alpha, lifecycle: "archived" },
          userId: USER_IDS.ownerAal2,
          memberships,
          aal: "aal2",
          capability: "content",
        }),
      "CLUB_ARCHIVED",
    );
  });
});

describe("tier-free mutation boundary contract", () => {
  it("allows active members to mutate registered content", async () => {
    const authorizeMutation = await loadContract<AuthorizeMutation>(
      "@/lib/authorization",
      "authorizeMutation",
    );
    await expect(
      authorizeMutation({
        club: clubs.alpha,
        userId: USER_IDS.adminAal2,
        memberships,
        aal: "aal1",
        feature: "standings",
        payload: { title: "League table" },
      }),
    ).resolves.toEqual({
      clubId: clubs.alpha.id,
      actorId: USER_IDS.adminAal2,
    });
  });

  it("does not use dormant tier metadata as authorization", async () => {
    const authorizeMutation = await loadContract<AuthorizeMutation>(
      "@/lib/authorization",
      "authorizeMutation",
    );
    await expect(
      authorizeMutation({
          club: {
            ...clubs.alpha,
            tier: "starter",
          },
          userId: USER_IDS.adminAal2,
          memberships,
          aal: "aal2",
          feature: "standings",
          payload: { title: "League table" },
      }),
    ).resolves.toEqual({
      clubId: clubs.alpha.id,
      actorId: USER_IDS.adminAal2,
    });
  });

  it("rejects authoritative club_id in a client payload", async () => {
    const authorizeMutation = await loadContract<AuthorizeMutation>(
      "@/lib/authorization",
      "authorizeMutation",
    );
    await expectContractError(
      () =>
        authorizeMutation({
          club: clubs.alpha,
          userId: USER_IDS.adminAal2,
          memberships,
          aal: "aal2",
          feature: "branding",
          payload: {
            club_id: clubs.bravo.id,
            primaryColor: "#ffffff",
          },
        }),
      "UNTRUSTED_TENANT_INPUT",
    );
  });

});

describe("public subscription access contract", () => {
  // The mapping from a stored (lifecycle, kind, public_access) lives in the SQL
  // decider (onzio_private.club_access_decision) and is pinned by
  // tests/database/club-access.test.ts. TS only reads its row.
  //
  // Trialing follows option B (today's runtime): the decider reads no Stripe
  // status, so a new or trialing club is whatever its stored public_access says,
  // typically preview (prelaunch). Canceling before paid-through is covered
  // below as today's runtime: stored live stays live (d1: no clock math).

  function clubAccessRpc(row: Record<string, unknown>) {
    const calls: string[] = [];
    return {
      calls,
      client: {
        rpc: async (name: string, args: { p_club_id: string }) => {
          calls.push(name);
          expect(args).toEqual({ p_club_id: clubs.alpha.id });
          return { data: [row], error: null };
        },
      },
    };
  }

  it("lib/club-access has no TS decider exports", async () => {
    const exported = await vi.importActual<Record<string, unknown>>("@/lib/club-access");
    for (const name of ["resolvePublicAccess", "publicSiteState", "isPublicSiteOpen", "isPublicSiteIndexable"]) {
      expect(exported, name).not.toHaveProperty(name);
    }
  });

  it("active + stored preview is prelaunch, view only, reason preview", async () => {
    const accessFor = await loadContract<typeof import("@/lib/club-access").accessFor>(
      "@/lib/club-access",
      "accessFor",
    );
    const { calls, client } = clubAccessRpc({ public_site: "prelaunch", admin: "view", reason: "preview" });
    await expect(accessFor({ id: clubs.alpha.id }, client)).resolves.toEqual({
      publicSite: "prelaunch",
      admin: "view",
      reason: "preview",
    });
    expect(calls).toEqual(["club_access"]);
  });

  it("onboarding is prelaunch with editing, reason onboarding", async () => {
    const accessFor = await loadContract<typeof import("@/lib/club-access").accessFor>(
      "@/lib/club-access",
      "accessFor",
    );
    const { calls, client } = clubAccessRpc({ public_site: "prelaunch", admin: "edit", reason: "onboarding" });
    await expect(accessFor({ id: clubs.alpha.id }, client)).resolves.toEqual({
      publicSite: "prelaunch",
      admin: "edit",
      reason: "onboarding",
    });
    expect(calls).toEqual(["club_access"]);
  });

  // Replaces the old resolvePublicAccess clock case. Today's runtime (d1): the
  // decider does no clock math and reads the stored public_access, so a
  // canceling club whose stored public_access is still live, before its
  // paid_through, is open with editing for reason live. cancel_at_period_end
  // and paid_through are not inputs; only the writer moves the stored column.
  it("canceling with stored live before paid_through is open, editing, reason live (stored column, no clock)", async () => {
    const accessFor = await loadContract<typeof import("@/lib/club-access").accessFor>(
      "@/lib/club-access",
      "accessFor",
    );
    const { calls, client } = clubAccessRpc({ public_site: "open", admin: "edit", reason: "live" });
    await expect(accessFor({ id: clubs.alpha.id }, client)).resolves.toEqual({
      publicSite: "open",
      admin: "edit",
      reason: "live",
    });
    expect(calls).toEqual(["club_access"]);
  });
});
