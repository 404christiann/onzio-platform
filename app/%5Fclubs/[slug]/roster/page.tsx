import PublicRosterPage from "@/app/(public)/roster/page";
import { getClubContext } from "@/lib/club-context";
import { siteRosterPageFor } from "@/lib/site-public-pages/roster";

/** A club's site package may server-render its Roster; every other club renders the shared client page. */
export default async function TenantRosterPage({ params }: { params: Promise<{ slug: string }> }) {
  const club = await getClubContext({ slug: (await params).slug });
  const SitePage = siteRosterPageFor(club);
  return SitePage ? <SitePage club={club} /> : <PublicRosterPage />;
}
