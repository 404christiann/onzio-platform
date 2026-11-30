import CinematicSchedulePage from "@/components/cinematic/CinematicSchedulePage";
import type { getClubContextBySlug } from "@/lib/club-context";
import { failOpen } from "@/lib/fail-open";
import { DEFAULT_CLUB_TIME_ZONE } from "@/lib/club-time";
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
  // The strict zone loader fails open to the layout's fallback (Los Angeles) at this call site, outside the cache, so a
  // zone failure renders the schedule normally. Both reads settle together so neither can become an unhandled
  // rejection. The schedule data loader stays strict: only a schedule-data failure renders the failed UI.
  const [timeZone, scheduleResult] = await Promise.all([
    failOpen("time zone", () => readPublicClubTimeZone(club.id), DEFAULT_CLUB_TIME_ZONE),
    cachedPublicClubRead(club.id, ["rose-city-schedule"], async () => {
      const client = createPublicClient().schema("onzio");
      const season = await fetchActiveSeason(club.id, client);
      const fixtures = season ? await fetchSchedule(season.id, club.id, client) : [];
      return { fixtures, seasonLabel: season?.label ?? "Current" };
    }).then(
      (value) => ({ ok: true as const, value }),
      (reason: unknown) => ({ ok: false as const, reason }),
    ),
  ]);
  let initial;
  if (!scheduleResult.ok) {
    console.error("RoseCitySchedulePage:", scheduleResult.reason);
    initial = { data: null, failed: true, nowIso };
  } else {
    initial = { data: { ...scheduleResult.value, timeZone }, failed: false, nowIso };
  }
  return <CinematicSchedulePage initial={initial} />;
}
