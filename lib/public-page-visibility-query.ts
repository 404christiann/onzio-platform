import { cache } from "react";
import { readPageVisibilityStrict } from "@/lib/page-visibility-read";
import { cachedPublicClubRead } from "@/lib/public-club-cache";
import type { PublicPageVisibility } from "@/lib/public-page-visibility";
import { createPublicClient } from "@/lib/supabase-server";

// The club's "Visible to visitors" switches (onzio.clubs.public_page_visibility), read in
// their own query on purpose: lib/club-context.ts must never select a new clubs column (the
// 2026-08-14 outage, when production lacked a column the tenant lookup asked for and every
// request returned UNKNOWN_TENANT). This read FAILS OPEN: any error, including the column not
// existing yet in production, gives {} and every page is shown.
// It uses the anon public client (no cookies), so public pages never touch request cookies:
// every reader gets what anon may read. Admin uses lib/admin-page-visibility-query.ts instead.
// Server code only; client components read the result through PublicPageVisibilityProvider.
// Cached under the club tag; revalidateClub() runs after the admin saves the switches.
// The cached loader throws on failure so a failed read is never stored; the catch is outside the cache.
export const fetchPublicPageVisibility = cache(
  (clubId: string): Promise<PublicPageVisibility> =>
    cachedPublicClubRead(clubId, ["page-visibility"], () => readPageVisibilityStrict(createPublicClient, clubId)).catch(
      (): PublicPageVisibility => ({}),
    ),
);
