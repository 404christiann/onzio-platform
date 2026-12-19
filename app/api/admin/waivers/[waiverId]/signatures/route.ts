import { NextResponse } from "next/server";
import { requireRegistrationRouteAuthorization } from "@/lib/registration-route-auth";
import { listWaiverSignatures } from "@/lib/waiver-admin";
import {
  WaiverError,
  waiverErrorResponseBody,
  waiverIdParamSchema,
} from "@/lib/waiver-contracts";

export const dynamic = "force-dynamic";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ waiverId: string }> },
) {
  try {
    const { supabase, club } = await requireRegistrationRouteAuthorization(request);
    const waiverId = waiverIdParamSchema.safeParse((await params).waiverId);
    if (!waiverId.success) throw new WaiverError("INVALID_WAIVER_REQUEST");
    return NextResponse.json({ signatures: await listWaiverSignatures(supabase, club.id, waiverId.data) });
  } catch (error) {
    const { status, body } = waiverErrorResponseBody(error);
    return NextResponse.json(body, { status });
  }
}
