import type { AssistantCard } from "@/lib/assistant/card";
import { parseAssistantChange, type AssistantChange } from "@/lib/assistant/change-schema";
import { buildChange, type ChangeRefusal } from "@/lib/assistant/form-change";
import { undoCouldReopen } from "@/lib/assistant/undo";
import type { SignupsAdminContext } from "@/lib/signups/admin-auth";
import {
  createAssistantAction,
  listAssistantActions,
  loadAssistantAction,
  recordAssistantOutcome,
  syncAssistantActions,
  type AssistantAction,
  type AssistantActionStatus,
  type AssistantRequest,
} from "@/lib/signups/assistant-log-service";
import {
  changeFormStatus,
  restoreFormVersion,
  saveFormRequest,
  type FormWriteFailure,
  type FormWriteResult,
} from "@/lib/signups/form-mutations";
import type { SaveFormRequest } from "@/lib/signups/forms-schema";
import {
  listForms,
  listWaiverOptions,
  loadFormDetail,
  loadFormState,
  loadFormVersionState,
  loadSpotsTaken,
  type FormVersionState,
} from "@/lib/signups/forms-service";
import { listClubPaymentMethods } from "@/lib/signups/payment-methods-service";

// The Onzio assistant's engine: preview, Apply, Undo and history. It calls the app layer only, never the database:
// form-mutations.ts writes forms and assistant-log-service.ts keeps the log (an architecture test holds it to that).
// Nothing on a form changes before Apply, and Apply sends exactly what the card was made from.

type Refusal = ChangeRefusal;
const refuse = (code: string, status: number): Refusal => ({ ok: false, code, status });

/** A card, with the id to apply it. No id when something has to be fixed first. */
export type Preview = { ok: true; actionId: string | null; card: AssistantCard };

/** A write whose answer never came. The same call again finds out, because the operation id is stored. */
const isUncertain = (failure: FormWriteFailure) => failure.status >= 500;
const UNCONFIRMED = refuse("ASSISTANT_UNCONFIRMED", 503);

async function preview(
  context: SignupsAdminContext,
  input: { actionId: string; change: AssistantChange; request: AssistantRequest },
): Promise<Preview | Refusal> {
  const { supabase, club, portal } = context;
  const { change } = input;
  // The form row, with its revision, is read before the rest. If someone saves in between, Apply is refused.
  const [form, methods, waivers, spotsTaken] = await Promise.all([
    loadFormDetail(supabase, club.id, change.formId),
    listClubPaymentMethods(supabase, club.id),
    listWaiverOptions(supabase, club.id),
    loadSpotsTaken(supabase, club.id, change.formId),
  ]);
  if (!form) return refuse("FORM_NOT_FOUND", 404);
  const built = buildChange(form, change, { methods, waivers, spotsTaken, timeZone: portal.timeZone });
  if (!built.ok) return built;
  if (built.card.blockers.length > 0) return { ok: true, actionId: null, card: built.card };

  const stored = await createAssistantAction(club.id, {
    id: input.actionId,
    formId: form.id,
    beforeRevision: form.revision,
    request: input.request,
    change,
    rpcRequest: built.rpcRequest,
    card: built.card,
  });
  return stored.ok ? { ok: true, actionId: stored.data.action_id, card: stored.data.card } : stored;
}

/** Works out a change card. Writes one row to the assistant's log and nothing to the form. */
export async function previewChange(
  context: SignupsAdminContext,
  input: { actionId: string; change: unknown },
): Promise<Preview | Refusal> {
  const change = parseAssistantChange(input.change);
  if (!change) return refuse("INVALID_ASSISTANT_REQUEST", 400);
  return preview(context, { actionId: input.actionId, change, request: { source: "picker", choices: input.change } });
}

function sendStoredRequest(clubId: string, action: AssistantAction): Promise<FormWriteResult> {
  const operationId = action.applyOperationId;
  if (action.change.kind === "settings") {
    return saveFormRequest({ clubId, request: action.rpcRequest as unknown as SaveFormRequest, operationId });
  }
  const rpc = { open: "publish_form", close: "close_form", archive: "archive_form" } as const;
  return changeFormStatus(rpc[action.change.kind], {
    clubId,
    formId: action.formId,
    expectedRevision: action.beforeRevision,
    operationId,
  });
}

/**
 * The log is written after the form, in its own call. If that call fails the form change still stands, and the event
 * is added from its receipt later: by Undo, by opening the history, or by the daily cron.
 */
async function recordQuietly(clubId: string, actionId: string, status: Exclude<AssistantActionStatus, "previewed">) {
  const recorded = await recordAssistantOutcome(clubId, actionId, status).catch(() => null);
  if (!recorded?.ok) console.error(JSON.stringify({ event: "signups_assistant.log_deferred", status }));
}

export type Applied = { ok: true; status: "applied" | "undone"; actionId: string; formId: string; revision: number | null };
/** The form moved on. `fresh` is the same change on the form as it is now, or the reason there is none. */
export type Conflicted = { ok: false; code: "ASSISTANT_CONFLICT"; status: 409; fresh: Preview | Refusal };

