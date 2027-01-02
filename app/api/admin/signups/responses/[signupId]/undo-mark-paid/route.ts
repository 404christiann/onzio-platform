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
import { undoMarkSignupPaymentPaid } from "@/lib/signups/responses-service";
import { mapSignupsRpcError } from "@/lib/signups/rpc-errors";

export const dynamic = "force-dynamic";

// POST: undo a staff "Mark paid" (onzio.undo_mark_signup_payment_paid). The payment goes back to
// unpaid and the spot is released. A provider payment cannot be undone (CANNOT_UNDO_PROVIDER_PAYMENT).

export async function POST(request: Request, { params }: { params: Promise<{ signupId: string }> }) {
  const auth = await requireSignupsAdminAuthorization(request, { requireSameOrigin: true });
  if (!auth.ok) return auth.response;
  const { club } = auth.context;
  const { signupId } = await params;
  if (!isUuid(signupId)) return signupsFailure("SIGNUP_NOT_FOUND", 404);

  const body = parseActionBody(reasonOnlyBodySchema, await readJsonBody(request));
  const operationId = body ? resolveOperationId(body.operationId) : null;
  if (!body || !operationId) return signupsFailure("INVALID_SIGNUP_ACTION_REQUEST", 400);

  const result = await undoMarkSignupPaymentPaid({
    clubId: club.id,
    signupId: signupId.toLowerCase(),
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
    spotConfirmedAt: result.data.spot_confirmed_at,
    operationId,
  });
}
