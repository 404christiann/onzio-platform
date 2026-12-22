import { revalidateClub } from "@/lib/revalidate-club";
import {
  isUuid,
  readJsonBody,
  requireSignupsAdminAuthorization,
  resolveOperationId,
  signupsFailure,
  signupsJson,
} from "@/lib/signups/admin-auth";
import { cancelBodySchema, parseActionBody } from "@/lib/signups/responses-schema";
import { cancelSignup } from "@/lib/signups/responses-service";
import { mapSignupsRpcError } from "@/lib/signups/rpc-errors";
import { closeOpenSignupCheckout } from "@/lib/signups/stripe-payment-provider";

export const dynamic = "force-dynamic";

// POST: cancel a sign-up and release its spot (onzio.cancel_signup; a repeat is a no-op). When a
// card authorization is still held, hasActiveHold is true: the payment reconcile job releases it.

export async function POST(request: Request, { params }: { params: Promise<{ signupId: string }> }) {
  const auth = await requireSignupsAdminAuthorization(request, { requireSameOrigin: true });
  if (!auth.ok) return auth.response;
  const { club } = auth.context;
  const { signupId } = await params;
  if (!isUuid(signupId)) return signupsFailure("SIGNUP_NOT_FOUND", 404);

  const body = parseActionBody(cancelBodySchema, await readJsonBody(request));
  const operationId = body ? resolveOperationId(body.operationId) : null;
  if (!body || !operationId) return signupsFailure("INVALID_SIGNUP_ACTION_REQUEST", 400);

  const result = await cancelSignup({ clubId: club.id, signupId: signupId.toLowerCase(), operationId });
  if (result.error || !result.data) {
    const mapped = mapSignupsRpcError(result.error, { invalidCode: "INVALID_SIGNUP_ACTION_REQUEST" });
    return signupsFailure(mapped.code, mapped.status);
  }
  await closeOpenSignupCheckout({ clubId: club.id, signupId: signupId.toLowerCase() });
  revalidateClub(club.id);
  return signupsJson({
    signupId: result.data.signup_id,
    cancelledAt: result.data.cancelled_at,
    cancelledBy: result.data.cancelled_by,
    hasActiveHold: result.data.has_active_hold === true,
    operationId,
  });
}
