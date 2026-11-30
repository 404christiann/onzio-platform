import HomePageClient from "@/components/HomePageClient";
import { getClubContextBySlug } from "@/lib/club-context";
import { siteHomePageFor } from "@/lib/site-public-pages/home";
import { fetchHomepageHeroContent } from "@/lib/queries";
import { createPublicClient } from "@/lib/supabase-server";
import { cachedPublicClubRead } from "@/lib/public-club-cache";

// Resolves the homepage hero server-side (same pattern as
// app/%5Fclubs/[slug]/club/about/page.tsx) so the first paint already shows
// this tenant's own copy. Previously this file re-exported the client
// homepage, whose Hero initialized from the hardcoded Rose City default and
// only swapped in the real club's content after a client-side fetch — every
// other club's homepage briefly flashed "Rose City FC" / "Team Store" /
// "Meet the Squad" on load (reported by Diverse City FC).
export default async function TenantHomePage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const club = await getClubContextBySlug((await params).slug);
  const onzio = createPublicClient().schema("onzio");
  const heroContent = await cachedPublicClubRead(club.id, ["homepage-hero"], () => fetchHomepageHeroContent(club.id, onzio)).catch(
    (error: unknown) => {
      console.error("TenantHomePage hero:", error);
      return null;
    },
  );
  // A site package may supply its own server-rendered home (Rose City: complete on first paint).
  const SitePage = siteHomePageFor(club);
  if (SitePage) return <SitePage club={club} initialHeroContent={heroContent} />;
  // The optional story is loaded by DevelopingNextGeneration in its own
  // section. A stalled story read must not hold the first homepage response.
  return <HomePageClient initialHeroContent={heroContent} />;
}
