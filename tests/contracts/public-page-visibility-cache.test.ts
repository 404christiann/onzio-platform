import { beforeEach, describe, expect, it, vi } from "vitest";

// A failed public visibility read must reject (never fail open to {}) and must NOT be stored in the Data Cache. The fake cache only saves a resolved loader value; a throw propagates and nothing is stored.
// Plain functions (not vi.fn): vitest.setup.ts runs vi.resetAllMocks() before each test.
const { store, unstable_cache, revalidateTag } = vi.hoisted(() => {
  const store = new Map<string, unknown>();
  return {
    store,
    unstable_cache: (load: () => Promise<unknown>, keyParts: string[]) => async () => {
      const key = JSON.stringify(keyParts);
      if (!store.has(key)) store.set(key, await load());
      return store.get(key);
    },
    revalidateTag: () => undefined,
  };
});
vi.mock("next/cache", () => ({ unstable_cache, revalidateTag }));

const db = vi.hoisted(() => ({
  maybeSingle: vi.fn(),
  eq: vi.fn(),
  select: vi.fn(),
  from: vi.fn(),
  schema: vi.fn(),
  createPublicClient: vi.fn(),
  createClient: vi.fn(),
}));
vi.mock("@/lib/supabase-server", () => ({ createPublicClient: db.createPublicClient, createClient: db.createClient }));

const CLUB_ID = "11111111-1111-4111-8111-111111111111";

async function load() {
  vi.resetModules();
  return (await import("@/lib/public-page-visibility-query")).fetchPublicPageVisibility;
}

beforeEach(() => {
  store.clear();
  db.maybeSingle.mockReset();
  db.eq.mockReturnValue({ maybeSingle: db.maybeSingle });
  db.select.mockReturnValue({ eq: db.eq });
  db.from.mockReturnValue({ select: db.select });
  db.schema.mockReturnValue({ from: db.from });
  db.createPublicClient.mockReset();
  db.createPublicClient.mockReturnValue({ schema: db.schema });
});

describe("a failed read is not cached", () => {
  it("rejects a failed read without storing it, then returns the real map next time", async () => {
    db.maybeSingle.mockResolvedValueOnce({ data: null, error: { code: "57014", message: "timeout" } });
    const first = await load();
    await expect(first(CLUB_ID)).rejects.toThrow();
    expect(store.size).toBe(0);

    db.maybeSingle.mockResolvedValueOnce({ data: { public_page_visibility: { stadium: false } }, error: null });
    const second = await load();
    await expect(second(CLUB_ID)).resolves.toEqual({ stadium: false });
    expect(store.size).toBe(1);
  });

  it("still stores a successful empty map {}", async () => {
    db.maybeSingle.mockResolvedValueOnce({ data: { public_page_visibility: {} }, error: null });
    const fetch = await load();
    await expect(fetch(CLUB_ID)).resolves.toEqual({});
    expect(store.size).toBe(1);
  });
});
