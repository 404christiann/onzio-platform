import { revalidateTag } from "next/cache";
import { failContract } from "@/lib/contract-error";

// The one tag every cached public read for a club carries (lib/public-club-cache.ts). This module is
// the only place that invalidates it. Call revalidateClub only after a committed write, never on a
// read, an error, or a stale/duplicate event.

function assertClubId(clubId: unknown): asserts clubId is string {
  if (typeof clubId !== "string" || clubId.trim() === "" || clubId !== clubId.trim()) {
    failContract("INVALID_CLUB_ID", "revalidateClub needs a non-empty club id");
  }
}

export function clubCacheTag(clubId: string): string {
  assertClubId(clubId);
  return `club:${clubId}`;
}

export function revalidateClub(clubId: string): void {
  revalidateTag(clubCacheTag(clubId));
}
