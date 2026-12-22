import { NextResponse } from "next/server";
import { startPublicSignupCheckout } from "@/lib/signup-public-service";
import {
  SignupPublicError,
  signupPublicErrorResponseBody,
  startSignupCheckoutRequestSchema,
} from "@/lib/signups/public-contracts";
import { resolvePublicSignupClub } from "@/lib/signups/public-request";

// "Pay now" on a sign-up's status page. The body carries the status token only: the club comes from
// the trusted host, and the amount and form come from the recorded sign-up.

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

export async function POST(request: Request) {
  try {
    const club = await resolvePublicSignupClub(request);
    const parsed = startSignupCheckoutRequestSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) throw new SignupPublicError("INVALID_SIGNUP_REQUEST");

    const result = await startPublicSignupCheckout({
      clubId: club.id,
      publicBaseUrl: club.publicBaseUrl(),
      rawToken: parsed.data.statusToken,
    });
    return NextResponse.json(result, { headers: NO_STORE });
  } catch (error) {
    const { status, body } = signupPublicErrorResponseBody(error);
    if (status === 500) console.error("signup checkout failed", { code: body.error.code });
    return NextResponse.json(body, { status, headers: NO_STORE });
  }
}
