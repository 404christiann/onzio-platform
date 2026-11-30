import { notFound, redirect } from "next/navigation";
import CinematicDestination from "@/components/cinematic/CinematicDestination";
import { getClubContextBySlug } from "@/lib/club-context";
import { readCinematicHomepageContent } from "@/lib/public-cinematic-reads";
import { renderableLink } from "@/lib/link-destination";

export default async function NationalAnthemRequestPage({ params }: { params: Promise<{ slug: string }> }) {
  const club = await getClubContextBySlug((await params).slug);
  if (club.presentationTemplateKey !== "cinematic@2") notFound();
  const content = await readCinematicHomepageContent(club.id);
  const destination = content.navigation.destinations.nationalAnthem;
  const href = renderableLink(destination);
  if (href) redirect(href);
  return <CinematicDestination clubId={club.id} labelId="national-anthem" />;
}