export async function applyAction(context: SignupsAdminContext, actionId: string): Promise<Applied | Conflicted | Refusal> {
  const { supabase, club, userId } = context;
  const action = await loadAssistantAction(supabase, club.id, actionId);
  if (!action) return refuse("ASSISTANT_ACTION_NOT_FOUND", 404);
  if (action.actorId !== userId) return refuse("ASSISTANT_ACTION_NOT_YOURS", 403);
  const applied = (status: Applied["status"], revision: number | null): Applied =>
    ({ ok: true, status, actionId: action.id, formId: action.formId, revision });
  if (action.status === "applied" || action.status === "undone") return applied(action.status, action.appliedRevision);

  if (action.status !== "conflicted") {
    const result = await sendStoredRequest(club.id, action);
    if (result.ok) {
      await recordQuietly(club.id, action.id, "applied");
      return applied("applied", result.revision);
    }
    if (isUncertain(result)) return UNCONFIRMED;
    if (result.code !== "REVISION_CONFLICT") return result;
    await recordQuietly(club.id, action.id, "conflicted");
  }
  // Never retried by itself: staff get a fresh card and decide again.
  const fresh = await preview(context, { actionId: crypto.randomUUID(), change: action.change, request: action.request });
  return { ok: false, code: "ASSISTANT_CONFLICT", status: 409, fresh };
}

export type Undone = {
  ok: true;
  status: "undone";
  actionId: string;
  formId: string;
  revision: number | null;
  /** That version was open, but its own close date has passed, so the settings are back and the form stays closed. */
  staysClosed: boolean;
};
export type UndoRefusal = Refusal & {
  /** What would come back, when a confirm is needed. */
  restores?: Pick<FormVersionState, "status" | "opensAt" | "closesAt" | "capacity">;
  /** The old link, when another form uses it now. */
  slug?: string;
};

export async function undoAction(
  context: SignupsAdminContext,
  input: { actionId: string; confirmReopen: boolean },
): Promise<Undone | UndoRefusal> {
  const { supabase, club } = context;
  const action = await loadAssistantAction(supabase, club.id, input.actionId);
  if (!action) return refuse("ASSISTANT_ACTION_NOT_FOUND", 404);

  // The stored operation id can only ever restore this one version, so an Undo that is already done is found here.
  const undone = (revision: number | null, staysClosed = false): Undone =>
    ({ ok: true, status: "undone", actionId: action.id, formId: action.formId, revision, staysClosed });
  const alreadyUndone = async () => {
    const recorded = await recordAssistantOutcome(club.id, action.id, "undone");
    if (recorded.ok) return undone(recorded.data.after_revision);
    return recorded.status >= 500 ? UNCONFIRMED : null;
  };
  if (action.status === "undone") return undone(action.events.at(-1)?.afterRevision ?? null);

  // Apply may have gone through without its event.
  let appliedRevision = action.appliedRevision;
  if (appliedRevision === null) {
    const recorded = await recordAssistantOutcome(club.id, action.id, "applied");
    if (!recorded.ok) return recorded.code === "ASSISTANT_OUTCOME_UNPROVEN" ? refuse("ASSISTANT_ACTION_NOT_APPLIED", 409) : recorded;
    appliedRevision = recorded.data.after_revision;
  }
  if (appliedRevision === null) return refuse("ASSISTANT_ACTION_NOT_APPLIED", 409);

  const [current, restored] = await Promise.all([
    loadFormState(supabase, club.id, action.formId),
    loadFormVersionState(club.id, action.formId, action.beforeRevision),
  ]);
  if (!current) return refuse("FORM_NOT_FOUND", 404);
  if (!restored) return refuse("SNAPSHOT_NOT_FOUND", 404);
  if (current.revision !== appliedRevision) return (await alreadyUndone()) ?? refuse("ASSISTANT_UNDO_CONFLICT", 409);

  // The restore below runs only at the revision just checked, so this answer cannot go stale.
  if (!input.confirmReopen && undoCouldReopen(restored, current)) {
    const { status, opensAt, closesAt, capacity } = restored;
    return { ...refuse("REOPEN_CONFIRMATION_REQUIRED", 409), restores: { status, opensAt, closesAt, capacity } };
  }

  const result = await restoreFormVersion({
    clubId: club.id,
    formId: action.formId,
    targetRevision: action.beforeRevision,
    expectedRevision: appliedRevision,
    operationId: action.undoOperationId,
  });
  if (result.ok) {
    await recordQuietly(club.id, action.id, "undone");
    return undone(result.revision, restored.status === "open" && !restored.archived && result.formStatus !== "open");
  }
  if (isUncertain(result)) return UNCONFIRMED;
  if (result.code === "REVISION_CONFLICT") return refuse("ASSISTANT_UNDO_CONFLICT", 409);
  return result.code === "FORM_SLUG_TAKEN" ? { ...result, slug: restored.slug } : result;
}

export type HistoryItem = Pick<AssistantAction, "id" | "formId" | "actorId" | "card" | "status" | "createdAt" | "events"> & {
  /** Applied, and nothing has changed the form since. */
  canUndo: boolean;
};

/** The last 50 change cards that were applied or met a conflict, newest first. Adds any event the log is missing before reading it. */
export async function listHistory(context: SignupsAdminContext, formId: string | null): Promise<HistoryItem[]> {
  const { supabase, club } = context;
  await syncAssistantActions(club.id);
  const [actions, forms] = await Promise.all([
    listAssistantActions(supabase, club.id, formId),
    listForms(supabase, club.id),
  ]);
  const revisions = new Map(forms.map((form) => [form.id, form.revision]));
  // The operation ids and the stored request stay on the server.
  return actions.map(({ id, formId: actionFormId, actorId, card, status, createdAt, events, appliedRevision }) => ({
    id,
    formId: actionFormId,
    actorId,
    card,
    status,
    createdAt,
    events,
    canUndo: status === "applied" && revisions.get(actionFormId) === appliedRevision,
  }));
}
