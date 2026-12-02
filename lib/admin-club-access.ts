import type { ClubAccess } from "@/lib/club-access";
import { clubAccessForSession } from "@/lib/club-access-server";
import type { ClubContext } from "@/lib/club-context";

// The admin surfaces' read of the club's access row (protected layout,
// dashboard, Sponsor Insights, website hub, admin tab pages). Admin callers only:
// middleware and public reads use lib/club-access.ts directly and keep failing
// closed.
//
// Before PR2 these surfaces never called a runtime access RPC; they read the
// stored club.lifecycle / club.kind / club.publicAccess and could not throw.
// So that a failed or invalid accessFor() read does not become a new error
// boundary here, a throw falls back to the predicates they used then. A null
// row (not readable for this session) is not a throw and stays null.
//
// The fallback fails open to edit for onboarding, demo/test, live and grace,
// exactly as the stored predicate did. That is an open follow-up for the
// architect, not a behavior change.

type StoredAccessFields = Pick<ClubContext, "id" | "lifecycle" | "kind" | "publicAccess">;

/**
 * Today's stored-field outcomes, shaped as a ClubAccess row so the happy-path
 * predicates read it unchanged:
 * - admin === "edit" is the stored canMutateClubContent predicate;
 * - reason is the stored public_access, so the grace / suspended banners
 *   (gated on kind === "customer" by AdminShell) match the stored banners;
 * - publicSite is "prelaunch" exactly for stored preview, so Insights holds
 *   exactly when public_access === "preview". Nothing else reads publicSite
 *   from this row; every other value is "closed".
 */
export function storedAdminAccessFallback(club: StoredAccessFields): ClubAccess {
  const canMutate =
    club.lifecycle === "onboarding" ||
    (club.lifecycle === "active" &&
      (club.kind === "demo" ||
        club.kind === "test" ||
        club.publicAccess === "live" ||
        club.publicAccess === "grace"));
  return {
    publicSite: club.publicAccess === "preview" ? "prelaunch" : "closed",
    admin: canMutate ? "edit" : "view",
    reason: club.publicAccess,
  };
}

/** The session's access row; on a throw, today's stored-field fallback. */
export async function adminClubAccess(club: StoredAccessFields): Promise<ClubAccess | null> {
  try {
    return await clubAccessForSession(club);
  } catch {
    return storedAdminAccessFallback(club);
  }
}
