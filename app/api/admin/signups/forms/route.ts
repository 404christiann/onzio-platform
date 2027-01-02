import { revalidateClub } from "@/lib/revalidate-club";
import {
  readJsonBody,
  requireSignupsAdminAuthorization,
  resolveOperationId,
  signupsFailure,
  signupsJson,
} from "@/lib/signups/admin-auth";
import { buildSaveFormRequest, validateFormDraft } from "@/lib/signups/forms-schema";
import { listForms, saveForm } from "@/lib/signups/forms-service";
import { mapSignupsRpcError } from "@/lib/signups/rpc-errors";

export const dynamic = "force-dynamic";

// GET: the club's sign-up forms. POST: create a draft form through onzio.save_form.

export async function GET(request: Request) {
  const auth = await requireSignupsAdminAuthorization(request);
  if (!auth.ok) return auth.response;
  const { supabase, club } = auth.context;
  try {
    return signupsJson({ forms: await listForms(supabase, club.id) });
  } catch {
    return signupsFailure("DATABASE_OPERATION_FAILED", 500);
  }
}

export async function POST(request: Request) {
  const auth = await requireSignupsAdminAuthorization(request, { requireContentMutation: true });
  if (!auth.ok) return auth.response;
  const { club, portal } = auth.context;

  const body = (await readJsonBody(request)) as { operationId?: unknown; form?: unknown } | undefined;
  if (!body || typeof body !== "object") return signupsFailure("INVALID_FORM_REQUEST", 400);
  const operationId = resolveOperationId(body.operationId);
  const validation = validateFormDraft(body.form);
  if (!operationId || !validation.ok) {
    return signupsJson(
      { error: { code: "INVALID_FORM_REQUEST", message: "Check the form details and try again.", issues: validation.ok ? [] : validation.issues } },
      400,
    );
  }

  const result = await saveForm(club.id, buildSaveFormRequest(validation.draft, null, { timeZone: portal.timeZone }), operationId);
  if (result.error || !result.data) {
    const mapped = mapSignupsRpcError(result.error, { invalidCode: "INVALID_FORM_REQUEST" });
    return signupsFailure(mapped.code, mapped.status);
  }
  revalidateClub(club.id);
  return signupsJson({ formId: result.data.form_id, revision: result.data.revision, status: result.data.status, operationId }, 201);
}
