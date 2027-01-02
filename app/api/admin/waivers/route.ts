import { NextResponse } from "next/server";
import { requireClubAdminRouteAuthorization } from "@/lib/club-admin-route-auth";
import { revalidateClub } from "@/lib/revalidate-club";
import {
  archiveClubWaiver,
  listClubWaivers,
  publishClubWaiverVersion,
} from "@/lib/waiver-admin";
import {
  WaiverError,
  waiverAdminActionSchema,
  waiverErrorResponseBody,
} from "@/lib/waiver-contracts";

export const dynamic = "force-dynamic";

function errorResponse(error: unknown) {
  const { status, body } = waiverErrorResponseBody(error);
  return NextResponse.json(body, { status });
}

export async function GET(request: Request) {
  try {
    const { supabase, club } = await requireClubAdminRouteAuthorization(request);
    return NextResponse.json({ waivers: await listClubWaivers(supabase, club.id) });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    const { supabase, club } = await requireClubAdminRouteAuthorization(request);
    const parsed = waiverAdminActionSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) throw new WaiverError("INVALID_WAIVER_REQUEST");

    if (parsed.data.action === "publish") {
      const { action: _action, ...input } = parsed.data;
      const version = await publishClubWaiverVersion(supabase, club.id, input);
      revalidateClub(club.id);
      const waivers = await listClubWaivers(supabase, club.id);
      return NextResponse.json({ version, waivers }, { status: 201 });
    }

    const { action: _action, ...input } = parsed.data;
    await archiveClubWaiver(supabase, club.id, input);
    revalidateClub(club.id);
    return NextResponse.json({ waivers: await listClubWaivers(supabase, club.id) });
  } catch (error) {
    return errorResponse(error);
  }
}
