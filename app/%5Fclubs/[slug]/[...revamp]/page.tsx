import CinematicDestination from "@/components/cinematic/CinematicDestination";
import { uncachedNotFound } from "@/lib/uncached-not-found";
import { getClubContextBySlug } from "@/lib/club-context";
import { cinematicPlaceholderLabelId } from "@/lib/cinematic-routes";

export async function generateStaticParams() {
  return [];
}

export default async function HomepageDestination({ params }: { params: Promise<{ slug: string; revamp: string[] }> }) {
  const { slug, revamp } = await params;
  const club = await getClubContextBySlug(slug);
  const id = cinematicPlaceholderLabelId(club.presentationTemplateKey, `/${revamp.join("/")}`);
  if (!id) uncachedNotFound();
  return <CinematicDestination clubId={club.id} labelId={id} />;
}
