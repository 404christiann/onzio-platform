import { revalidateClub } from "@/lib/revalidate-club";
import {
  isUuid,
  readJsonBody,
  requireSignupsAdminAuthorization,
  resolveOperationId,
  signupsFailure,
  signupsJson,
} from "@/lib/signups/admin-auth";
import { markRefundedBodySchema, parseActionBody } from "@/lib/signups/responses-schema";
import { markSignupPaymentRefunded } from "@/lib/signups/responses-service";
import { mapSignupsRpcError } from "@/lib/signups/rpc-errors";

export const dynamic = "force-dynamic";

// POST: record a refund made outside Onzio (onzio.mark_signup_payment_refunded). The amount is the
// cumulative total refunded, in cents; by default the spot is released (the sign-up is canceled).
// This route never names a provider event: provider refunds arrive through the payment webhook.

export async function POST(request: Request, { params }: { params: Promise<{ signupId: string }> }) {
  const auth = await requireSignupsAdminAuthorization(request, { requireSameOrigin: true });
  if (!auth.ok) return auth.response;
  const { club } = auth.context;
  const { signupId } = await params;
  if (!isUuid(signupId)) return signupsFailure("SIGNUP_NOT_FOUND", 404);

  const body = parseActionBody(markRefundedBodySchema, await readJsonBody(request));
  const operationId = body ? resolveOperationId(body.operationId) : null;
  if (!body || !operationId) return signupsFailure("INVALID_SIGNUP_ACTION_REQUEST", 400);

  const result = await markSignupPaymentRefunded({
    clubId: club.id,
    signupId: signupId.toLowerCase(),
    amountRefundedCents: body.amountRefundedCents,
    releaseSpot: body.releaseSpot,
    reason: body.reason,
    operationId,
  });
  if (result.error || !result.data) {
    const mapped = mapSignupsRpcError(result.error, { invalidCode: "INVALID_SIGNUP_ACTION_REQUEST" });
    return signupsFailure(mapped.code, mapped.status);
  }
  revalidateClub(club.id);
  return signupsJson({
    signupId: result.data.signup_id,
    paymentId: result.data.payment_id,
    status: result.data.status,
    amountRefundedCents: result.data.amount_refunded_cents,
    cancelledAt: result.data.cancelled_at,
    operationId,
  });
}
