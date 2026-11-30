import { notFound } from "next/navigation";
import { getClubContextBySlug } from "@/lib/club-context";
import { createPublicClient } from "@/lib/supabase-server";
import { cachedPublicClubRead } from "@/lib/public-club-cache";
import { fetchNewsArticles } from "@/lib/cinematic-news-query";
import { CinematicNewsList } from "@/components/cinematic/CinematicNews";
import { newsPartnerSponsors } from "@/lib/cinematic-news-partners";

export default async function NewsPage({ params }: { params: Promise<{ slug: string }> }) {
  const club = await getClubContextBySlug((await params).slug);
  if (club.presentationTemplateKey !== "cinematic@2") notFound();
  const db = createPublicClient().schema("onzio");
  const [articles, sponsors] = await Promise.all([
    cachedPublicClubRead(club.id, ["news-articles"], () => fetchNewsArticles(club.id, db)),
    cachedPublicClubRead(club.id, ["news-partner-sponsors"], () => newsPartnerSponsors(club.id, db)),
  ]);
  return <CinematicNewsList articles={articles} sponsors={sponsors} />;
}
