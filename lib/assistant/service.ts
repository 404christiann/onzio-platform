import type { ShownCard } from "@/lib/assistant/chat-reply";
import { parseAssistantChange } from "@/lib/assistant/change-schema";
import { buildChange, type ChangeRefusal } from "@/lib/assistant/form-change";
import type { PendingItem, PickNames, StatusChoice } from "@/lib/assistant/pick-schema";
import { namesFor, recheckPending, settingsChangeFor, statusChangeFor } from "@/lib/assistant/picker";
import { undoCouldReopen } from "@/lib/assistant/undo";
import type { SignupsAdminContext } from "@/lib/signups/admin-auth";
import {
  createAssistantAction,
  listAssistantActions,
  loadAssistantAction,
  loadOwnAssistantActions,
  recordAssistantOutcome,
  syncAssistantActions,
  type AssistantAction,
  type AssistantActionStatus,
  type ChatCardRequest,
} from "@/lib/signups/assistant-log-service";
import {
  changeFormStatus,
  restoreFormVersion,
  saveFormRequest,
  type FormWriteFailure,
  type FormWriteResult,
} from "@/lib/signups/form-mutations";
import type { PaymentMethodOption, SaveFormRequest, WaiverOption } from "@/lib/signups/forms-schema";
import {
  listForms,
  listWaiverOptions,
  loadFormDetail,
  loadFormState,
  loadFormVersionState,
  loadSpotsTaken,
  type FormDetail,
  type FormVersionState,
} from "@/lib/signups/forms-service";
import { listClubPaymentMethods } from "@/lib/signups/payment-methods-service";
import { signupsErrorMessage } from "@/lib/signups/rpc-errors";

// The Onzio assistant's engine: preview, Apply, Undo and history. It calls the app layer only, never the database:
// form-mutations.ts writes forms and assistant-log-service.ts keeps the log (an architecture test holds it to that).
// Nothing on a form changes before Apply, and Apply sends exactly what the card was made from.

export type Refusal = ChangeRefusal;
export const refuse = (code: string, status: number): Refusal => ({ ok: false, code, status });
export type Previewed = { ok: true; shown: ShownCard };

/** A write whose answer never came. The same call again finds out, because the operation id is stored. */
const isUncertain = (failure: FormWriteFailure) => failure.status >= 500;
const UNCONFIRMED = refuse("ASSISTANT_UNCONFIRMED", 503);

/** One form as it is now, and what its card needs besides. `referencedPriceIds` has to be filled in. */
export type CardBasis = { form: FormDetail; methods: readonly PaymentMethodOption[]; waivers: readonly WaiverOption[]; spotsTaken: number };
type Asked = { formId: string; asked: StatusChoice | PendingItem[]; names: PickNames };

/**
 * The card for what staff asked for, on the form as `basis` has it. What no longer fits is left off and named. A card that
 * can be applied adds one row to the assistant's log; nothing is ever written to the form.
 */
export async function makeCard(
  context: SignupsAdminContext,
  basis: CardBasis,
  input: Asked & { actionId: string; reply?: ChatCardRequest["reply"] },
): Promise<Previewed | Refusal> {
  const { form, methods, waivers, spotsTaken } = basis;
  const { timeZone } = context.portal;
  const { kept, dropped } = typeof input.asked === "string" ? { kept: input.asked, dropped: [] } : recheckPending(input.names, form, input.asked);
  const about = {
    actionId: null, formId: form.id, title: form.draft.title, asked: kept, names: typeof kept === "string" ? input.names : namesFor(form, kept), card: null, reason: null, dropped,
  };
  if (kept.length === 0) return { ok: true, shown: { ...about, asked: input.asked, names: input.names, reason: dropped.join(" "), dropped: [] } };

  const change = parseAssistantChange(typeof kept === "string" ? statusChangeFor(form, kept) : settingsChangeFor({ form, paymentMethods: methods, waivers, timeZone }, kept));
  const built = change ? buildChange(form, change, { methods, waivers, spotsTaken, timeZone }) : refuse("INVALID_ASSISTANT_REQUEST", 400);
  if (!built.ok || !change) {
    const { code, issues } = built as Refusal;
    return { ok: true, shown: { ...about, reason: [signupsErrorMessage(code), ...(issues ?? []).map((issue) => issue.message)].join(" ") } };
  }
  const { card, rpcRequest } = built;
  if (card.blockers.length > 0) return { ok: true, shown: { ...about, card, reason: card.blockers.map((blocker) => blocker.text).join(" ") } };

  const stored = await createAssistantAction(context.club.id, {
    id: input.actionId,
    formId: form.id,
    beforeRevision: form.revision,
    request: { source: "chat", asked: kept, names: about.names, ...(input.reply ? { reply: input.reply } : {}) },
    change,
    rpcRequest,
    card,
  });
  return stored.ok ? { ok: true, shown: { ...about, actionId: stored.data.action_id, card: stored.data.card } } : stored;
}

