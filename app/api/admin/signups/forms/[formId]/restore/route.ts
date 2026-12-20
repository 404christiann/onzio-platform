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
import { restoreFormSnapshot } from "@/lib/signups/forms-service";
import { mapSignupsRpcError } from "@/lib/signups/rpc-errors";

export const dynamic = "force-dynamic";

// POST: put the form back as it was at an earlier revision (onzio.restore_form_snapshot), through
// the signed-in person's own client. Sign-ups, payments and signatures are never touched.

export async function POST(request: Request, { params }: { params: Promise<{ formId: string }> }) {
  const auth = await requireSignupsAdminAuthorization(request, { requireContentMutation: true });
  if (!auth.ok) return auth.response;
  const { club } = auth.context;
  const { formId } = await params;
  if (!isUuid(formId)) return signupsFailure("FORM_NOT_FOUND", 404);

  const body = parseLifecycleBody(await readJsonBody(request), { requireTargetRevision: true });
  const operationId = body ? resolveOperationId(body.operationId) : null;
  if (!body || body.targetRevision === null || !operationId) return signupsFailure("INVALID_FORM_REQUEST", 400);

  const result = await restoreFormSnapshot({
    clubId: club.id,
    formId: formId.toLowerCase(),
    targetRevision: body.targetRevision,
    expectedRevision: body.expectedRevision,
    operationId,
  });
  if (result.error || !result.data) {
    const mapped = mapSignupsRpcError(result.error, { invalidCode: "INVALID_FORM_REQUEST" });
    return signupsFailure(mapped.code, mapped.status);
  }
  revalidateClub(club.id);
  return signupsJson({
    formId: result.data.form_id,
    revision: result.data.revision,
    status: result.data.status,
    restoredRevision: result.data.restored_revision,
    operationId,
  });
}
