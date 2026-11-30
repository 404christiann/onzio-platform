import { notFound } from "next/navigation";
import { getClubContextBySlug } from "@/lib/club-context";
import { cachedPublicClubRead } from "@/lib/public-club-cache";
import { createPublicClient } from "@/lib/supabase-server";
import { failOpen } from "@/lib/fail-open";
import { DEFAULT_CLUB_TIME_ZONE } from "@/lib/club-time";
import { readPublicClubTimeZone } from "@/lib/public-club-time-zone";
import { fetchTicketPage } from "@/lib/cinematic-ticket-pages-query";
import CinematicKnowBeforeYouGo from "@/components/cinematic/CinematicKnowBeforeYouGo";
import { loadKnowBeforeYouGoMatch } from "@/components/cinematic/know-before-you-go-match";

export default async function KnowBeforeYouGoPage({ params }: { params: Promise<{ slug: string }> }) {
  const club = await getClubContextBySlug((await params).slug);
  if (club.presentationTemplateKey !== "cinematic@2") notFound();
  const client = createPublicClient().schema("onzio");
  // The match box is fetched here so it is in the first paint; if this fails the page loads it in the browser instead.
  const [content, initialMatch] = await Promise.all([
    cachedPublicClubRead(club.id, ["ticket-page", "know-before-you-go"], () => fetchTicketPage(club.id, "know-before-you-go", client)),
    failOpen("time zone", () => readPublicClubTimeZone(club.id), DEFAULT_CLUB_TIME_ZONE)
      .then(timeZone => cachedPublicClubRead(club.id, ["know-before-you-go-match", timeZone], () => loadKnowBeforeYouGoMatch(club.id, timeZone, new Date(), client)))
      .catch((error: unknown) => { console.error("KnowBeforeYouGoPage:", error); return undefined; }),
  ]);
  return <CinematicKnowBeforeYouGo content={content} initialMatch={initialMatch} />;
}
