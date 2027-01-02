import { NextResponse } from "next/server";
import { submitPublicSignup } from "@/lib/signup-public-service";
import {
  SignupPublicError,
  signupPublicErrorResponseBody,
  submitSignupRequestSchema,
} from "@/lib/signups/public-contracts";
import { resolvePublicSignupClub } from "@/lib/signups/public-request";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

export async function POST(request: Request) {
  try {
    // The club comes from the trusted host only; the body never names a club.
    const club = await resolvePublicSignupClub(request);
    const parsed = submitSignupRequestSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) throw new SignupPublicError("INVALID_SIGNUP_REQUEST");

    const result = await submitPublicSignup({
      clubId: club.id,
      clubName: club.name,
      publicBaseUrl: club.publicBaseUrl(),
      request: parsed.data,
    });
    return NextResponse.json(result.body, { status: result.httpStatus, headers: NO_STORE });
  } catch (error) {
    const { status, body } = signupPublicErrorResponseBody(error);
    if (status === 500) console.error("signup submit failed", { code: body.error.code });
    return NextResponse.json(body, { status, headers: NO_STORE });
  }
}
