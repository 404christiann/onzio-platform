import { NextResponse } from "next/server";
import { isPublicSiteOpen } from "@/lib/club-access";
import { getClubContext } from "@/lib/club-context";
import { ContractError } from "@/lib/contract-error";
import {
  signWaiverRequestSchema,
  WaiverError,
  waiverErrorResponseBody,
} from "@/lib/waiver-contracts";
import { submitStandaloneWaiverSignature } from "@/lib/waiver-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

function firstForwardedIp(value: string | null): string | null {
  const first = value?.split(",")[0]?.trim();
  return first || null;
}

async function resolvePublicClub(request: Request) {
  try {
    const club = await getClubContext({ hostname: request.headers.get("host") ?? "" });
    if (club.lifecycle !== "active" || !isPublicSiteOpen(club.publicAccess)) {
      throw new WaiverError("WAIVER_SITE_NOT_FOUND");
    }
    return club;
  } catch (error) {
    if (error instanceof ContractError) throw new WaiverError("WAIVER_SITE_NOT_FOUND");
    throw error;
  }
}

export async function POST(request: Request) {
  try {
    // The club comes from the trusted host only; the body never names a club.
    const club = await resolvePublicClub(request);
    const parsed = signWaiverRequestSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) throw new WaiverError("INVALID_WAIVER_REQUEST");

    const result = await submitStandaloneWaiverSignature({
      clubId: club.id,
      input: parsed.data,
      // Used only to compute salted hashes for the audit record.
      auditContext: {
        ipAddress: firstForwardedIp(request.headers.get("x-forwarded-for")),
        userAgent: request.headers.get("user-agent"),
      },
    });
    return NextResponse.json(result, {
      status: result.alreadySigned ? 200 : 201,
      headers: NO_STORE,
    });
  } catch (error) {
    const { status, body } = waiverErrorResponseBody(error);
    if (status === 500) console.error("waiver signing failed", { code: body.error.code });
    return NextResponse.json(body, { status, headers: NO_STORE });
  }
}
