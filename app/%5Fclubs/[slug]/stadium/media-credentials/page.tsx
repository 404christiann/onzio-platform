import { notFound, redirect } from "next/navigation";
import CinematicDestination from "@/components/cinematic/CinematicDestination";
import { getClubContextBySlug } from "@/lib/club-context";
import { readCinematicHomepageContent } from "@/lib/public-cinematic-reads";
import { renderableLink } from "@/lib/link-destination";

export default async function MediaCredentialsPage({ params }: { params: Promise<{ slug: string }> }) {
  const club = await getClubContextBySlug((await params).slug);
  if (club.presentationTemplateKey !== "cinematic@2") notFound();
  const content = await readCinematicHomepageContent(club.id);
  const destination = content.navigation.destinations.mediaCredentials;
  const href = renderableLink(destination);
  if (href) redirect(href);
  return <CinematicDestination clubId={club.id} labelId="media-credentials" />;
}
