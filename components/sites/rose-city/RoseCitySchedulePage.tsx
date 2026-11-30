import CinematicSchedulePage from "@/components/cinematic/CinematicSchedulePage";
import type { getClubContextBySlug } from "@/lib/club-context";
import { readPublicClubTimeZone } from "@/lib/public-club-time-zone";
import { fetchActiveSeason, fetchSchedule } from "@/lib/queries";
import { cachedPublicClubRead } from "@/lib/public-club-cache";
import { createPublicClient } from "@/lib/supabase-server";

type Club = Awaited<ReturnType<typeof getClubContextBySlug>>;

/**
 * Rose City's Schedule, fetched on the server so the first paint is the real fixture list. The server clock travels
 * with the data so the "Next" fixture is the same on the server and in the browser.
 */
export default async function RoseCitySchedulePage({ club }: { club: Club }) {
  const nowIso = new Date().toISOString();
  const initial = await cachedPublicClubRead(club.id, ["rose-city-schedule"], async () => {
    const client = createPublicClient().schema("onzio");
    const [season, timeZone] = await Promise.all([fetchActiveSeason(club.id, client), readPublicClubTimeZone(club.id)]);
    const fixtures = season ? await fetchSchedule(season.id, club.id, client) : [];
    return { fixtures, seasonLabel: season?.label ?? "Current", timeZone };
  }).then((data) => ({ data, failed: false, nowIso })).catch((error) => {
    console.error("RoseCitySchedulePage:", error);
    return { data: null, failed: true, nowIso };
  });
  return <CinematicSchedulePage initial={initial} />;
}
