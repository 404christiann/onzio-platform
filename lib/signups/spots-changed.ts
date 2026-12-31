import { revalidateClub } from "@/lib/revalidate-club";

/**
 * A spot was taken or freed, so the club's program and tryout pages may say "Full" wrongly. The change
 * is already recorded: a cache failure must not fail it, and those pages expire on their own.
 */
export function spotsChanged(clubId: string): void {
  try {
    revalidateClub(clubId);
  } catch {
    console.warn("signups: public pages not refreshed", { clubId });
  }
}
