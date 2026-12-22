import { revalidateClub } from "@/lib/revalidate-club";
import {
  isUuid,
  readJsonBody,
  requireSignupsAdminAuthorization,
  resolveOperationId,
  signupsFailure,
  signupsJson,
} from "@/lib/signups/admin-auth";
import { parseActionBody, reasonOnlyBodySchema } from "@/lib/signups/responses-schema";
import { waiveSignupPayment } from "@/lib/signups/responses-service";
import { mapSignupsRpcError } from "@/lib/signups/rpc-errors";
import { closeOpenSignupCheckout } from "@/lib/signups/stripe-payment-provider";

export const dynamic = "force-dynamic";

// POST: waive an unpaid sign-up's payment and confirm the spot (onzio.waive_signup_payment). The
// database refuses a canceled sign-up, an active card hold and a full form (FORM_FULL).

export async function POST(request: Request, { params }: { params: Promise<{ signupId: string }> }) {
  const auth = await requireSignupsAdminAuthorization(request, { requireSameOrigin: true });
  if (!auth.ok) return auth.response;
  const { club } = auth.context;
  const { signupId } = await params;
  if (!isUuid(signupId)) return signupsFailure("SIGNUP_NOT_FOUND", 404);

  const body = parseActionBody(reasonOnlyBodySchema, await readJsonBody(request));
  const operationId = body ? resolveOperationId(body.operationId) : null;
  if (!body || !operationId) return signupsFailure("INVALID_SIGNUP_ACTION_REQUEST", 400);

  const result = await waiveSignupPayment({
    clubId: club.id,
    signupId: signupId.toLowerCase(),
    reason: body.reason,
    operationId,
  });
  if (result.error || !result.data) {
    const mapped = mapSignupsRpcError(result.error, { invalidCode: "INVALID_SIGNUP_ACTION_REQUEST" });
    return signupsFailure(mapped.code, mapped.status);
  }
  await closeOpenSignupCheckout({ clubId: club.id, signupId: signupId.toLowerCase() });
  revalidateClub(club.id);
  return signupsJson({
    signupId: result.data.signup_id,
    paymentId: result.data.payment_id,
    status: result.data.status,
    spotConfirmedAt: result.data.spot_confirmed_at,
    operationId,
  });
}
