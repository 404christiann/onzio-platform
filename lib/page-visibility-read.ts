import { parsePublicPageVisibility, type PublicPageVisibility } from "@/lib/public-page-visibility";
import type { createClient, createPublicClient } from "@/lib/supabase-server";

type VisibilityClient = Awaited<ReturnType<typeof createClient>> | ReturnType<typeof createPublicClient>;

// Shared read of onzio.clubs.public_page_visibility. Callers choose the client (anon public
// client for public routes, cookie client for admin/member), so this module imports neither.
// FAILS OPEN: any error, including the column not existing yet in production, gives {}.
export async function readPageVisibility(
  getClient: () => VisibilityClient | Promise<VisibilityClient>,
  clubId: string,
): Promise<PublicPageVisibility> {
  try {
    const { data, error } = await (await getClient())
      .schema("onzio")
      .from("clubs")
      .select("public_page_visibility")
      .eq("id", clubId)
      .maybeSingle();
    if (error || !data) return {};
    return parsePublicPageVisibility(data.public_page_visibility);
  } catch {
    return {};
  }
}
