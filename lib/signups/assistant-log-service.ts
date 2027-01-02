import type { ToCome } from "@/lib/assistant/chat-reply";
import type { AssistantCard } from "@/lib/assistant/card";
import type { CannotTopic } from "@/lib/assistant/chat/answer-shape";
import type { AssistantChange } from "@/lib/assistant/change-schema";
import type { PendingItem, PickNames, StatusChoice } from "@/lib/assistant/pick-schema";
import { revalidateClub } from "@/lib/revalidate-club";
import { SignupsReadError, type RpcResult } from "@/lib/signups/payment-methods-service";
import { mapSignupsRpcError, type SignupsDatabaseError, type SignupsMappedError } from "@/lib/signups/rpc-errors";
import { createClient } from "@/lib/supabase-server";

// The Onzio assistant's log (20270103120000_signups_assistant_log.sql): onzio.assistant_actions, one row per change
// card, and onzio.assistant_action_events, one row per status. Reads use the signed-in person's own client (staff
// RLS); writes go through the log RPCs, which never write a form and take an outcome only when the form RPC's own
// receipt proves it. Call only after requireSignupsAdminAuthorization. Nothing here belongs in analytics or logs.

type UserClient = Awaited<ReturnType<typeof createClient>>;

export type AssistantActionStatus = "previewed" | "applied" | "undone" | "conflicted";

/**
 * What staff asked for, kept as picks. The message itself is not stored, but words from it that became part of a change are,
 * such as a new title, question, choice or price name. They are stored once the card is shown, applied or not, and stay as
 * long as the club does. Its owners and admins can read them.
 */
export type ChatCardRequest = {
  source: "chat";
  asked: StatusChoice | PendingItem[];
  /** What the prices and questions in it were called. */
  names: PickNames;
  /** On the first card of a message: what else it led to, so that the same message sent again gets the same answer. */
  reply?: { toCome: ToCome[]; already: string[]; cannot: CannotTopic[] };
};
/** Cards from before the chat, made with the lists. */
export type AssistantRequest = ChatCardRequest | { source: "picker"; choices: unknown };

export type AssistantActionEvent = {
  status: AssistantActionStatus;
  afterRevision: number | null;
  actorId: string;
  createdAt: string;
};

export type AssistantAction = {
  id: string;
  formId: string;
  actorId: string;
  request: AssistantRequest;
  change: AssistantChange;
  /** The exact request for the form RPC, sent as it is. */
  rpcRequest: Record<string, unknown>;
  card: AssistantCard;
  beforeRevision: number;
  applyOperationId: string;
  undoOperationId: string;
  createdAt: string;
  status: AssistantActionStatus;
  /** The revision Apply produced, once it is known. */
  appliedRevision: number | null;
  /** Oldest first. */
  events: AssistantActionEvent[];
};

const ACTION_COLUMNS =
  "id, form_id, actor_id, request, change, rpc_request, card, before_revision, apply_operation_id, undo_operation_id, created_at, " +
  "assistant_action_events(status, after_revision, actor_id, created_at)";

// An action moves previewed, applied, undone, or previewed, conflicted.
const STATUS_ORDER: readonly AssistantActionStatus[] = ["previewed", "conflicted", "applied", "undone"];
const rank = (event: AssistantActionEvent) => STATUS_ORDER.indexOf(event.status);

type ActionRow = {
  id: string;
  form_id: string;
  actor_id: string;
  request: AssistantRequest;
  change: AssistantChange;
  rpc_request: Record<string, unknown>;
  card: AssistantCard;
  before_revision: number;
  apply_operation_id: string;
  undo_operation_id: string;
  created_at: string;
  assistant_action_events: { status: AssistantActionStatus; after_revision: number | null; actor_id: string; created_at: string }[];
};

function actionFromRow(row: ActionRow): AssistantAction {
  const events = row.assistant_action_events
    .map((event) => ({
      status: event.status,
      afterRevision: event.after_revision,
      actorId: event.actor_id,
      createdAt: event.created_at,
    }))
    .sort((a, b) => rank(a) - rank(b));
  return {
    id: row.id,
    formId: row.form_id,
    actorId: row.actor_id,
    request: row.request,
    change: row.change,
    rpcRequest: row.rpc_request,
    card: row.card,
    beforeRevision: row.before_revision,
    applyOperationId: row.apply_operation_id,
    undoOperationId: row.undo_operation_id,
    createdAt: row.created_at,
    status: events.at(-1)?.status ?? "previewed",
    appliedRevision: events.find((event) => event.status === "applied")?.afterRevision ?? null,
    events,
  };
}

