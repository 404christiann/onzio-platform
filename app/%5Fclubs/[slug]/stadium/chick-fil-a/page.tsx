import { notFound } from "next/navigation";
import { getClubContextBySlug } from "@/lib/club-context";
import { pageVisible } from "@/lib/public-page-visibility";
import { fetchPublicPageVisibility } from "@/lib/public-page-visibility-query";
import { cachedPublicClubRead } from "@/lib/public-club-cache";
import { createPublicClient } from "@/lib/supabase-server";
import { fetchChickFilAContent } from "@/lib/chick-fil-a-query";
import { fetchTicketsContent } from "@/lib/tickets-query";
import CinematicChickFilA from "@/components/cinematic/CinematicChickFilA";
export default async function ChickFilAPage({ params }: { params: Promise<{ slug: string }> }) {
  const club = await getClubContextBySlug((await params).slug);
  if (club.presentationTemplateKey !== "cinematic@2") notFound();
  // An owner-hidden page is a 404 for visitors, never a redirect.
  const visibility = await fetchPublicPageVisibility(club.id);
  if (!pageVisible({ publicPageVisibility: visibility }, "chick-fil-a")) notFound();
  const db = createPublicClient().schema("onzio");
  const [content, purchase] = await Promise.all([
    cachedPublicClubRead(club.id, ["chick-fil-a-content"], () => fetchChickFilAContent(club.id, db)),
    cachedPublicClubRead(club.id, ["tickets-content"], () => fetchTicketsContent(club.id, db)),
  ]);
  return <CinematicChickFilA content={content} purchase={purchase} />;
}
