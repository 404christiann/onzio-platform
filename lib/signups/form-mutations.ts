import { revalidateClub } from "@/lib/revalidate-club";
import {
  buildSaveFormRequest,
  FormRequestError,
  validateFormDraft,
  type FormDraftIssue,
  type FormStatus,
  type SaveFormRequest,
  type SaveFormTarget,
} from "@/lib/signups/forms-schema";
import {
  changeFormLifecycle,
  restoreFormSnapshot,
  saveForm,
  type FormLifecycleAction,
  type LifecycleResult,
} from "@/lib/signups/forms-service";
import type { RpcResult } from "@/lib/signups/payment-methods-service";
import { mapSignupsRpcError } from "@/lib/signups/rpc-errors";

// Every write to a sign-up form, one function each: check it, call the form RPC as the signed-in person, turn a
// refusal into a contract code, and refresh the club's public pages. The form builder's routes and the Onzio
// assistant both come through here, so the two cannot drift apart. Call only after
// requireSignupsAdminAuthorization with requireContentMutation.

export type FormWriteFailure = { ok: false; code: string; status: number; issues?: FormDraftIssue[] };
export type FormWriteResult<T = object> =
  | ({ ok: true; formId: string; revision: number; formStatus: FormStatus } & T)
  | FormWriteFailure;

const INVALID = { ok: false, code: "INVALID_FORM_REQUEST", status: 400 } as const;

function finish<T extends LifecycleResult>(clubId: string, result: RpcResult<T>): FormWriteResult<{ data: T }> {
  if (result.error || !result.data) {
    return { ok: false, ...mapSignupsRpcError(result.error, { invalidCode: "INVALID_FORM_REQUEST" }) };
  }
  revalidateClub(clubId);
  const { form_id, revision, status } = result.data;
  return { ok: true, formId: form_id, revision, formStatus: status, data: result.data };
}

/** Saves a draft from the builder: a new form without a target, otherwise that form at the revision it was loaded at. */
export async function saveFormDraft(input: {
  clubId: string;
  timeZone: string;
  draft: unknown;
  target: SaveFormTarget | null;
  operationId: string;
}): Promise<FormWriteResult> {
  const validation = validateFormDraft(input.draft);
  if (!validation.ok) return { ...INVALID, issues: validation.issues };
  let request: SaveFormRequest;
  try {
    request = buildSaveFormRequest(validation.draft, input.target, { timeZone: input.timeZone });
  } catch (error) {
    if (error instanceof FormRequestError) return INVALID;
    throw error;
  }
  return saveFormRequest({ clubId: input.clubId, request, operationId: input.operationId });
}

/** Sends a save_form request that was already built and checked, exactly as it is: a retry must match its receipt. */
export async function saveFormRequest(input: {
  clubId: string;
  request: SaveFormRequest;
  operationId: string;
}): Promise<FormWriteResult> {
  return finish(input.clubId, await saveForm(input.clubId, input.request, input.operationId));
}

/** Opens, closes or archives a form. */
export async function changeFormStatus(
  action: FormLifecycleAction,
  input: { clubId: string; formId: string; expectedRevision: number; operationId: string },
): Promise<FormWriteResult> {
  return finish(input.clubId, await changeFormLifecycle(action, input));
}

/** Puts a form back as it was at an earlier revision. Sign-ups, payments and signatures are never touched. */
export async function restoreFormVersion(input: {
  clubId: string;
  formId: string;
  targetRevision: number;
  expectedRevision: number;
  operationId: string;
}): Promise<FormWriteResult<{ restoredRevision: number }>> {
  const result = finish(input.clubId, await restoreFormSnapshot(input));
  return result.ok ? { ...result, restoredRevision: result.data.restored_revision } : result;
}
