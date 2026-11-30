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
  // The time zone is read outside the schedule cache: its own cache throws on failure and falls back to the
  // default outside it, so a fallback must never be written into the rose-city-schedule entry.
  const timeZonePromise = readPublicClubTimeZone(club.id);
  const initial = await cachedPublicClubRead(club.id, ["rose-city-schedule"], async () => {
    const client = createPublicClient().schema("onzio");
    const season = await fetchActiveSeason(club.id, client);
    const fixtures = season ? await fetchSchedule(season.id, club.id, client) : [];
    return { fixtures, seasonLabel: season?.label ?? "Current" };
  }).then(async (cached) => ({ data: { ...cached, timeZone: await timeZonePromise }, failed: false, nowIso })).catch((error) => {
    console.error("RoseCitySchedulePage:", error);
    return { data: null, failed: true, nowIso };
  });
  return <CinematicSchedulePage initial={initial} />;
}
