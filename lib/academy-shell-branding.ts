import { fetchClubBranding, type ClubBranding } from "@/lib/queries";
import { cachedPublicClubRead } from "@/lib/public-club-cache";
import { createPublicClient } from "@/lib/supabase-server";

/**
 * Keep the academy's first-paint crest without holding every route indefinitely. A successful read
 * that finds no crest returns null (a real result, cacheable). A rejected read or the 2.5s timeout
 * THROWS so the ISR page is not written with a missing crest; nothing failed is stored in the Data Cache.
 */
export async function loadAcademyShellBranding(clubId: string): Promise<ClubBranding | null> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      cachedPublicClubRead(clubId, ["academy-shell-branding"], () =>
        fetchClubBranding(clubId, createPublicClient().schema("onzio")),
      ),
      new Promise<never>((_resolve, reject) => {
        timeout = setTimeout(() => reject(new Error("loadAcademyShellBranding: timed out")), 2_500);
      }),
    ]);
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}
