import CinematicHomeDynamic from "@/components/cinematic/CinematicHomeDynamic";
import { loadCinematicHomeData } from "@/components/cinematic/cinematic-home-data";
import type { ClubContext } from "@/lib/club-context";
import type { DBHomepageHeroContent } from "@/lib/db-types";
import { cachedPublicClubRead } from "@/lib/public-club-cache";
import { createPublicClient } from "@/lib/supabase-server";

/**
 * Rose City's home, rendered on the server so first paint is complete: every read uses the request client, so
 * no loading line or late swap follows hydration. Client previews (the admin editor) render CinematicHome
 * directly through HomePageClient and keep their client-side loading.
 */
export default async function RoseCityHomePage({ club, initialHeroContent }: { club: ClubContext; initialHeroContent: DBHomepageHeroContent | null }) {
  const initialData = await cachedPublicClubRead(club.id, ["cinematic-home-data"], () =>
    loadCinematicHomeData(club.id, createPublicClient().schema("onzio")),
  );
  return <CinematicHomeDynamic initialHeroContent={initialHeroContent} initialData={initialData} />;
}
