import { cache } from "react";
import { readPageVisibility } from "@/lib/page-visibility-read";
import type { PublicPageVisibility } from "@/lib/public-page-visibility";
import { createClient } from "@/lib/supabase-server";

// Admin/member read of the "Visible to visitors" switches. Uses the signed-in cookie client so an
// owner of a not-yet-live club (which anon cannot read under RLS) still sees their saved switches.
// Never use this on public club routes. Fails open to {} like the public helper.
export const fetchAdminPageVisibility = cache(
  (clubId: string): Promise<PublicPageVisibility> => readPageVisibility(createClient, clubId),
);