export async function loadAssistantAction(
  supabase: UserClient,
  clubId: string,
  actionId: string,
): Promise<AssistantAction | null> {
  const { data, error } = await supabase
    .schema("onzio")
    .from("assistant_actions")
    .select(ACTION_COLUMNS)
    .eq("club_id", clubId)
    .eq("id", actionId)
    .maybeSingle();
  if (error) throw new SignupsReadError("assistant_actions");
  return data ? actionFromRow(data as unknown as ActionRow) : null;
}

/** PostgREST takes the ids in the address, which has a longest length. */
const IDS_A_QUERY = 100;

/** These cards, as far as they are this club's and this person's. In no order. */
export async function loadOwnAssistantActions(supabase: UserClient, clubId: string, actorId: string, ids: readonly string[]): Promise<AssistantAction[]> {
  const parts = Array.from({ length: Math.ceil(ids.length / IDS_A_QUERY) }, (_, index) => ids.slice(index * IDS_A_QUERY, (index + 1) * IDS_A_QUERY));
  const results = await Promise.all(parts.map((part) =>
    supabase.schema("onzio").from("assistant_actions").select(ACTION_COLUMNS).eq("club_id", clubId).eq("actor_id", actorId).in("id", part)));
  return results.flatMap(({ data, error }) => {
    if (error) throw new SignupsReadError("assistant_actions");
    return ((data ?? []) as unknown as ActionRow[]).map(actionFromRow);
  });
}

export const ASSISTANT_HISTORY_LIMIT = 50;

/**
 * The club's last 50 change cards, newest first; one form's when given. Cards nobody applied are left out, so that
 * previews cannot push a change that can still be undone off the list.
 */
export async function listAssistantActions(
  supabase: UserClient,
  clubId: string,
  formId: string | null,
): Promise<AssistantAction[]> {
  const query = supabase.schema("onzio").from("assistant_actions")
    .select(`${ACTION_COLUMNS}, outcome:assistant_action_events!inner(status)`)
    .eq("club_id", clubId)
    .in("outcome.status", ["applied", "conflicted"]);
  const { data, error } = await (formId ? query.eq("form_id", formId) : query)
    .order("created_at", { ascending: false })
    .order("id", { ascending: true })
    .limit(ASSISTANT_HISTORY_LIMIT);
  if (error) throw new SignupsReadError("assistant_actions");
  return ((data ?? []) as unknown as ActionRow[]).map(actionFromRow);
}

type LogResult<T> = { ok: true; data: T } | ({ ok: false } & SignupsMappedError);

async function callLogRpc<T>(name: string, args: Record<string, unknown>): Promise<LogResult<T>> {
  const rpcClient = await createClient();
  const { data, error } = (await rpcClient.schema("onzio").rpc(name, args)) as RpcResult<T> & { error: SignupsDatabaseError | null };
  return error || !data
    ? { ok: false, ...mapSignupsRpcError(error, { invalidCode: "INVALID_ASSISTANT_REQUEST" }) }
    : { ok: true, data };
}

/** Stores a change card. Repeating the call with the same id and change returns the first card and adds nothing. */
export function createAssistantAction(
  clubId: string,
  action: Pick<AssistantAction, "id" | "formId" | "beforeRevision" | "request" | "change" | "rpcRequest" | "card">,
) {
  return callLogRpc<{ action_id: string; card: AssistantCard }>("create_assistant_action", {
    p_club_id: clubId,
    p_action_id: action.id,
    p_form_id: action.formId,
    p_before_revision: action.beforeRevision,
    p_request: action.request,
    p_change: action.change,
    p_rpc_request: action.rpcRequest,
    p_card: action.card,
  });
}

/** Records an outcome the database can prove, and returns the revision it produced. Repeating it changes nothing. */
export function recordAssistantOutcome(clubId: string, actionId: string, status: Exclude<AssistantActionStatus, "previewed">) {
  return callLogRpc<{ after_revision: number | null }>("record_assistant_outcome", {
    p_club_id: clubId,
    p_action_id: actionId,
    p_status: status,
  });
}

/**
 * Adds the club's events that are missing because the server stopped between a form write and its log. That write
 * may not have refreshed the public pages either, so this does.
 */
export async function syncAssistantActions(clubId: string): Promise<void> {
  const result = await callLogRpc<{ repaired: number }>("sync_assistant_actions", { p_club_id: clubId });
  // The history still opens with what is stored, and the daily cron repairs the rest.
  if (!result.ok) console.error(JSON.stringify({ event: "signups_assistant.sync_failed", code: result.code }));
  else if (result.data.repaired > 0) revalidateClub(clubId);
}
