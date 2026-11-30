import AcademyAboutPage from "@/components/sites/diverse-city/AcademyAboutPage";
import CinematicAbout from "@/components/cinematic/CinematicAbout";
import ClubhouseAboutPage from "@/components/ClubhouseAboutPage";
import { EMPTY_ABOUT_PAGE_CONTENT } from "@/lib/about-content";
import { getClubContextBySlug } from "@/lib/club-context";
import { fetchAboutClubContent, fetchSiteSponsorLogos } from "@/lib/queries";
import { cachedPublicClubRead } from "@/lib/public-club-cache";
import { createPublicClient } from "@/lib/supabase-server";

export default async function TenantAboutPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const club = await getClubContextBySlug((await params).slug);
  const onzio = createPublicClient().schema("onzio");
  const content = await cachedPublicClubRead(club.id, ["about-club-content"], () => fetchAboutClubContent(club.id, onzio)).catch((error) => {
    console.error("TenantAboutPage:", error);
    return { about: EMPTY_ABOUT_PAGE_CONTENT };
  });
  if (club.presentationTemplateKey === "cinematic@2") {
    return <CinematicAbout content={content.about} />;
  }
  if (club.presentationTemplateKey === "clubhouse@1") {
    const sponsors = await cachedPublicClubRead(club.id, ["sponsor-logos", "carousel"], () => fetchSiteSponsorLogos("carousel", club.id));
    return <ClubhouseAboutPage content={content.about} sponsors={sponsors} />;
  }
  return <AcademyAboutPage content={content.about} />;
}
