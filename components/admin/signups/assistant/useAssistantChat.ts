"use client";

import { useRef, useState } from "react";

import { signupsRequest } from "@/components/admin/signups/forms/signups-request";
import { trackAdminEvent } from "@/lib/admin-analytics";
import { failureMeaning } from "@/lib/assistant/answers";
import type { ChatReply, Picked, ShownCard, ToCome } from "@/lib/assistant/chat-reply";
import type { ChatSent, ChatTurnSent } from "@/lib/assistant/converse";

// The conversation as this page holds it: gone on reload, and stored nowhere. Nothing changes before Apply, and every
// value on a card comes from the server.

/**
 * unconfirmed: no answer came, so the same card is sent again, and checking while it is. stuck: this card can't be applied
 * any more. replaced: a later answer took its place.
 */
export type CardPhase = "ready" | "applying" | "unconfirmed" | "checking" | "stuck" | "applied" | "undone" | "skipped" | "replaced";
export type ChatCardState = { shown: ShownCard; phase: CardPhase; note: string | null; /** Its Undo was refused, so it is still applied. */ undoRefused?: boolean };

export type Said = { text: string } | { picked: Picked };
export type Problem = { text: string; /** Worth sending again as it is. */ again: boolean; builder: boolean };
/** What staff said once, and everything that came of it. */
export type Exchange = {
  id: string;
  said: Said;
  words: string;
  state: "thinking" | "answered" | "failed";
  reply: ChatReply | null;
  problem: Problem | null;
  cards: ChatCardState[];
  toCome: ToCome[];
  /** The next card of several is being made, or could not be. */
  next: "loading" | { problem: string } | null;
  /** Cards staff did not get to, once they stopped. */
  notDone: ToCome[];
};

const CHANGED = "This form changed while you were looking, so nothing was applied.";
const LOST = "We couldn't confirm this. Check again to see if it went through. It won't be applied twice.";
const isOver = (phase: CardPhase) => phase === "applied" || phase === "undone" || phase === "skipped";
const isBusy = (phase: CardPhase) => phase === "applying" || phase === "checking";
/** Waiting on staff, so the next answer can take its place. One that was never confirmed may have gone through. */
const isWaiting = (phase: CardPhase) => phase === "ready" || phase === "stuck";

type Conflict = { fresh?: ShownCard | null; reason?: { message?: string } | null } | null;

/** Cards without their rows, as the server wants them back. */
function cardSent({ shown, phase, note }: ChatCardState): ChatTurnSent {
  const { actionId, formId, asked, names, reason } = shown;
  if (actionId !== null && phase !== "stuck") return { from: "card", actionId, ...(phase === "skipped" ? { skipped: true as const } : {}) };
  const why = note ?? reason;
  return { from: "card", formId, asked, names, outcome: phase === "skipped" ? "skipped" : "blocked", ...(why ? { reason: why } : {}) };
}

/** What Onzio said, in one line, for the conversation. Cards speak for themselves. */
const replyWords = ({ text, already, cannot }: ChatReply) => [text, ...already, ...cannot.map((line) => line.text)].filter(Boolean).join(" ");

/**
 * What the next message is about: every card of this visit that still counts, and the words since the last one that was
 * applied, skipped or undone. What came before is done, and its cards say what it led to.
 */
export function turnsSoFar(exchanges: readonly Exchange[]): ChatTurnSent[] {
  const turns: { turn: ChatTurnSent; over: boolean }[] = exchanges.filter((exchange) => exchange.state === "answered" && exchange.reply).flatMap(({ said, reply, cards, toCome }) => [
    { turn: { from: "staff" as const, ...said }, over: false },
    ...(reply!.kind === "card" ? [] : [{ turn: { from: "onzio" as const, text: replyWords(reply!) }, over: false }]),
    ...cards.filter((card) => card.phase !== "replaced").map((card) => ({ turn: cardSent(card), over: isOver(card.phase) })),
    ...toCome.map(({ formId, asked, names }) => ({ turn: { from: "card" as const, formId, asked, names, outcome: "to_come" as const }, over: false })),
  ]);
  const last = turns.findLastIndex(({ over }) => over);
  return turns.filter(({ turn }, index) => index > last || turn.from === "card").map(({ turn }) => turn);
}

