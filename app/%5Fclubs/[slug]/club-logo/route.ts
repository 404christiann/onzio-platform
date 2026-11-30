import { NextResponse } from "next/server";
import { clubLogoRedirectPath, clubLogoUrl } from "@/lib/club-branding";
import { getClubContextBySlug } from "@/lib/club-context";
import { cachedPublicClubRead } from "@/lib/public-club-cache";
import { createPublicClient } from "@/lib/supabase-server";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ slug: string }> },
) {
  const club = await getClubContextBySlug((await params).slug);
  // The path lookup is cached under the club tag; the redirect itself is never cached by browsers.
  const rows = await cachedPublicClubRead(club.id, ["club-logo-path"], async () => {
    const { data, error } = await createPublicClient()
      .schema("onzio")
      .from("site_branding")
      .select("club_logo_path")
      .eq("club_id", club.id)
      .limit(1);
    if (error) throw new Error(`club-logo: ${error.message}`);
    return data as { club_logo_path?: string }[] | null;
  }).catch(() => null);
  const logoPath = clubLogoRedirectPath(rows?.[0]?.club_logo_path);
  if (!logoPath) {
    return new NextResponse("Not found", {
      status: 404,
      headers: { "Cache-Control": "no-store, max-age=0" },
    });
  }
  const response = NextResponse.redirect(clubLogoUrl(logoPath));
  response.headers.set("Cache-Control", "no-store, max-age=0");
  return response;
}
