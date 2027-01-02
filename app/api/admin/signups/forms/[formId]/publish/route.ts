import { revalidateClub } from "@/lib/revalidate-club";
import {
  isUuid,
  readJsonBody,
  requireSignupsAdminAuthorization,
  resolveOperationId,
  signupsFailure,
  signupsJson,
} from "@/lib/signups/admin-auth";
import { parseLifecycleBody } from "@/lib/signups/forms-schema";
import { changeFormLifecycle } from "@/lib/signups/forms-service";
import { mapSignupsRpcError } from "@/lib/signups/rpc-errors";

export const dynamic = "force-dynamic";

// POST: open the form for sign-ups (onzio.publish_form). The database refuses a form that is not
// ready (FORM_MISSING_FIELDS, FORM_MISSING_ACTIVE_PRICE, FORM_MISSING_PAYMENT_METHOD,
// CAPPED_FORM_REQUIRES_MANUAL_CAPTURE_METHOD, FORM_WAIVER_UNPUBLISHED, FORM_ARCHIVED).

export async function POST(request: Request, { params }: { params: Promise<{ formId: string }> }) {
  const auth = await requireSignupsAdminAuthorization(request, { requireContentMutation: true });
  if (!auth.ok) return auth.response;
  const { club } = auth.context;
  const { formId } = await params;
  if (!isUuid(formId)) return signupsFailure("FORM_NOT_FOUND", 404);

  const body = parseLifecycleBody(await readJsonBody(request));
  const operationId = body ? resolveOperationId(body.operationId) : null;
  if (!body || !operationId) return signupsFailure("INVALID_FORM_REQUEST", 400);

  const result = await changeFormLifecycle("publish_form", {
    clubId: club.id,
    formId: formId.toLowerCase(),
    expectedRevision: body.expectedRevision,
    operationId,
  });
  if (result.error || !result.data) {
    const mapped = mapSignupsRpcError(result.error, { invalidCode: "INVALID_FORM_REQUEST" });
    return signupsFailure(mapped.code, mapped.status);
  }
  revalidateClub(club.id);
  return signupsJson({ formId: result.data.form_id, revision: result.data.revision, status: result.data.status, operationId });
}
