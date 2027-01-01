import { notFound, redirect } from "next/navigation";
import { codeSiteFor } from "@/lib/code-site";
import CinematicDestination from "@/components/cinematic/CinematicDestination";
import { readCinematicHomepageContent } from "@/lib/public-cinematic-reads";
import { cachedPublicClubRead } from "@/lib/public-club-cache";
import AcademyTryoutsPage from "@/components/sites/diverse-city/AcademyTryoutsPage";
import { getClubContext } from "@/lib/club-context";
import { clubToday, DEFAULT_CLUB_TIME_ZONE } from "@/lib/club-time";
import { failOpen } from "@/lib/fail-open";
import { readPublicClubTimeZone } from "@/lib/public-club-time-zone";
import {
  fetchContactProfile,
  fetchTryouts,
  fetchTryoutsPageContent,
} from "@/lib/queries";
import { loadLinkedSignupForms } from "@/lib/signup-public-service";
import { createPublicClient } from "@/lib/supabase-server";
import { renderableLink } from "@/lib/link-destination";

export default async function TenantTryoutsPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const club = await getClubContext({ slug: (await params).slug });
  if (club.presentationTemplateKey === "cinematic@2") {
    const content = await readCinematicHomepageContent(club.id);
    const destination = content.navigation.destinations.tryouts;
    const href = renderableLink(destination);
    if (href) redirect(href);
    return <CinematicDestination clubId={club.id} labelId="tryouts" />;
  }

  if (codeSiteFor(club) !== "diverse-city") notFound();
  const onzio = createPublicClient().schema("onzio");
  // A tryout closes the day after its date in the club's own time zone.
  const timeZone = await failOpen("time zone", () => readPublicClubTimeZone(club.id), DEFAULT_CLUB_TIME_ZONE);
  const today = clubToday(timeZone);
  const [tryouts, contactProfile, content] = await Promise.all([
    cachedPublicClubRead(club.id, ["tryouts", today], () => fetchTryouts(club.id, onzio, today, loadLinkedSignupForms)),
    cachedPublicClubRead(club.id, ["contact-profile"], () => fetchContactProfile(club.id, onzio)),
    cachedPublicClubRead(club.id, ["tryouts-page-content"], () => fetchTryoutsPageContent(club.id, onzio)),
  ]);
  return (
    <AcademyTryoutsPage
      tryouts={tryouts}
      clubName={club.name}
      contactEmail={contactProfile?.publicEmail ?? ""}
      content={content}
      timeZone={timeZone}
    />
  );
}
