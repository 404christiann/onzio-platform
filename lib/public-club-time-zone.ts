import { clubTimeZoneOrDefault } from "@/lib/club-time";
import { cachedPublicClubRead } from "@/lib/public-club-cache";
import { createPublicClient } from "@/lib/supabase-server";

// ADMIN-RE-03: the club's time zone for the public site, read separately from
// tenant resolution (lib/club-context.ts never selects it: the 2026-08-14
// outage). Time-boxed like loadAcademyShellBranding. A successful row may
// legitimately resolve to Los Angeles (clubTimeZoneOrDefault) and is cached. A
// query error, missing row, thrown read or timeout THROWS: the public pages are
// ISR, so a fallback would be baked into the Full Route Cache. Nothing failed is
// stored in the Data Cache either (the loader throws inside it).

const BUDGET_MS = 1_500;

export async function readPublicClubTimeZone(clubId: string): Promise<string> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      cachedPublicClubRead(clubId, ["time-zone"], async () => {
        const { data, error } = await createPublicClient()
          .schema("onzio")
          .from("clubs")
          .select("time_zone")
          .eq("id", clubId)
          .maybeSingle();
        if (error || !data) throw new Error("readPublicClubTimeZone: no row");
        return clubTimeZoneOrDefault(data.time_zone);
      }),
      new Promise<never>((_resolve, reject) => {
        timeout = setTimeout(() => reject(new Error("readPublicClubTimeZone: timed out")), BUDGET_MS);
      }),
    ]);
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}
