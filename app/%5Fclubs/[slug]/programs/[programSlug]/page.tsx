import { uncachedNotFound } from "@/lib/uncached-not-found";
import { PROGRAM_SLUG_PATTERN } from "@/lib/public-tenant-paths";
import { codeSiteFor } from "@/lib/code-site";
import AcademyProgramDetailPage from "@/components/sites/diverse-city/AcademyProgramDetailPage";
import { getClubContextBySlug } from "@/lib/club-context";
import { fetchProgramBySlug, fetchPrograms } from "@/lib/queries";
import { createPublicClient } from "@/lib/supabase-server";
import { cachedPublicClubRead } from "@/lib/public-club-cache";

const PROGRAM_SLUG = new RegExp(`^${PROGRAM_SLUG_PATTERN}$`);

export async function generateStaticParams() {
  return [];
}

export default async function TenantProgramDetailPage({
  params,
}: {
  params: Promise<{ slug: string; programSlug: string }>;
}) {
  const { slug, programSlug } = await params;
  // Shape first, before any database lookup.
  if (!PROGRAM_SLUG.test(programSlug)) uncachedNotFound();
  const club = await getClubContextBySlug(slug);
  if (codeSiteFor(club) !== "diverse-city") uncachedNotFound();
  const onzio = createPublicClient().schema("onzio");
  // The sibling list feeds the mockup-parity "Explore other programs."
  // button row.
  const [program, programs] = await Promise.all([
    cachedPublicClubRead(club.id, ["program", programSlug], () => fetchProgramBySlug(club.id, programSlug, onzio)),
    cachedPublicClubRead(club.id, ["programs"], () => fetchPrograms(club.id, onzio)),
  ]);
  if (!program) uncachedNotFound();
  const otherPrograms = programs.filter(
    (candidate) => candidate.slug !== programSlug,
  );
  return (
    <AcademyProgramDetailPage program={program} otherPrograms={otherPrograms} />
  );
}
