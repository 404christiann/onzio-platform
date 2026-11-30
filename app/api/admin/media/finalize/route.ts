import { NextResponse } from "next/server";
import { ContractError } from "@/lib/contract-error";
import { finalizeMediaRequestSchema } from "@/lib/media-api-contract";
import { verifyMediaAuthorizationToken } from "@/lib/media-authorization-token";
import { describeFinalizeFailure } from "@/lib/media-finalize-errors";
import { publishAuthorizedMedia } from "@/lib/media-processing";
import { requireMediaRouteAuthorization } from "@/lib/media-route-auth";
import { revalidateClub } from "@/lib/revalidate-club";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const parsed = finalizeMediaRequestSchema.safeParse(await request.json());
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: {
          code: "INVALID_MEDIA_REQUEST",
          message: parsed.error.message,
        },
      },
      { status: 400 },
    );
  }

  try {
    const authorization = verifyMediaAuthorizationToken(
      parsed.data.authorization,
    );
    const { user, club } = await requireMediaRouteAuthorization(
      request,
      authorization.surface,
    );
    if (
      authorization.clubId !== club.id ||
      authorization.actorId !== user.id
    ) {
      throw new ContractError("CROSS_CLUB_MEDIA");
    }
    const result = await publishAuthorizedMedia(authorization);
    revalidateClub(club.id);
    return NextResponse.json({ data: result, error: null });
  } catch (error) {
    const { status, code, message } = describeFinalizeFailure(error);
    return NextResponse.json({ error: { code, message } }, { status });
  }
}