/** The card an action in the log stands for. Null for one from before the chat. */
export function shownFromLog(action: AssistantAction): ShownCard | null {
  if (action.request.source !== "chat") return null;
  const { asked, names } = action.request;
  return { actionId: action.id, formId: action.formId, title: action.card.formTitle, asked, names, card: action.card, reason: null, dropped: [] };
}

async function cardNow(context: SignupsAdminContext, input: Asked & { actionId: string }): Promise<Previewed | Refusal> {
  const { supabase, club } = context;
  // The form row, with its revision, is read before the rest. If someone saves in between, Apply is refused.
  const [form, methods, waivers, spotsTaken] = await Promise.all([
    loadFormDetail(supabase, club.id, input.formId),
    listClubPaymentMethods(supabase, club.id),
    listWaiverOptions(supabase, club.id),
    loadSpotsTaken(supabase, club.id, input.formId),
  ]);
  return form ? makeCard(context, { form, methods, waivers, spotsTaken }, input) : refuse("FORM_NOT_FOUND", 404);
}

/** The next card of several. The same id again gives the card it gave before. */
export async function previewAsked(context: SignupsAdminContext, input: Asked & { actionId: string }): Promise<Previewed | Refusal> {
  const made = await loadAssistantAction(context.supabase, context.club.id, input.actionId);
  if (!made) return cardNow(context, input);
  const shown = made.actorId === context.userId ? shownFromLog(made) : null;
  return shown ? { ok: true, shown } : refuse("ASSISTANT_ACTION_NOT_FOUND", 404);
}

/**
 * This person's own cards, as they stand. One that still says it is waiting may have been applied without its event, so
 * the log is brought up to date first. Null when one of them is not theirs.
 */
export async function loadCards(context: SignupsAdminContext, ids: readonly string[], mayBeMissing: string): Promise<Map<string, AssistantAction> | null> {
  const { supabase, club, userId } = context;
  const wanted = [...new Set([...ids, mayBeMissing])];
  const load = () => loadOwnAssistantActions(supabase, club.id, userId, wanted);
  let actions = await load();
  if (actions.some((action) => action.status === "previewed")) {
    await syncAssistantActions(club.id);
    actions = await load();
  }
  const byId = new Map(actions.map((action) => [action.id, action]));
  return ids.every((id) => byId.has(id)) ? byId : null;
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
/** The form moved on. `fresh` is what staff asked for on the form as it is now, or the reason there is none. */
export type Conflicted = { ok: false; code: "ASSISTANT_CONFLICT"; status: 409; fresh: Previewed | Refusal };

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
  // Made again from what they asked for: the finished change holds whole lists, which would undo what someone else added.
  const { request } = action;
  const fresh = request.source === "chat"
    ? await cardNow(context, { actionId: crypto.randomUUID(), formId: action.formId, asked: request.asked, names: request.names })
    : refuse("ASSISTANT_ACTION_NOT_FOUND", 404);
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
