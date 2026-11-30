import { parsePublicPageVisibility, type PublicPageVisibility } from "@/lib/public-page-visibility";
import type { createClient, createPublicClient } from "@/lib/supabase-server";

type VisibilityClient = Awaited<ReturnType<typeof createClient>> | ReturnType<typeof createPublicClient>;

// Shared read of onzio.clubs.public_page_visibility. Callers choose the client (anon public
// client for public routes, cookie client for admin/member), so this module imports neither.
// The strict read throws on a query error, a thrown exception or a missing row, so a cache loader
// never stores a failure. readPageVisibility FAILS OPEN: any error, including the column not
// existing yet in production, gives {}.
export async function readPageVisibilityStrict(
  getClient: () => VisibilityClient | Promise<VisibilityClient>,
  clubId: string,
): Promise<PublicPageVisibility> {
  const { data, error } = await (await getClient())
    .schema("onzio")
    .from("clubs")
    .select("public_page_visibility")
    .eq("id", clubId)
    .maybeSingle();
  if (error || !data) throw new Error("PAGE_VISIBILITY_READ_FAILED");
  return parsePublicPageVisibility(data.public_page_visibility);
}

export async function readPageVisibility(
  getClient: () => VisibilityClient | Promise<VisibilityClient>,
  clubId: string,
): Promise<PublicPageVisibility> {
  try {
    return await readPageVisibilityStrict(getClient, clubId);
  } catch {
    return {};
  }
}
