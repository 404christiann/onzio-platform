import { describe, expect, it, vi } from "vitest";
import { loadAdminDashboardData } from "@/lib/admin-dashboard-data";

type TableResult = { data?: unknown; error?: { message: string } | null; count?: number | null } | "reject";
type QueryState = { table: string; eq: Array<[string, unknown]> };

// A recording stand-in for the Supabase client. Each table handler receives
// the accumulated query state and returns that query's result.
function fakeClient(handlers: Record<string, (state: QueryState) => TableResult>) {
  const queries: QueryState[] = [];
  const build = (table: string) => {
    const state: QueryState = { table, eq: [] };
    queries.push(state);
    const settle = () => {
      const result = handlers[table]?.(state) ?? { data: [], error: null, count: 0 };
      return result === "reject"
        ? Promise.reject(new Error(`${table} exploded`))
        : Promise.resolve({ data: [], error: null, ...result });
    };
    const chain: Record<string, unknown> = new Proxy(
      {},
      {
        get(_target, property) {
          if (property === "then") {
            return (resolve: (value: unknown) => void, reject: (reason: unknown) => void) =>
              settle().then(resolve, reject);
          }
          if (property === "maybeSingle") return () => settle();
          if (property === "eq") {
            return (column: string, value: unknown) => {
              state.eq.push([column, value]);
              return chain;
            };
          }
          return () => chain;
        },
      },
    );
    return chain;
  };
  return { client: { schema: () => ({ from: build }) } as never, queries };
}

function healthyHandlers(): Record<string, (state: QueryState) => TableResult> {
  return {
    seasons: () => ({ data: { id: "season-1", label: "2026" } }),
    players: () => ({ count: 12 }),
    staff: () => ({ count: 3 }),
    matches: () => ({
      data: [
        { id: "m1", date: "2026-03-20", time: "10:00:00", opponent: "Rivals", home: true, venue: "Main Field" },
        { id: "m0", date: "2026-03-01", time: "10:00:00", opponent: "Past", home: false, venue: "" },
      ],
    }),
    tryouts: () => ({
      data: [
        { id: "t1", event_date: "2026-03-18", headline: "Open Tryout", location: "Gym" },
        { id: "t2", event_date: null, headline: "Undated", location: "" },
      ],
    }),
  };
}

describe("loadAdminDashboardData sections (CL26 contract)", () => {
  const run = async (handlers: Record<string, (state: QueryState) => TableResult>) => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-03-15T18:00:00Z"));
    try {
      const { client, queries } = fakeClient(handlers);
      const data = await loadAdminDashboardData(client, "club-1", "America/Chicago");
      return { data, queries };
    } finally {
      vi.useRealTimers();
    }
  };

  it("returns real tenant-scoped values and scopes every query to the club", async () => {
    const { data, queries } = await run(healthyHandlers());
    expect(data.players).toEqual({ status: "ready", data: 12 });
    expect(data.staff).toEqual({ status: "ready", data: 3 });
    expect(data.seasonMatches).toEqual({ status: "ready", data: 2 });
    expect(data.activeSeasonLabel).toBe("2026");
    expect(queries.map((query) => query.table).sort()).toEqual(
      ["matches", "players", "seasons", "staff", "tryouts"].sort(),
    );
    for (const query of queries) expect(query.eq).toContainEqual(["club_id", "club-1"]);
  });

  it("combines only current/future fixtures with dated tryouts in date order", async () => {
    const { data } = await run(healthyHandlers());
    expect(data.events.status).toBe("ready");
    if (data.events.status !== "ready") return;
    expect(data.events.data.map((event) => event.id)).toEqual(["tryout-t1", "fixture-m1"]);
  });

  it("returns genuine zeroes for empty tenants, never errors", async () => {
    const { data } = await run({
      seasons: () => ({ data: null }),
      players: () => ({ count: 0 }),
      staff: () => ({ count: 0 }),
      tryouts: () => ({ data: [] }),
    });
    expect(data.players).toEqual({ status: "ready", data: 0 });
    expect(data.seasonMatches).toEqual({ status: "ready", data: 0 });
    expect(data.events).toEqual({ status: "ready", data: [] });
    expect(data.activeSeasonLabel).toBeNull();
  });

  it("marks a failed count query unavailable instead of a false zero", async () => {
    const { data } = await run({
      ...healthyHandlers(),
      players: () => ({ count: null, error: { message: "boom" } }),
      staff: () => "reject",
    });
    expect(data.players.status).toBe("error");
    expect(data.staff.status).toBe("error");
    expect(data.seasonMatches.status).toBe("ready");
  });

  it("treats a missing count without an error as unavailable, not zero", async () => {
    const { data } = await run({ ...healthyHandlers(), players: () => ({ count: null }) });
    expect(data.players.status).toBe("error");
  });

  it("fails season-dependent sections when the active season lookup fails", async () => {
    const { data } = await run({ ...healthyHandlers(), seasons: () => "reject" });
    expect(data.seasonMatches.status).toBe("error");
    expect(data.events.status).toBe("error");
    expect(data.activeSeasonLabel).toBeNull();
    expect(data.players.status).toBe("ready");
  });

  it("fails events when either matches or tryouts cannot load", async () => {
    const matchesDown = await run({ ...healthyHandlers(), matches: () => ({ data: null, error: { message: "x" } }) });
    expect(matchesDown.data.seasonMatches.status).toBe("error");
    expect(matchesDown.data.events.status).toBe("error");
    const tryoutsDown = await run({ ...healthyHandlers(), tryouts: () => ({ data: null, error: { message: "x" } }) });
    expect(tryoutsDown.data.seasonMatches.status).toBe("ready");
    expect(tryoutsDown.data.events.status).toBe("error");
  });
});

describe("loadAdminDashboardData uses the club's today (ADMIN-RE-03)", () => {
  // A chainable stand-in for the Supabase client: every builder call returns the
  // chain, awaiting it gives an empty result, and gte() calls are recorded.
  function recordingClient() {
    const gteCalls: Array<[string, unknown]> = [];
    const empty = { data: [], error: null, count: 0 };
    const chain: Record<string, unknown> = new Proxy(
      {},
      {
        get(_target, property) {
          if (property === "then") return (resolve: (value: unknown) => void) => resolve(empty);
          if (property === "maybeSingle" || property === "single") {
            return () => Promise.resolve({ data: null, error: null });
          }
          if (property === "gte") {
            return (column: string, value: unknown) => {
              gteCalls.push([column, value]);
              return chain;
            };
          }
          return () => chain;
        },
      },
    );
    return { client: { schema: () => chain }, gteCalls };
  }

  it.each([
    // 2026-03-15 06:30 UTC: already the 15th in Chicago, still the 14th in Los Angeles.
    ["America/Chicago", "2026-03-15"],
    ["America/Los_Angeles", "2026-03-14"],
  ])("in %s, upcoming events start from %s", async (timeZone, expected) => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-03-15T06:30:00Z"));
    try {
      const { client, gteCalls } = recordingClient();
      await loadAdminDashboardData(client as never, "club-id", timeZone);
      expect(gteCalls).toContainEqual(["event_date", expected]);
    } finally {
      vi.useRealTimers();
    }
  });
});
