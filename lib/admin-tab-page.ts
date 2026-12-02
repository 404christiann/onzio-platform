import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { readAdminPortal, type AdminPortalSettings } from "@/lib/admin-portal";
import { canSeeSponsorInsights, type AdminRouteAccessContext } from "@/lib/admin-route-manifest";
import { requireFreshClubSession } from "@/lib/auth-session";
import type { ClubAccess } from "@/lib/club-access";
import { adminClubAccess } from "@/lib/admin-club-access";
import { getClubContext, type ClubContext } from "@/lib/club-context";
import type { CodeSiteInput } from "@/lib/code-site";
import { createClient } from "@/lib/supabase-server";

// What the Sponsor Insights pages and the website hub need about the club.
// Reads stay server-side and user-scoped.

/**
 * Same predicate as the dashboard and the classic shell use for content
 * changes: the DB decider's admin capability. No row (not readable) is false.
 */
export function canMutateClubContent(access: ClubAccess | null): boolean {
  return access?.admin === "edit";
}

/** The access context the route manifest reads. */
export function adminAccessFor(
  club: ClubContext,
  portal: AdminPortalSettings,
  access: ClubAccess | null,
): AdminRouteAccessContext {
  // The club's site goes through untouched; only the manifest's
  // codeSiteAdminFor reads it. Nothing here branches on the design.
  const site: CodeSiteInput = club;
  return {
    ...site,
    clubSlug: club.slug,
    role: club.role === "owner" || club.role === "admin" ? club.role : null,
    isBillingAuthorized: club.role === "owner" && club.lifecycle !== "archived",
    canMutateContent: canMutateClubContent(access),
    storeEnabled: club.storeEnabled,
    adminFlags: portal.flags,
  };
}

export type SponsorInsightsPageContext = {
  supabase: Awaited<ReturnType<typeof createClient>>;
  club: ClubContext;
  portal: AdminPortalSettings;
  access: AdminRouteAccessContext;
  /** The session's access row (adminClubAccess: stored-field fallback on a failed read); null when not readable. */
  clubAccess: ClubAccess | null;
};

/**
 * Loads the Sponsor Insights page's context, or sends the person elsewhere: a
 * club without the add-on, or a person who is not an owner or admin, goes to
 * /admin or the sign-in page.
 */
export async function loadSponsorInsightsPage(): Promise<SponsorInsightsPageContext> {
  const supabase = await createClient();
  const { userId } = await requireFreshClubSession(supabase);
  const club = await getClubContext({
    hostname: (await headers()).get("host") ?? "",
    userId,
  });
  if (club.role !== "owner" && club.role !== "admin") {
    redirect("/admin/login?error=not_authorized");
  }
  const [portal, clubAccess] = await Promise.all([
    readAdminPortal(supabase, club.id),
    adminClubAccess(club),
  ]);
  const access = adminAccessFor(club, portal, clubAccess);
  if (!canSeeSponsorInsights(access)) redirect("/admin");
  return { supabase, club, portal, access, clubAccess };
}
