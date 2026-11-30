import { notFound } from "next/navigation";
import { getClubContextBySlug } from "@/lib/club-context";
import { pageVisible } from "@/lib/public-page-visibility";
import { fetchPublicPageVisibility } from "@/lib/public-page-visibility-query";
import { createPublicClient } from "@/lib/supabase-server";
import { cachedPublicClubRead } from "@/lib/public-club-cache";
import { fetchRobinsonContent } from "@/lib/cinematic-robinson-query";
import { fetchTicketsContent } from "@/lib/tickets-query";
import CinematicRobinson from "@/components/cinematic/CinematicRobinson";
export default async function StadiumPage({ params }: { params: Promise<{ slug: string }> }) {
  const club = await getClubContextBySlug((await params).slug);
  if (club.presentationTemplateKey !== "cinematic@2") notFound();
  // An owner-hidden page is a 404 for visitors, never a redirect.
  const visibility = await fetchPublicPageVisibility(club.id);
  if (!pageVisible({ publicPageVisibility: visibility }, "stadium")) notFound();
  const db = createPublicClient().schema("onzio");
  const [content, ticketing] = await Promise.all([
    cachedPublicClubRead(club.id, ["robinson-content"], () => fetchRobinsonContent(club.id, db)),
    cachedPublicClubRead(club.id, ["tickets-content"], () => fetchTicketsContent(club.id, db)),
  ]);
  return <CinematicRobinson content={content} ticketing={ticketing} pageVisibility={visibility} />;
}
