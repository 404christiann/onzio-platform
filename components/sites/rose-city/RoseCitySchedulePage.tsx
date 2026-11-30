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
  // The time zone is read outside the schedule cache and settled alongside it, so neither promise can become an
  // unhandled rejection. readPublicClubTimeZone throws on failure; that is rethrown here (never rendered as "schedule
  // failed" or baked in as a fallback zone), so Next keeps the last good page. Only the schedule read itself may
  // render the failed UI.
  const [zoneResult, scheduleResult] = await Promise.allSettled([
    readPublicClubTimeZone(club.id),
    cachedPublicClubRead(club.id, ["rose-city-schedule"], async () => {
      const client = createPublicClient().schema("onzio");
      const season = await fetchActiveSeason(club.id, client);
      const fixtures = season ? await fetchSchedule(season.id, club.id, client) : [];
      return { fixtures, seasonLabel: season?.label ?? "Current" };
    }),
  ]);
  if (zoneResult.status === "rejected") throw zoneResult.reason;
  let initial;
  if (scheduleResult.status === "rejected") {
    console.error("RoseCitySchedulePage:", scheduleResult.reason);
    initial = { data: null, failed: true, nowIso };
  } else {
    initial = { data: { ...scheduleResult.value, timeZone: zoneResult.value }, failed: false, nowIso };
  }
  return <CinematicSchedulePage initial={initial} />;
}