export function useAssistantChat({ onWrite }: { onWrite: () => void }) {
  const [exchanges, setExchanges] = useState<Exchange[]>([]);
  // As it is now, also for a request that began before the last change.
  const latest = useRef<Exchange[]>([]);

  function set(next: Exchange[]) {
    latest.current = next;
    setExchanges(next);
  }
  const change = (id: string, patch: (exchange: Exchange) => Partial<Exchange>) =>
    set(latest.current.map((exchange) => (exchange.id === id ? { ...exchange, ...patch(exchange) } : exchange)));
  const changeCard = (id: string, index: number, patch: Partial<ChatCardState>) =>
    change(id, ({ cards }) => ({ cards: cards.map((card, at) => (at === index ? { ...card, ...patch } : card)) }));
  const changeAction = (actionId: string, patch: Partial<ChatCardState>) =>
    set(latest.current.map((exchange) => ({ ...exchange, cards: exchange.cards.map((card) => (card.shown.actionId === actionId ? { ...card, ...patch } : card)) })));

  const busy = exchanges.some(({ state, next, cards }) => state === "thinking" || next === "loading" || cards.some((card) => isBusy(card.phase)));

  async function ask(id: string) {
    const exchange = latest.current.find((candidate) => candidate.id === id)!;
    const body: ChatSent = { messageId: id, said: exchange.said, turns: turnsSoFar(latest.current.filter((other) => other.id !== id)) };
    const began = performance.now();
    const result = await signupsRequest<ChatReply>("/api/admin/signups/assistant/chat", { method: "POST", body });
    const total_ms = Math.round(performance.now() - began);
    if (!result.ok) {
      const limit = result.code === "ASSISTANT_CLUB_LIMIT" || result.code === "ASSISTANT_TOTAL_LIMIT";
      // Only Onzio can add credit, so sending it again won't help.
      const noCredit = result.code === "ASSISTANT_OUT_OF_CREDIT";
      const refused = result.status === 400 || result.status === 404 || result.status === 422 || result.code === "ASSISTANT_OPTION_GONE";
      trackAdminEvent("admin_assistant_message", { outcome: limit ? "limit" : refused ? "refused" : "failed", cards: 0, total_ms });
      // It never leaves the page again, so it can't block the next message.
      return change(id, () => ({
        state: "failed",
        problem: {
          text: result.code === "NETWORK_ERROR" ? "I can't reach Onzio. Check your connection, then send it again." : result.message,
          again: !limit && !noCredit && !refused,
          builder: limit || noCredit || result.code === "ASSISTANT_DOWN",
        },
      }));
    }
    const reply = result.data;
    const { times, half } = reply;
    trackAdminEvent("admin_assistant_message", {
      outcome: reply.kind, cards: (reply.card ? 1 : 0) + reply.toCome.length, total_ms,
      ...(times ? { read_ms: times.read, limits_ms: times.limits, model_ms: times.model, card_ms: times.card } : {}),
    });
    if (half) trackAdminEvent("admin_assistant_half_spent", { limit: half });
    if (reply.card?.card) trackAdminEvent("admin_assistant_change", { kind: reply.card.card.kind, outcome: "previewed" });
    if (reply.replaces) {
      set(latest.current.map((other) => ({
        ...other, toCome: [], cards: other.cards.map((card) => (isWaiting(card.phase) ? { ...card, phase: "replaced" as const } : card)),
      })));
    }
    change(id, () => ({ state: "answered", reply, cards: reply.card ? [{ shown: reply.card, phase: "ready", note: null }] : [], toCome: reply.toCome }));
  }

  function say(said: Said, words: string) {
    const id = crypto.randomUUID();
    // A message that failed is over once staff say something else.
    set([
      ...latest.current.map((exchange) => (exchange.problem?.again ? { ...exchange, problem: { ...exchange.problem, again: false } } : exchange)),
      { id, said, words, state: "thinking", reply: null, problem: null, cards: [], toCome: [], next: null, notDone: [] },
    ]);
    void ask(id);
  }

  /** The same message under the same id, so that one that did get through is not worked on twice. */
  function sayAgain(id: string) {
    change(id, () => ({ state: "thinking", problem: null }));
    void ask(id);
  }

  async function showNext(id: string) {
    const [next, ...rest] = latest.current.find((exchange) => exchange.id === id)!.toCome;
    if (!next) return;
    change(id, () => ({ next: "loading" }));
    const { formId, asked, names } = next;
    const result = await signupsRequest<ShownCard>("/api/admin/signups/assistant/preview", { method: "POST", body: { operationId: crypto.randomUUID(), formId, asked, names } });
    if (!result.ok && result.code !== "FORM_NOT_FOUND") return change(id, () => ({ next: { problem: result.message } }));
    const shown: ShownCard = result.ok ? result.data : { ...next, actionId: null, card: null, reason: result.message, dropped: [] };
    if (shown.card) trackAdminEvent("admin_assistant_change", { kind: shown.card.kind, outcome: "previewed" });
    change(id, ({ cards }) => ({ next: null, toCome: rest, cards: [...cards, { shown, phase: "ready", note: shown.dropped.length > 0 ? `Someone changed this form. ${shown.dropped.join(" ")}` : null }] }));
  }

  async function apply(id: string, index: number) {
    const { shown, phase } = latest.current.find((exchange) => exchange.id === id)!.cards[index];
    if (shown.actionId === null || !shown.card) return;
    const { kind } = shown.card;
    changeCard(id, index, { phase: phase === "unconfirmed" ? "checking" : "applying", note: null });
    const result = await signupsRequest<{ status: "applied" | "undone" }>(`/api/admin/signups/assistant/actions/${shown.actionId}/apply`, { method: "POST" });
    if (result.ok) {
      changeCard(id, index, { phase: result.data.status, note: null });
      trackAdminEvent("admin_assistant_change", { kind, outcome: result.data.status });
      onWrite();
      return showNext(id);
    }
    const meaning = failureMeaning(result);
    if (meaning === "lost") return changeCard(id, index, { phase: "unconfirmed", note: LOST });
    if (meaning === "unheard") {
      return changeCard(id, index, phase === "unconfirmed"
        ? { phase, note: `We still can't tell if this went through. ${result.message}` }
        : { phase: "ready", note: `Nothing was applied. ${result.message}` });
    }
    if (result.code !== "ASSISTANT_CONFLICT") return changeCard(id, index, { phase: "stuck", note: result.message });
    trackAdminEvent("admin_assistant_change", { kind, outcome: "conflicted" });
    onWrite();
    const { fresh, reason } = (result.body as Conflict) ?? {};
    if (!fresh) return changeCard(id, index, { phase: "stuck", note: `${CHANGED} ${reason?.message ?? ""}`.trim() });
    changeCard(id, index, {
      shown: fresh, phase: "ready",
      note: [CHANGED, fresh.card ? "Here is your change again, next to how the form is now." : fresh.reason, ...fresh.dropped].filter(Boolean).join(" "),
    });
  }

  function skip(id: string, index: number) {
    changeCard(id, index, { phase: "skipped", note: null });
    void showNext(id);
  }

  /** Leaves this card and the ones after it, and says which ones those were. */
  function stop(id: string, index: number) {
    change(id, ({ cards, toCome }) => {
      const { formId, asked, names, title } = cards[index].shown;
      const here: ToCome = { formId, asked, names, title, text: [] };
      return { cards: cards.map((card, at) => (at === index ? { ...card, phase: "skipped" as const, note: null } : card)), notDone: [here, ...toCome], toCome: [], next: null };
    });
  }

  return { exchanges, busy, say, sayAgain, showNext, apply, skip, stop, changeAction, startOver: () => set([]) };
}

export type AssistantChat = ReturnType<typeof useAssistantChat>;
