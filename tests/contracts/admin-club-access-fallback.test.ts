import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ClubAccess } from "@/lib/club-access";
import type { ClubContext } from "@/lib/club-context";

// Ruling 5: the admin surfaces read club_access through adminClubAccess. A
// thrown read falls back to the pre-PR2 stored predicates (it never becomes an
// error boundary); a null row stays null; a valid row passes through untouched.
// The fallback fails open to edit exactly as the stored predicate did.

const mocks = vi.hoisted(() => ({
  read: null as null | (() => Promise<ClubAccess | null>),
}));

vi.mock("@/lib/club-access-server", () => ({
  clubAccessForSession: () => mocks.read!(),
}));

import { adminClubAccess, storedAdminAccessFallback } from "@/lib/admin-club-access";

type Stored = Pick<ClubContext, "id" | "lifecycle" | "kind" | "publicAccess">;
const LIFECYCLES = ["onboarding", "active", "archived"] as const;
const KINDS = ["customer", "demo", "test"] as const;
const STATES = ["preview", "live", "grace", "suspended"] as const;

const stored = (overrides: Partial<Stored> = {}): Stored => ({
  id: "11111111-1111-4111-8111-111111111111",
  lifecycle: "active",
  kind: "customer",
  publicAccess: "live",
  ...overrides,
});

// The happy-path predicates the admin callers apply to the row.
const canMutate = (access: ClubAccess | null) => access?.admin === "edit";
const graceBanner = (kind: Stored["kind"], access: ClubAccess | null) => kind === "customer" && access?.reason === "grace";
const suspendedBanner = (kind: Stored["kind"], access: ClubAccess | null) =>
  kind === "customer" && access?.reason === "suspended";
const held = (access: ClubAccess | null) => access?.publicSite === "prelaunch" && access?.reason !== "onboarding";

beforeEach(() => {
  mocks.read = null;
});

describe("adminClubAccess", () => {
  it("passes a valid row and a null row through unchanged", async () => {
    const row: ClubAccess = { publicSite: "closed", admin: "billing_only", reason: "suspended" };
    mocks.read = async () => row;
    await expect(adminClubAccess(stored({ publicAccess: "live" }))).resolves.toBe(row);
    mocks.read = async () => null;
    await expect(adminClubAccess(stored())).resolves.toBeNull();
  });

  it("does not throw when the read throws; it returns the stored-field fallback", async () => {
    mocks.read = async () => {
      throw new Error("club_access failed");
    };
    const club = stored({ publicAccess: "grace" });
    await expect(adminClubAccess(club)).resolves.toEqual(storedAdminAccessFallback(club));
  });

  it("the fallback reproduces the pre-PR2 stored predicates for every stored state", () => {
    for (const lifecycle of LIFECYCLES) {
      for (const kind of KINDS) {
        for (const publicAccess of STATES) {
          const club = stored({ lifecycle, kind, publicAccess });
          const access = storedAdminAccessFallback(club);
          const label = `${lifecycle}/${kind}/${publicAccess}`;
          // Fails open to edit for onboarding, demo/test, live and grace (as before PR2).
          expect(canMutate(access), label).toBe(
            lifecycle === "onboarding" ||
              (lifecycle === "active" &&
                (kind === "demo" || kind === "test" || publicAccess === "live" || publicAccess === "grace")),
          );
          expect(graceBanner(kind, access), label).toBe(kind === "customer" && publicAccess === "grace");
          expect(suspendedBanner(kind, access), label).toBe(kind === "customer" && publicAccess === "suspended");
          expect(held(access), label).toBe(publicAccess === "preview");
        }
      }
    }
  });
});
