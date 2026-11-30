import { notFound } from "next/navigation";
import { getClubContextBySlug } from "@/lib/club-context";
import { pageVisible } from "@/lib/public-page-visibility";
import { fetchPublicPageVisibility } from "@/lib/public-page-visibility-query";
import { cachedPublicClubRead } from "@/lib/public-club-cache";
import { createPublicClient } from "@/lib/supabase-server";
import { fetchStadiumContent } from "@/lib/stadium-query";
import { fetchTicketsContent } from "@/lib/tickets-query";
import CinematicStadium from "@/components/cinematic/CinematicStadium";

export default async function FoothillTransitPage({ params }: { params: Promise<{ slug: string }> }) {
  const club = await getClubContextBySlug((await params).slug);
  if (club.presentationTemplateKey !== "cinematic@2") notFound();
  // An owner-hidden page is a 404 for visitors, never a redirect.
  const visibility = await fetchPublicPageVisibility(club.id);
  if (!pageVisible({ publicPageVisibility: visibility }, "foothill-transit")) notFound();
  const db = createPublicClient().schema("onzio");
  const [content, ticketing] = await Promise.all([
    cachedPublicClubRead(club.id, ["stadium-content"], () => fetchStadiumContent(club.id, db)),
    cachedPublicClubRead(club.id, ["tickets-content"], () => fetchTicketsContent(club.id, db)),
  ]);
  return <CinematicStadium content={content} ticketing={ticketing} />;
}
