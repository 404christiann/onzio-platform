import {
  isUuid,
  readJsonBody,
  requireSignupsAdminAuthorization,
  resolveOperationId,
  signupsFailure,
  signupsJson,
  signupsWriteFailure,
} from "@/lib/signups/admin-auth";
import { saveFormDraft } from "@/lib/signups/form-mutations";
import { parseRevision } from "@/lib/signups/forms-schema";
import { listWaiverOptions, loadFormDetail } from "@/lib/signups/forms-service";
import { listClubPaymentMethods } from "@/lib/signups/payment-methods-service";

export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ formId: string }> };

// GET: one form with everything the builder needs (club ways to pay, waivers for the read-only
// picker, prices in use by sign-ups). PUT: save the form at the revision the editor loaded.

export async function GET(request: Request, { params }: RouteContext) {
  const auth = await requireSignupsAdminAuthorization(request);
  if (!auth.ok) return auth.response;
  const { supabase, club, portal } = auth.context;
  const { formId } = await params;
  if (!isUuid(formId)) return signupsFailure("FORM_NOT_FOUND", 404);
  try {
    const [form, paymentMethods, waivers] = await Promise.all([
      loadFormDetail(supabase, club.id, formId),
      listClubPaymentMethods(supabase, club.id),
      listWaiverOptions(supabase, club.id),
    ]);
    if (!form) return signupsFailure("FORM_NOT_FOUND", 404);
    return signupsJson({ form, paymentMethods, waivers, referencedPriceIds: form.referencedPriceIds, timeZone: portal.timeZone });
  } catch {
    return signupsFailure("DATABASE_OPERATION_FAILED", 500);
  }
}

export async function PUT(request: Request, { params }: RouteContext) {
  const auth = await requireSignupsAdminAuthorization(request, { requireContentMutation: true });
  if (!auth.ok) return auth.response;
  const { club, portal } = auth.context;
  const { formId } = await params;
  if (!isUuid(formId)) return signupsFailure("FORM_NOT_FOUND", 404);

  const body = (await readJsonBody(request)) as { operationId?: unknown; expectedRevision?: unknown; form?: unknown } | undefined;
  if (!body || typeof body !== "object") return signupsFailure("INVALID_FORM_REQUEST", 400);
  const operationId = resolveOperationId(body.operationId);
  const expectedRevision = parseRevision(body.expectedRevision);
  if (!operationId || expectedRevision === null) {
    return signupsWriteFailure({ code: "INVALID_FORM_REQUEST", status: 400, issues: [] });
  }

  const result = await saveFormDraft({
    clubId: club.id,
    timeZone: portal.timeZone,
    draft: body.form,
    target: { formId: formId.toLowerCase(), expectedRevision },
    operationId,
  });
  if (!result.ok) return signupsWriteFailure(result);
  return signupsJson({ formId: result.formId, revision: result.revision, status: result.formStatus, operationId });
}
