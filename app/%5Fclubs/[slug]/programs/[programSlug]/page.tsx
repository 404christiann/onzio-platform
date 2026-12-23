import { notFound } from "next/navigation";
import { PROGRAM_SLUG_PATTERN } from "@/lib/public-tenant-paths";
import { codeSiteFor } from "@/lib/code-site";
import AcademyProgramDetailPage from "@/components/sites/diverse-city/AcademyProgramDetailPage";
import { getClubContext } from "@/lib/club-context";
import { fetchProgramBySlug, fetchPrograms } from "@/lib/queries";
import { loadLinkedSignupForms } from "@/lib/signup-public-service";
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
  if (!PROGRAM_SLUG.test(programSlug)) notFound();
  const club = await getClubContext({ slug });
  if (codeSiteFor(club) !== "diverse-city") notFound();
  const onzio = createPublicClient().schema("onzio");
  // The sibling list feeds the mockup-parity "Explore other programs."
  // button row.
  const [program, programs] = await Promise.all([
    cachedPublicClubRead(club.id, ["program", programSlug], () => fetchProgramBySlug(club.id, programSlug, onzio, loadLinkedSignupForms)),
    cachedPublicClubRead(club.id, ["programs"], () => fetchPrograms(club.id, onzio)),
  ]);
  if (!program) notFound();
  const otherPrograms = programs.filter(
    (candidate) => candidate.slug !== programSlug,
  );
  return (
    <AcademyProgramDetailPage program={program} otherPrograms={otherPrograms} />
  );
}
