import { revalidateClub } from "@/lib/revalidate-club";
import {
  readJsonBody,
  requireSignupsAdminAuthorization,
  resolveOperationId,
  signupsFailure,
  signupsJson,
} from "@/lib/signups/admin-auth";
import { buildSavePaymentMethodRequest, validatePaymentMethodDraft } from "@/lib/signups/payment-methods-schema";
import {
  listClubPaymentMethods,
  parsePaymentMethodRow,
  readStripeConnectStatus,
  saveClubPaymentMethod,
} from "@/lib/signups/payment-methods-service";
import { mapSignupsRpcError } from "@/lib/signups/rpc-errors";

export const dynamic = "force-dynamic";

// GET: the club's ways to pay and its Stripe Connect status (read only; onboarding stays on
// /api/stripe/connect). POST: create or update one way to pay through
// onzio.save_club_payment_method (owners and admins only, here and in the database).

export async function GET(request: Request) {
  const auth = await requireSignupsAdminAuthorization(request);
  if (!auth.ok) return auth.response;
  const { supabase, club } = auth.context;
  try {
    const [paymentMethods, stripeConnect] = await Promise.all([
      listClubPaymentMethods(supabase, club.id),
      readStripeConnectStatus(supabase, club.id),
    ]);
    return signupsJson({ paymentMethods, stripeConnect });
  } catch {
    return signupsFailure("DATABASE_OPERATION_FAILED", 500);
  }
}

export async function POST(request: Request) {
  const auth = await requireSignupsAdminAuthorization(request, { requireContentMutation: true });
  if (!auth.ok) return auth.response;
  const { club } = auth.context;

  const body = (await readJsonBody(request)) as { operationId?: unknown; method?: unknown } | undefined;
  if (!body || typeof body !== "object") return signupsFailure("INVALID_PAYMENT_METHOD_REQUEST", 400);
  const operationId = resolveOperationId(body.operationId);
  const validation = validatePaymentMethodDraft(body.method);
  if (!operationId || !validation.ok) {
    return signupsJson(
      {
        error: {
          code: "INVALID_PAYMENT_METHOD_REQUEST",
          message: "Check the way to pay details and try again.",
          issues: validation.ok ? [] : validation.issues,
        },
      },
      400,
    );
  }

  const result = await saveClubPaymentMethod(club.id, buildSavePaymentMethodRequest(validation.draft), operationId);
  if (result.error || !result.data) {
    const mapped = mapSignupsRpcError(result.error, { invalidCode: "INVALID_PAYMENT_METHOD_REQUEST" });
    return signupsFailure(mapped.code, mapped.status);
  }
  revalidateClub(club.id);
  return signupsJson({ paymentMethod: parsePaymentMethodRow(result.data), operationId }, validation.draft.id ? 200 : 201);
}
