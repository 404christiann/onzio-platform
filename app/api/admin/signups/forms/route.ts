import {
  readJsonBody,
  requireSignupsAdminAuthorization,
  resolveOperationId,
  signupsFailure,
  signupsJson,
  signupsWriteFailure,
} from "@/lib/signups/admin-auth";
import { saveFormDraft } from "@/lib/signups/form-mutations";
import { listForms } from "@/lib/signups/forms-service";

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
  if (!operationId) return signupsWriteFailure({ code: "INVALID_FORM_REQUEST", status: 400, issues: [] });

  const result = await saveFormDraft({ clubId: club.id, timeZone: portal.timeZone, draft: body.form, target: null, operationId });
  if (!result.ok) return signupsWriteFailure(result);
  return signupsJson({ formId: result.formId, revision: result.revision, status: result.formStatus, operationId }, 201);
}
