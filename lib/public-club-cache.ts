import { unstable_cache } from "next/cache";
import { clubCacheTag } from "@/lib/revalidate-club";

// Public club pages are ISR: the Data Cache entry below is tagged `club:<id>` and revalidateClub()
// drops it after a committed admin/billing write; 300s is the backstop.
//
// Loaders passed in must use createPublicClient() (anon, no cookies), never the cookie or
// service-role client, so one cached result is the same for every visitor. One exception:
// loadLinkedSignupForms (lib/signup-public-service.ts), which returns the same public summary to all.
//
// Draft mode is a cookie, and Next already bypasses the Data Cache and Full Route Cache when it is
// set (see app/api/admin/draft/route.ts). Do NOT read draft mode, cookies or headers on a public
// render path (or here): that would force the route dynamic and undo ISR.

export const PUBLIC_CLUB_REVALIDATE_SECONDS = 300;

export function cachedPublicClubRead<T>(
  clubId: string,
  keyParts: readonly string[],
  load: () => Promise<T>,
): Promise<T> {
  const tag = clubCacheTag(clubId);
  return unstable_cache(load, ["public-club", clubId, ...keyParts], {
    tags: [tag],
    revalidate: PUBLIC_CLUB_REVALIDATE_SECONDS,
  })();
}
