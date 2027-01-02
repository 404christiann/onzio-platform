import {
  isUuid,
  readJsonBody,
  requireSignupsAdminAuthorization,
  resolveOperationId,
  signupsFailure,
  signupsJson,
} from "@/lib/signups/admin-auth";
import { changeFormStatus } from "@/lib/signups/form-mutations";
import { parseLifecycleBody } from "@/lib/signups/forms-schema";

export const dynamic = "force-dynamic";

// POST: archive the form (onzio.archive_form). An open form closes; no further saves or publishes.

export async function POST(request: Request, { params }: { params: Promise<{ formId: string }> }) {
  const auth = await requireSignupsAdminAuthorization(request, { requireContentMutation: true });
  if (!auth.ok) return auth.response;
  const { club } = auth.context;
  const { formId } = await params;
  if (!isUuid(formId)) return signupsFailure("FORM_NOT_FOUND", 404);

  const body = parseLifecycleBody(await readJsonBody(request));
  const operationId = body ? resolveOperationId(body.operationId) : null;
  if (!body || !operationId) return signupsFailure("INVALID_FORM_REQUEST", 400);

  const result = await changeFormStatus("archive_form", {
    clubId: club.id,
    formId: formId.toLowerCase(),
    expectedRevision: body.expectedRevision,
    operationId,
  });
  if (!result.ok) return signupsFailure(result.code, result.status);
  return signupsJson({ formId: result.formId, revision: result.revision, status: result.formStatus, operationId });
}
