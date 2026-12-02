import { cache } from "react";
import { accessFor, type ClubAccess } from "@/lib/club-access";
import { createClient } from "@/lib/supabase-server";

// Server components only (reads request cookies). React's request-scoped
// cache() collapses the protected layout, the dashboard and the admin tab
// pages to one accessFor() read per request; outside a React dispatcher
// (vitest) it is a passthrough.
const sessionAccessFor = cache(async (clubId: string): Promise<ClubAccess | null> => {
  const supabase = await createClient();
  return accessFor({ id: clubId }, supabase.schema("onzio"));
});

/** The club's full access row for the signed-in user's session, or null when not readable. */
export function clubAccessForSession(club: { id: string }): Promise<ClubAccess | null> {
  return sessionAccessFor(club.id);
}
