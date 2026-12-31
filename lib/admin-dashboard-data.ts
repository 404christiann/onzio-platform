import type { SupabaseClient } from "@supabase/supabase-js";
import { clubToday, DEFAULT_CLUB_TIME_ZONE } from "@/lib/club-time";

export type DashboardEvent = {
  id: string;
  kind: "fixture" | "tryout";
  date: string;
  time: string | null;
  title: string;
  detail: string;
};

export type DashboardSection<T> =
  | { status: "ready"; data: T }
  | { status: "error"; message: string };

export type AdminDashboardData = {
  activeSeasonLabel: string | null;
  players: DashboardSection<number>;
  staff: DashboardSection<number>;
  seasonMatches: DashboardSection<number>;
  events: DashboardSection<DashboardEvent[]>;
};

function ready<T>(data: T): DashboardSection<T> {
  return { status: "ready", data };
}

function failed<T>(message: string): DashboardSection<T> {
  return { status: "error", message };
}

export async function loadAdminDashboardData(
  supabase: SupabaseClient,
  clubId: string,
  timeZone: string = DEFAULT_CLUB_TIME_ZONE,
): Promise<AdminDashboardData> {
  const onzio = supabase.schema("onzio");
  // ADMIN-RE-03: "today" is the club's own calendar date (decision 0014). The
  // server's local date put tonight's Chicago games on the wrong side of
  // midnight on a UTC server, and UTC dropped them hours early.
  const today = clubToday(timeZone);

  const activeSeasonPromise = onzio
    .from("seasons")
    .select("id,label")
    .eq("club_id", clubId)
    .eq("active", true)
    .maybeSingle();
  const playersPromise = onzio
    .from("players")
    .select("id", { count: "exact", head: true })
    .eq("club_id", clubId)
    .eq("active", true);
  const staffPromise = onzio
    .from("staff")
    .select("id", { count: "exact", head: true })
    .eq("club_id", clubId)
    .eq("active", true);
  const tryoutsPromise = onzio
    .from("tryouts")
    .select("id,event_date,headline,location,status,sort_order")
    .eq("club_id", clubId)
    .in("status", ["upcoming", "open"])
    .eq("hidden", false)
    .gte("event_date", today)
    .order("event_date", { ascending: true })
    .order("sort_order", { ascending: true });

  const [
    activeSeasonSettled,
    playersResult,
    staffResult,
    tryoutsResult,
  ] = await Promise.allSettled([
    activeSeasonPromise,
    playersPromise,
    staffPromise,
    tryoutsPromise,
  ]);

  const activeSeasonResult: { data: unknown; error: { message: string } | null } =
    activeSeasonSettled.status === "fulfilled"
      ? {
          data: activeSeasonSettled.value.data,
          error: activeSeasonSettled.value.error,
        }
      : {
          data: null,
          error: {
            message:
              activeSeasonSettled.reason instanceof Error
                ? activeSeasonSettled.reason.message
                : "Failed to load active season",
          },
        };
  const activeSeason = activeSeasonResult.error
    ? null
    : (activeSeasonResult.data as { id: string; label: string } | null);

  // Only the matches query genuinely depends on activeSeason's resolved value,
  // so it is built and awaited after the season lookup, not before the other
  // independent queries that were already fired above in parallel.
  const [matchesResult] = await Promise.allSettled([
    activeSeason
      ? onzio
          .from("matches")
          .select("id,date,time,opponent,home,venue")
          .eq("club_id", clubId)
          .eq("season_id", activeSeason.id)
          .order("date", { ascending: true })
          .order("time", { ascending: true })
      : Promise.resolve({ data: [], count: 0, error: null }),
  ]);

  const countSection = (
    result: PromiseSettledResult<{ count: number | null; error: { message: string } | null }>,
    label: string,
  ): DashboardSection<number> => {
    if (result.status === "rejected" || result.value.error) {
      return failed(`Could not load ${label}.`);
    }
    // A null count with no error is an unknown, never a zero.
    if (result.value.count === null) return failed(`Could not load ${label}.`);
    return ready(result.value.count);
  };

  const players = countSection(playersResult, "active players");
  const staff = countSection(staffResult, "active staff");

  let seasonMatches: DashboardSection<number>;
  let events: DashboardSection<DashboardEvent[]>;
  if (matchesResult.status === "rejected" || matchesResult.value.error) {
    seasonMatches = failed("Could not load season matches.");
    events = failed("Could not load upcoming fixtures.");
  } else {
    const matches = (matchesResult.value.data ?? []) as Array<{
      id: string;
      date: string;
      time: string;
      opponent: string;
      home: boolean;
      venue: string;
    }>;
    seasonMatches = ready(matches.length);
    const fixtures = matches
      .filter((match) => match.date >= today)
      .map<DashboardEvent>((match) => ({
        id: `fixture-${match.id}`,
        kind: "fixture",
        date: match.date,
        time: match.time,
        title: `${match.home ? "vs" : "at"} ${match.opponent}`,
        detail: match.venue || (match.home ? "Home" : "Away"),
      }));

    if (tryoutsResult.status === "rejected" || tryoutsResult.value.error) {
      events = failed("Could not load upcoming fixtures and events.");
    } else {
      const tryouts = (tryoutsResult.value.data ?? []) as Array<{
        id: string;
        event_date: string | null;
        headline: string;
        location: string;
      }>;
      events = ready(
        [
          ...fixtures,
          ...tryouts
            .filter((tryout) => Boolean(tryout.event_date))
            .map<DashboardEvent>((tryout) => ({
              id: `tryout-${tryout.id}`,
              kind: "tryout",
              date: tryout.event_date!,
              time: null,
              title: tryout.headline,
              detail: tryout.location || "Location to be announced",
            })),
        ]
          .sort(
            (left, right) =>
              `${left.date}T${left.time ?? "23:59"}`.localeCompare(
                `${right.date}T${right.time ?? "23:59"}`,
              ) || left.id.localeCompare(right.id),
          )
          .slice(0, 8),
      );
    }
  }

  return {
    activeSeasonLabel: activeSeason?.label ?? null,
    players,
    staff,
    seasonMatches: activeSeasonResult.error
      ? failed("Could not load the active season.")
      : seasonMatches,
    events: activeSeasonResult.error
      ? failed("Could not load upcoming fixtures and events.")
      : events,
  };
}
