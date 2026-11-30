import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const maybeSingle = vi.fn();
const stored = vi.hoisted(() => new Map<string, unknown>());
vi.mock("next/cache", () => ({
  // Saves a resolved loader value only; a throw propagates and nothing is stored.
  unstable_cache: (load: () => Promise<unknown>, keyParts: string[]) => async () => {
    const key = JSON.stringify(keyParts);
    if (!stored.has(key)) stored.set(key, await load());
    return stored.get(key);
  },
  revalidateTag: () => undefined,
}));
vi.mock("@/lib/supabase-server", () => ({
  createPublicClient: () => ({
    schema: () => ({ from: () => ({ select: () => ({ eq: () => ({ maybeSingle }) }) }) }),
  }),
}));

const { readPublicClubTimeZone } = await import("../public-club-time-zone");

beforeEach(() => stored.clear());
afterEach(() => {
  maybeSingle.mockReset();
  vi.useRealTimers();
});

describe("readPublicClubTimeZone throws on a failed read", () => {
  it("returns the club's zone", async () => {
    maybeSingle.mockResolvedValue({ data: { time_zone: "America/Chicago" }, error: null });
    await expect(readPublicClubTimeZone("club")).resolves.toBe("America/Chicago");
  });

  it("returns a legitimately configured Los Angeles zone, and caches it", async () => {
    maybeSingle.mockResolvedValue({ data: { time_zone: "America/Los_Angeles" }, error: null });
    await expect(readPublicClubTimeZone("club")).resolves.toBe("America/Los_Angeles");
    expect([...stored.values()]).toEqual(["America/Los_Angeles"]);
  });

  it.each([
    ["the query errors", () => maybeSingle.mockResolvedValue({ data: null, error: { code: "42703" } })],
    ["the row is missing", () => maybeSingle.mockResolvedValue({ data: null, error: null })],
    ["the client throws", () => maybeSingle.mockRejectedValue(new Error("network down"))],
  ])("rejects, and stores nothing, when %s", async (_label, arrange) => {
    arrange();
    await expect(readPublicClubTimeZone("club")).rejects.toThrow();
    expect(stored.size).toBe(0);
  });

  it("rejects, and stores nothing, when the read outlasts its budget", async () => {
    vi.useFakeTimers();
    maybeSingle.mockReturnValue(new Promise(() => undefined));
    const pending = readPublicClubTimeZone("club");
    const assertion = expect(pending).rejects.toThrow("timed out");
    await vi.advanceTimersByTimeAsync(1_500);
    await assertion;
    expect(stored.size).toBe(0);
  });
});
