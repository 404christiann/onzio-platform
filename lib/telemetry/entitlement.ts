import { createPublicClient } from "@/lib/supabase-server";

// TELEMETRY-01: telemetry is a paid add-on. This per-instance cache lets the
// beacon route and the club layout skip work for clubs without it. It is only
// an optimisation: onzio_private.record_page_event enforces the add-on itself,
// so a stale "true" here costs one dropped database call, never a recorded event.
//
// A successful answer (true or false) is cached for TTL_MS. A query error or
// throw is neither cached nor turned into false: it throws, so the ISR club
// layout cannot bake "telemetry off" into a cached page. The beacon routes catch
// it and drop the event.

const TTL_MS = 60_000;
const MAX_CLUBS = 1_000;

const cache = new Map<string, { value: boolean; expires: number }>();

export async function clubHasTelemetry(clubId: string, now: number = Date.now()): Promise<boolean> {
  const cached = cache.get(clubId);
  if (cached && cached.expires > now) return cached.value;

  const { data, error } = await createPublicClient()
    .schema("onzio")
    .rpc("club_has_addon", { p_club_id: clubId, p_addon: "telemetry" });
  if (error) throw new Error("clubHasTelemetry: club_has_addon failed");
  const value = data === true;

  if (cache.size >= MAX_CLUBS && !cache.has(clubId)) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(clubId, { value, expires: now + TTL_MS });
  return value;
}

export function clearTelemetryEntitlementCache(): void {
  cache.clear();
}
