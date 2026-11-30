import { notFound } from "next/navigation";
import { getClubContextBySlug } from "@/lib/club-context";
import { createPublicClient } from "@/lib/supabase-server";
import { cachedPublicClubRead } from "@/lib/public-club-cache";
import { failOpen } from "@/lib/fail-open";
import { DEFAULT_CLUB_TIME_ZONE } from "@/lib/club-time";
import { readPublicClubTimeZone } from "@/lib/public-club-time-zone";
import { isNewsSlug } from "@/lib/cinematic-news";
import { fetchNewsArticle } from "@/lib/cinematic-news-query";
import { CinematicNewsArticle } from "@/components/cinematic/CinematicNews";
import CinematicInjuryReport from "@/components/cinematic/CinematicInjuryReport";
import CinematicNewsPartners from "@/components/cinematic/CinematicNewsPartners";
import { fetchInjuryReport } from "@/lib/cinematic-injury-report-query";
import { newsPartnerSponsors } from "@/lib/cinematic-news-partners";

export async function generateStaticParams() {
  return [];
}

export default async function NewsArticlePage({ params }: { params: Promise<{ slug: string; articleSlug: string }> }) {
  const { slug, articleSlug } = await params;
  // Shape first, before any database lookup ("injury-report" is reserved and handled below).
  if (articleSlug !== "injury-report" && !isNewsSlug(articleSlug)) notFound();
  const club = await getClubContextBySlug(slug);
  if (club.presentationTemplateKey !== "cinematic@2") notFound();
  const db = createPublicClient().schema("onzio");
  // "injury-report" is reserved from News addresses for Sam's Injury Report page (RC2027-INJURY-REPORT).
  if (articleSlug === "injury-report") {
    const [report, sponsors] = await Promise.all([
      cachedPublicClubRead(club.id, ["injury-report"], () => fetchInjuryReport(club.id, db)),
      cachedPublicClubRead(club.id, ["news-partner-sponsors"], () => newsPartnerSponsors(club.id, db)),
    ]);
    return <><CinematicInjuryReport report={report} /><CinematicNewsPartners initialSponsors={sponsors} /></>;
  }
  const [article, timeZone, sponsors] = await Promise.all([
    cachedPublicClubRead(club.id, ["news-article", articleSlug], () => fetchNewsArticle(club.id, articleSlug, db)),
    failOpen("time zone", () => readPublicClubTimeZone(club.id), DEFAULT_CLUB_TIME_ZONE),
    cachedPublicClubRead(club.id, ["news-partner-sponsors"], () => newsPartnerSponsors(club.id, db)),
  ]);
  if (!article) notFound();
  return <CinematicNewsArticle article={article} timeZone={timeZone} sponsors={sponsors} />;
}
