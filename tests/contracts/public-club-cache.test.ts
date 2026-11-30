import { beforeEach, describe, expect, it, vi } from "vitest";

// A fake Data Cache: keyed by the unstable_cache key parts, so isolation between clubs is what the
// key (not the loader) provides. Overrides the passthrough mock in vitest.setup.ts.
type CacheOptions = { tags: string[]; revalidate: number };
// Plain functions (not vi.fn): vitest.setup.ts runs vi.resetAllMocks() before each test.
const { store, calls, revalidated, unstable_cache, revalidateTag } = vi.hoisted(() => {
  const store = new Map<string, unknown>();
  const calls: { keyParts: string[]; options: CacheOptions }[] = [];
  const revalidated: string[] = [];
  return {
    store,
    calls,
    revalidated,
    unstable_cache: (load: () => Promise<unknown>, keyParts: string[], options: CacheOptions) => {
      calls.push({ keyParts, options });
      return async () => {
        const key = JSON.stringify(keyParts);
        if (!store.has(key)) store.set(key, await load());
        return store.get(key);
      };
    },
    revalidateTag: (tag: string) => void revalidated.push(tag),
  };
});
vi.mock("next/cache", () => ({ unstable_cache, revalidateTag }));

const { cachedPublicClubRead, PUBLIC_CLUB_REVALIDATE_SECONDS } = await import("@/lib/public-club-cache");
const { clubCacheTag, revalidateClub } = await import("@/lib/revalidate-club");

const CLUB_A = "11111111-1111-4111-8111-111111111111";
const CLUB_B = "22222222-2222-4222-8222-222222222222";

// failContract puts the code on .code and a human message on .message, so assert the code.
function thrownCode(fn: () => unknown) {
  try {
    fn();
  } catch (error) {
    return (error as { code?: string }).code;
  }
  return undefined;
}

beforeEach(() => {
  store.clear();
  calls.length = 0;
  revalidated.length = 0;
});

describe("revalidate-club", () => {
  it("clubCacheTag is club:<id> and nothing else", () => {
    expect(clubCacheTag(CLUB_A)).toBe(`club:${CLUB_A}`);
  });

  it("revalidateClub invalidates exactly the club tag", () => {
    revalidateClub(CLUB_A);
    expect(revalidated).toEqual([`club:${CLUB_A}`]);
  });

  it.each(["", "   ", " padded ", undefined, null, 42, {}])("rejects a junk club id (%j) without calling revalidateTag", (junk) => {
    expect(() => revalidateClub(junk as never)).toThrow();
    expect(thrownCode(() => revalidateClub(junk as never))).toBe("INVALID_CLUB_ID");
    expect(() => clubCacheTag(junk as never)).toThrow();
    expect(thrownCode(() => clubCacheTag(junk as never))).toBe("INVALID_CLUB_ID");
    expect(revalidated).toEqual([]);
  });
});

describe("cachedPublicClubRead", () => {
  it("keys on the club id plus the key parts, tags only club:<id>, and revalidates every 300s", async () => {
    await cachedPublicClubRead(CLUB_A, ["news", "latest"], async () => "x");
    expect(calls).toHaveLength(1);
    expect(calls[0].keyParts).toEqual(["public-club", CLUB_A, "news", "latest"]);
    expect(calls[0].options).toEqual({ tags: [`club:${CLUB_A}`], revalidate: 300 });
    expect(PUBLIC_CLUB_REVALIDATE_SECONDS).toBe(300);
  });

  it("rejects a junk club id before touching the cache", async () => {
    expect(() => cachedPublicClubRead("", ["news"], async () => "x")).toThrow();
    expect(thrownCode(() => cachedPublicClubRead("", ["news"], async () => "x"))).toBe("INVALID_CLUB_ID");
    expect(calls).toEqual([]);
  });

  it("two clubs get different keys and tags, and club A never receives club B's data", async () => {
    const loadFor = (clubId: string) => vi.fn(async () => ({ clubId, name: clubId === CLUB_A ? "Alpha FC" : "Bravo United" }));
    const loadA = loadFor(CLUB_A);
    const loadB = loadFor(CLUB_B);

    const a1 = await cachedPublicClubRead(CLUB_A, ["club-context", "shared-part"], loadA);
    const b1 = await cachedPublicClubRead(CLUB_B, ["club-context", "shared-part"], loadB);
    // Same key parts, same cache: each club still reads only its own entry.
    const a2 = await cachedPublicClubRead(CLUB_A, ["club-context", "shared-part"], loadB);

    expect(a1).toEqual({ clubId: CLUB_A, name: "Alpha FC" });
    expect(b1).toEqual({ clubId: CLUB_B, name: "Bravo United" });
    expect(a2).toBe(a1);
    expect(loadA).toHaveBeenCalledTimes(1);
    expect(loadB).toHaveBeenCalledTimes(1);

    const [keyA, keyB] = calls;
    expect(keyA.keyParts).not.toEqual(keyB.keyParts);
    expect(keyA.keyParts).toContain(CLUB_A);
    expect(keyA.keyParts).not.toContain(CLUB_B);
    expect(keyB.keyParts).toContain(CLUB_B);
    expect(keyA.options.tags).toEqual([`club:${CLUB_A}`]);
    expect(keyB.options.tags).toEqual([`club:${CLUB_B}`]);
  });

  it("a loader failure is not stored", async () => {
    const load = vi.fn().mockRejectedValueOnce(new Error("boom")).mockResolvedValueOnce("ok");
    await expect(cachedPublicClubRead(CLUB_A, ["x"], load)).rejects.toThrow("boom");
    await expect(cachedPublicClubRead(CLUB_A, ["x"], load)).resolves.toBe("ok");
  });
});
