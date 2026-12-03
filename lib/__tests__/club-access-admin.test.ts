import { describe, expect, it } from "vitest";
import {
  adminBillingBanner,
  canMutateContentFor,
  parseAdminAccess,
  type AdminAccess,
} from "@/lib/club-access";

// G1.5 round 1 (Low 1): the admin shell follows the SQL decider's admin value
// (onzio.club_access) when it was read, and the stored latch otherwise.

const LIFECYCLES = ["onboarding", "active", "archived"] as const;
const KINDS = ["customer", "demo", "test"] as const;
const ACCESSES = ["preview", "live", "grace", "suspended"] as const;
const ADMIN: AdminAccess[] = ["edit", "view", "billing_only", "none"];

// The exact expressions AdminShell used before this change (latch = the
// stored publicAccess).
function storedCanMutate(lifecycle: string, kind: string, latch: string): boolean {
  return (
    lifecycle === "onboarding" ||
    (lifecycle === "active" &&
      (kind === "demo" || kind === "test" || latch === "live" || latch === "grace"))
  );
}
function storedBanner(kind: string, latch: string): "grace" | "suspended" | null {
  if (kind === "customer" && latch === "grace") return "grace";
  if (kind === "customer" && latch === "suspended") return "suspended";
  return null;
}

const cells = LIFECYCLES.flatMap((lifecycle) =>
  KINDS.flatMap((kind) => ACCESSES.map((publicAccess) => ({ lifecycle, kind, publicAccess }))),
);

describe("admin access helpers: stored fallback (no decider value)", () => {
  it.each(cells)("reproduces today's behavior for %o", (club) => {
    expect(canMutateContentFor(club)).toBe(storedCanMutate(club.lifecycle, club.kind, club.publicAccess));
    expect(adminBillingBanner(club)).toBe(storedBanner(club.kind, club.publicAccess));
  });

  it("treats an explicit undefined adminAccess as absent", () => {
    const club = { lifecycle: "active", kind: "customer", publicAccess: "grace", adminAccess: undefined };
    expect(canMutateContentFor(club)).toBe(true);
    expect(adminBillingBanner(club)).toBe("grace");
  });
});

describe("admin access helpers: decider value present", () => {
  it.each(cells.flatMap((club) => ADMIN.map((adminAccess) => ({ ...club, adminAccess }))))(
    "canMutateContent follows adminAccess for %o",
    (club) => {
      expect(canMutateContentFor(club)).toBe(club.adminAccess === "edit");
    },
  );

  it("hides the grace banner and shows the suspended banner when the clock closed a grace-latched club", () => {
    const club = { lifecycle: "active", kind: "customer", publicAccess: "grace", adminAccess: "billing_only" as const };
    expect(adminBillingBanner(club)).toBe("suspended");
    expect(canMutateContentFor(club)).toBe(false);
  });

  it("shows the operator-hold banner, not the billing one, when the decider reason is operator_hold", () => {
    const club = {
      lifecycle: "active",
      kind: "customer",
      publicAccess: "live",
      adminAccess: "billing_only" as const,
      accessReason: "operator_hold",
    };
    expect(adminBillingBanner(club)).toBe("operator_hold");
    expect(canMutateContentFor(club)).toBe(false);
  });

  it("falls back to the suspended banner when billing_only has no operator_hold reason", () => {
    const club = { lifecycle: "active", kind: "customer", publicAccess: "live", adminAccess: "billing_only" as const };
    expect(adminBillingBanner(club)).toBe("suspended");
    expect(canMutateContentFor(club)).toBe(false);
  });

  it("keeps the suspended banner for a stored suspended latch the decider also closes", () => {
    expect(adminBillingBanner({ lifecycle: "active", kind: "customer", publicAccess: "suspended", adminAccess: "billing_only" })).toBe("suspended");
  });

  it("shows the grace banner, not the paused one, for a stored suspended latch the clock reopened", () => {
    const club = { lifecycle: "active", kind: "customer", publicAccess: "suspended", adminAccess: "edit" as const };
    expect(adminBillingBanner(club)).toBe("grace");
    expect(canMutateContentFor(club)).toBe(true);
  });

  it("shows the grace banner for an editable grace club and nothing for a live one", () => {
    expect(adminBillingBanner({ lifecycle: "active", kind: "customer", publicAccess: "grace", adminAccess: "edit" })).toBe("grace");
    expect(adminBillingBanner({ lifecycle: "active", kind: "customer", publicAccess: "live", adminAccess: "edit" })).toBeNull();
    expect(adminBillingBanner({ lifecycle: "active", kind: "customer", publicAccess: "preview", adminAccess: "view" })).toBeNull();
  });

  it("never shows a billing banner for demo or test clubs", () => {
    for (const kind of ["demo", "test"]) {
      for (const publicAccess of ACCESSES) {
        for (const adminAccess of ADMIN) {
          expect(adminBillingBanner({ lifecycle: "active", kind, publicAccess, adminAccess })).toBeNull();
        }
      }
    }
  });
});

describe("parseAdminAccess", () => {
  it("accepts the four decider values and nothing else", () => {
    for (const value of ADMIN) expect(parseAdminAccess(value)).toBe(value);
    for (const value of [undefined, null, "", "EDIT", "full", 1, {}]) expect(parseAdminAccess(value)).toBeUndefined();
  });
});
