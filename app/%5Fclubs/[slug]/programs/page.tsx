import { notFound } from "next/navigation";
import { codeSiteFor } from "@/lib/code-site";
import AcademyProgramsPage from "@/components/sites/diverse-city/AcademyProgramsPage";
import { getClubContextBySlug } from "@/lib/club-context";
import { fetchPrograms, fetchProgramsPageContent } from "@/lib/queries";
import { createPublicClient } from "@/lib/supabase-server";
import { cachedPublicClubRead } from "@/lib/public-club-cache";

export default async function TenantProgramsPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const club = await getClubContextBySlug((await params).slug);
  if (codeSiteFor(club) !== "diverse-city") notFound();
  const onzio = createPublicClient().schema("onzio");
  const [programs, content] = await Promise.all([
    cachedPublicClubRead(club.id, ["programs"], () => fetchPrograms(club.id, onzio)),
    cachedPublicClubRead(club.id, ["programs-page-content", club.name], () => fetchProgramsPageContent(club.id, club.name, onzio)),
  ]);
  return (
    <AcademyProgramsPage
      programs={programs}
      clubName={club.name}
      content={content}
    />
  );
}
