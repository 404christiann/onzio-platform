import { fetchCinematicHomepageContent } from "@/lib/cinematic-homepage-content";
import { cachedPublicClubRead } from "@/lib/public-club-cache";
import { createPublicClient } from "@/lib/supabase-server";

// Cached public read shared by the layout and every cinematic destination page, so one tagged
// Data Cache entry serves them all. Anon client only; see lib/public-club-cache.ts.
export function readCinematicHomepageContent(clubId: string) {
  return cachedPublicClubRead(clubId, ["cinematic-homepage-content"], () =>
    fetchCinematicHomepageContent(clubId, createPublicClient().schema("onzio")),
  );
}
