import { NextResponse } from "next/server";
import { isPublicSiteOpen } from "@/lib/club-access";
import { getClubContext } from "@/lib/club-context";
import { ContractError } from "@/lib/contract-error";
import { submitPublicSignup } from "@/lib/signup-public-service";
import {
  SignupPublicError,
  signupPublicErrorResponseBody,
  submitSignupRequestSchema,
} from "@/lib/signups/public-contracts";
import { verifiedClubRequestOrigin } from "@/lib/stripe-config";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

async function resolvePublicClub(request: Request) {
  try {
    const club = await getClubContext({ hostname: request.headers.get("host") ?? "" });
    if (club.lifecycle !== "active" || !isPublicSiteOpen(club.publicAccess)) {
      throw new SignupPublicError("SIGNUP_SITE_NOT_FOUND");
    }
    return club;
  } catch (error) {
    if (error instanceof ContractError) throw new SignupPublicError("SIGNUP_SITE_NOT_FOUND");
    throw error;
  }
}

export async function POST(request: Request) {
  try {
    // The club comes from the trusted host only; the body never names a club.
    const club = await resolvePublicClub(request);
    const parsed = submitSignupRequestSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) throw new SignupPublicError("INVALID_SIGNUP_REQUEST");

    const result = await submitPublicSignup({
      clubId: club.id,
      clubName: club.name,
      publicBaseUrl: verifiedClubRequestOrigin({
        primaryDomain: club.primaryDomain,
        clubSlug: club.slug,
        requestHost: request.headers.get("host"),
      }),
      request: parsed.data,
    });
    return NextResponse.json(result.body, { status: result.httpStatus, headers: NO_STORE });
  } catch (error) {
    const { status, body } = signupPublicErrorResponseBody(error);
    if (status === 500) console.error("signup submit failed", { code: body.error.code });
    return NextResponse.json(body, { status, headers: NO_STORE });
  }
}
