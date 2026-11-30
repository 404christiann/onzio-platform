import { beforeEach, describe, expect, it, vi } from "vitest";

// archiveClub / reactivateClub change onzio.clubs.public_access, so each drops the club's cached
// public pages once the change (and its audit row) has committed, and not before or on failure.
const mocks = vi.hoisted(() => ({ revalidateClub: vi.fn(), failAudit: { value: false }, lifecycle: { value: "active" } }));
vi.mock("@/lib/revalidate-club", () => ({ revalidateClub: mocks.revalidateClub }));
vi.mock("@/lib/operator/shared", async () => ({
  ...(await vi.importActual<typeof import("@/lib/operator/shared")>("@/lib/operator/shared")),
  assertOperator: async () => ({ actorId: "operator", claims: {} }),
}));

import { archiveClub } from "@/lib/operator/archive-club";
import { reactivateClub } from "@/lib/operator/reactivate-club";
import type { OperatorDependencies } from "@/lib/operator/shared";

const clubId = "11111111-1111-4111-8111-111111111111";

function fakeClient(): NonNullable<OperatorDependencies["client"]> {
  const from = (table: string) => {
    const failing = table === "audit_events" && mocks.failAudit.value;
    const chain: Record<string, unknown> = {};
    let single = false;
    for (const name of ["select", "update", "insert", "eq", "not"]) chain[name] = () => chain;
    for (const name of ["single", "maybeSingle"]) chain[name] = () => ((single = true), chain);
    chain.then = (resolve: (value: unknown) => unknown) => {
      if (failing) return resolve({ data: null, error: { message: "audit unavailable" } });
      // club_domains is read as a list; every other lookup is one row.
      if (table === "club_domains" && !single) return resolve({ data: [], error: null });
      return resolve({ data: { id: 1, lifecycle: mocks.lifecycle.value, public_access: "live", archived_at: null }, error: null });
    };
    return chain;
  };
  return { schema: () => ({ from }) } as unknown as NonNullable<OperatorDependencies["client"]>;
}

const input = () => ({ clubId, operatorAccessToken: "token", dependencies: { client: fakeClient() } });

beforeEach(() => {
  mocks.failAudit.value = false;
  mocks.lifecycle.value = "active";
});

describe("operator archive and reactivate revalidation", () => {
  it("archive revalidates the club after a successful archive", async () => {
    await archiveClub(input());
    expect(mocks.revalidateClub).toHaveBeenCalledExactlyOnceWith(clubId);
  });

  it("archive does not revalidate when it rolls back", async () => {
    mocks.failAudit.value = true;
    await expect(archiveClub(input())).rejects.toMatchObject({ code: "ARCHIVE_AUDIT_FAILED" });
    expect(mocks.revalidateClub).not.toHaveBeenCalled();
  });

  it("archive does not revalidate when the club is already archived (nothing changed)", async () => {
    mocks.lifecycle.value = "archived";
    await archiveClub(input());
    expect(mocks.revalidateClub).not.toHaveBeenCalled();
  });

  it("reactivate revalidates the club after a successful reactivation", async () => {
    mocks.lifecycle.value = "archived";
    await reactivateClub(input());
    expect(mocks.revalidateClub).toHaveBeenCalledExactlyOnceWith(clubId);
  });

  it("reactivate does not revalidate when it rolls back or the club is not archived", async () => {
    mocks.lifecycle.value = "archived";
    mocks.failAudit.value = true;
    await expect(reactivateClub(input())).rejects.toMatchObject({ code: "REACTIVATION_AUDIT_FAILED" });
    mocks.failAudit.value = false;
    mocks.lifecycle.value = "active";
    await expect(reactivateClub(input())).rejects.toMatchObject({ code: "CLUB_NOT_ARCHIVED" });
    expect(mocks.revalidateClub).not.toHaveBeenCalled();
  });
});
