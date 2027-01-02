import { isUuid, requireSignupsAdminAuthorization, signupsFailure, signupsJson } from "@/lib/signups/admin-auth";
import { getSignupResponseDetail } from "@/lib/signups/responses-service";

export const dynamic = "force-dynamic";

// GET: one sign-up with its question labels, payment history, card attempts, waiver links sent
// and the club's manual ways to pay (for "Mark paid").

export async function GET(request: Request, { params }: { params: Promise<{ signupId: string }> }) {
  const auth = await requireSignupsAdminAuthorization(request);
  if (!auth.ok) return auth.response;
  const { supabase, club } = auth.context;
  const { signupId } = await params;
  if (!isUuid(signupId)) return signupsFailure("SIGNUP_NOT_FOUND", 404);
  try {
    const detail = await getSignupResponseDetail(supabase, club.id, signupId.toLowerCase());
    if (!detail) return signupsFailure("SIGNUP_NOT_FOUND", 404);
    return signupsJson(detail);
  } catch {
    return signupsFailure("DATABASE_OPERATION_FAILED", 500);
  }
}
