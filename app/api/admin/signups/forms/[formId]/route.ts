import { revalidateClub } from "@/lib/revalidate-club";
import {
  isUuid,
  readJsonBody,
  requireSignupsAdminAuthorization,
  resolveOperationId,
  signupsFailure,
  signupsJson,
} from "@/lib/signups/admin-auth";
import {
  buildSaveFormRequest,
  FormRequestError,
  parseRevision,
  validateFormDraft,
  type SaveFormRequest,
} from "@/lib/signups/forms-schema";
import { listWaiverOptions, loadFormDetail, saveForm } from "@/lib/signups/forms-service";
import { listClubPaymentMethods } from "@/lib/signups/payment-methods-service";
import { mapSignupsRpcError } from "@/lib/signups/rpc-errors";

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
  const validation = validateFormDraft(body.form);
  if (!operationId || expectedRevision === null || !validation.ok) {
    return signupsJson(
      { error: { code: "INVALID_FORM_REQUEST", message: "Check the form details and try again.", issues: validation.ok ? [] : validation.issues } },
      400,
    );
  }

  let saveRequest: SaveFormRequest;
  try {
    saveRequest = buildSaveFormRequest(
      validation.draft,
      { formId: formId.toLowerCase(), expectedRevision },
      { timeZone: portal.timeZone },
    );
  } catch (error) {
    if (error instanceof FormRequestError) return signupsFailure("INVALID_FORM_REQUEST", 400);
    throw error;
  }
  const result = await saveForm(club.id, saveRequest, operationId);
  if (result.error || !result.data) {
    const mapped = mapSignupsRpcError(result.error, { invalidCode: "INVALID_FORM_REQUEST" });
    return signupsFailure(mapped.code, mapped.status);
  }
  revalidateClub(club.id);
  return signupsJson({ formId: result.data.form_id, revision: result.data.revision, status: result.data.status, operationId });
}
