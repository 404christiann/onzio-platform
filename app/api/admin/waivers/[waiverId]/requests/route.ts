import { NextResponse } from "next/server";
import { requireRegistrationRouteAuthorization } from "@/lib/registration-route-auth";
import { revalidateClub } from "@/lib/revalidate-club";
import { verifiedClubRequestOrigin } from "@/lib/stripe-config";
import { createClubWaiverRequest, listWaiverRequests } from "@/lib/waiver-admin";
import {
  createWaiverRequestSchema,
  WaiverError,
  waiverErrorResponseBody,
  waiverIdParamSchema,
} from "@/lib/waiver-contracts";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ waiverId: string }> };

function errorResponse(error: unknown) {
  const { status, body } = waiverErrorResponseBody(error);
  return NextResponse.json(body, { status });
}

async function waiverIdFrom(context: Context): Promise<string> {
  const parsed = waiverIdParamSchema.safeParse((await context.params).waiverId);
  if (!parsed.success) throw new WaiverError("INVALID_WAIVER_REQUEST");
  return parsed.data;
}

export async function GET(request: Request, context: Context) {
  try {
    const { supabase, club } = await requireRegistrationRouteAuthorization(request);
    const waiverId = await waiverIdFrom(context);
    return NextResponse.json({ requests: await listWaiverRequests(supabase, club.id, waiverId) });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(request: Request, context: Context) {
  try {
    const { supabase, club } = await requireRegistrationRouteAuthorization(request);
    const waiverId = await waiverIdFrom(context);
    const parsed = createWaiverRequestSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) throw new WaiverError("INVALID_WAIVER_REQUEST");

    // The link points at the club's verified public site (HTTPS outside localhost).
    const publicBaseUrl = verifiedClubRequestOrigin({
      primaryDomain: club.primaryDomain,
      clubSlug: club.slug,
      requestHost: request.headers.get("host"),
    });
    const created = await createClubWaiverRequest(
      supabase,
      club.id,
      waiverId,
      parsed.data,
      publicBaseUrl,
      { clubName: club.name },
    );
    revalidateClub(club.id);
    return NextResponse.json(
      { request: created },
      { status: 201, headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return errorResponse(error);
  }
}
