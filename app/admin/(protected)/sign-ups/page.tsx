import { notFound, redirect } from "next/navigation";
import { readAdminPortal } from "@/lib/admin-portal";
import { isAdminRouteHiddenForClub, isLegacyRegistrationsReplaced } from "@/lib/admin-route-manifest";
import { retiredAdminRouteClub } from "@/lib/retired-admin-route";
import { createClient } from "@/lib/supabase-server";

// Retired reimagined-admin address: a classic club goes on to Registrations, as before. A club whose admin hides
// Registrations by slug has no list of sign-ups either. SIGNUPS P8: a club switched to Sign-ups v2 goes there.
export const dynamic = "force-dynamic";

export default async function RetiredAdminPage(): Promise<never> {
  const club = await retiredAdminRouteClub({ requireAdmin: false });
  if (isAdminRouteHiddenForClub(club.slug, "registrations")) notFound();
  const portal = await readAdminPortal(await createClient(), club.id);
  if (isLegacyRegistrationsReplaced({ adminFlags: portal.flags })) redirect("/admin/signups");
  redirect("/admin/registrations");
}
