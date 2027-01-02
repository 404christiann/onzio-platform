import { z } from "zod";

import { cannotLine, cardReply, chatReply, MAX_OPTIONS, type ChatReply, type ChatTimes, type Picked, type ShownOption, type ToCome } from "@/lib/assistant/chat-reply";
import type { ChatClub, ChatTurn } from "@/lib/assistant/chat/club-data";
import { costOf, mostOf } from "@/lib/assistant/chat/cost";
import { askModel, CHAT_CONFIG, chatClient, CUT_OFF_MS, modelRequest, type ModelResult } from "@/lib/assistant/chat/model";
import { translateAnswer, type ChatOutcome } from "@/lib/assistant/chat/translate";
import { hasCardNumber } from "@/lib/assistant/card-number";
import { askedSchema, pickNamesSchema } from "@/lib/assistant/pick-schema";
import { askedText, namesFor } from "@/lib/assistant/picker";
import { loadCards, makeCard, refuse, shownFromLog, type Refusal } from "@/lib/assistant/service";
import { clubToday, formatClubDate } from "@/lib/club-time";
import type { SignupsAdminContext } from "@/lib/signups/admin-auth";
import type { AssistantAction } from "@/lib/signups/assistant-log-service";
import { beginAiCall, settleAiCall } from "@/lib/signups/assistant-spend-service";
import { isFormDate } from "@/lib/signups/form-dates";
import { formatCents } from "@/lib/signups/forms-schema";
import { listReferencedPriceIds, listWaiverOptions, loadFormDetails, loadSpotsTaken } from "@/lib/signups/forms-service";
import { listClubPaymentMethods } from "@/lib/signups/payment-methods-service";

// One message of the chat (docs/specs/onzio-assistant-chat.md): read the club's forms once, ask the AI once, and make the
// card from that same read. What staff typed is in memory here and in the request to Anthropic, and nowhere else: nothing
// in this file logs it, stores it or puts it in an error.

/** A pasted list of families is longer than this. */
export const MAX_MESSAGE = 2_000;
/** Everything still being discussed, so that a script can't grow one conversation forever. */
const MAX_CONVERSATION = 20_000;
/** The route's own longest time. After that the server is gone, and a message that had no answer may run again. */
export const GIVE_UP_AFTER_SECONDS = 60;

const uuid = z.uuid().transform((id) => id.toLowerCase());
const key = z.string().min(1).max(80);
const picked = z.discriminatedUnion("about", [
  z.strictObject({ about: z.literal("form"), formId: uuid }),
  z.strictObject({ about: z.literal("price"), formId: uuid, priceId: uuid }),
  z.strictObject({ about: z.literal("question"), formId: uuid, key }),
  z.strictObject({ about: z.literal("waiver"), waiverId: uuid }),
  z.strictObject({ about: z.literal("pay_way"), methodId: uuid }),
  z.strictObject({ about: z.literal("day"), day: z.string().refine(isFormDate) }),
]) satisfies z.ZodType<Picked>;
const text = z.string().trim().min(1);
const said = z.union([z.strictObject({ text }), z.strictObject({ picked })]);
const turn = z.union([
  z.strictObject({ from: z.literal("staff"), text }),
  z.strictObject({ from: z.literal("staff"), picked }),
  z.strictObject({ from: z.literal("onzio"), text }),
  /** A card in the log. Only the screen knows that staff skipped it. */
  z.strictObject({ from: z.literal("card"), actionId: uuid, skipped: z.literal(true).optional() }),
  /** One that is not in the log. */
  z.strictObject({ from: z.literal("card"), formId: uuid, asked: askedSchema, names: pickNamesSchema, outcome: z.enum(["blocked", "to_come", "skipped"]), reason: text.optional() }),
]);
const inputSchema = z.strictObject({ messageId: uuid, said, turns: z.array(turn) });

/** What the screen sends. */
export type ChatTurnSent = z.input<typeof turn>;
export type ChatSent = z.input<typeof inputSchema>;
type Said = z.output<typeof said>;

/** What a tapped answer is called, with its short name in this request, so the AI can't take it for another one. */
function pickedWords(choice: Picked, club: ChatClub): string | null {
  const at = (index: number) => (index < 0 ? null : index);
  const formIndex = "formId" in choice ? at(club.forms.findIndex((form) => form.id === choice.formId)) : null;
  const form = formIndex === null ? null : club.forms[formIndex];
  switch (choice.about) {
    case "form": return form && `${form.draft.title} (f${formIndex! + 1})`;
    case "price": {
      const index = form?.draft.prices.filter((price) => price.id !== null).findIndex((price) => price.id === choice.priceId) ?? -1;
      return index < 0 ? null : `${form!.draft.prices.find((price) => price.id === choice.priceId)!.label} (f${formIndex! + 1}.p${index + 1})`;
    }
    case "question": {
      const index = form?.draft.fields.findIndex((field) => field.field_key === choice.key) ?? -1;
      return index < 0 ? null : `${form!.draft.fields[index].label} (f${formIndex! + 1}.q${index + 1})`;
    }
    case "waiver": {
      const index = club.waivers.findIndex((waiver) => waiver.id === choice.waiverId);
      return index < 0 ? null : `${club.waivers[index].title} (w${index + 1})`;
    }
    case "pay_way": {
      const index = club.paymentMethods.findIndex((method) => method.id === choice.methodId);
      return index < 0 ? null : `${club.paymentMethods[index].label} (m${index + 1})`;
    }
    case "day": return `${formatClubDate(choice.day, "weekday-long")} (${choice.day})`;
  }
}

function shownOption(choice: Picked, club: ChatClub, now: Date): ShownOption {
  const form = "formId" in choice ? club.forms.find((candidate) => candidate.id === choice.formId)! : null;
  const show = (label: string, detail: string | null = null): ShownOption => ({ picked: choice, label, detail, status: null });
  switch (choice.about) {
    case "form": return { ...show(form!.draft.title, `/signup/${form!.draft.slug}`), status: form!.availability };
    case "price": {
      const price = form!.draft.prices.find((candidate) => candidate.id === choice.priceId)!;
      return show(`${price.label}, ${formatCents(price.amount_cents)}`, form!.draft.title);
    }
    case "question": return show(form!.draft.fields.find((field) => field.field_key === choice.key)!.label, form!.draft.title);
    case "waiver": return show(club.waivers.find((waiver) => waiver.id === choice.waiverId)!.title);
    case "pay_way": return show(club.paymentMethods.find((method) => method.id === choice.methodId)!.label);
    case "day": return show(`${formatClubDate(choice.day, "weekday-long")}`, choice.day === clubToday(club.timeZone, now) ? "Today" : null);
  }
}

const LOG_OUTCOME = { previewed: "waiting", applied: "applied", undone: "undone", conflicted: "conflicted" } as const;

function turnForModel(sent: z.output<typeof turn>, cards: ReadonlyMap<string, AssistantAction>, club: ChatClub): ChatTurn {
  if (sent.from === "onzio") return { from: "onzio", text: sent.text };
  if (sent.from === "staff") return { from: "staff", text: "text" in sent ? sent.text : pickedWords(sent.picked, club) ?? "Something that is gone" };
  if (!("actionId" in sent)) {
    const { formId, asked, outcome, reason } = sent;
    return { from: "card", card: { formId, asked, outcome, ...(reason ? { reason } : {}) } };
  }
  const action = cards.get(sent.actionId)!;
  // Cards from before the chat have no picks. They are never part of a visit to this screen.
  const asked = action.request.source === "chat" ? action.request.asked : [];
  const outcome = sent.skipped && action.status === "previewed" ? "skipped" : LOG_OUTCOME[action.status];
  return { from: "card", card: { formId: action.formId, asked, outcome } };
}

/** What the call cost, or null when nobody knows. A request Anthropic turned away costs nothing. */
function costOfResult(result: ModelResult): number | null {
  if ("usage" in result) return Math.ceil(costOf(CHAT_CONFIG.model, result.usage) * 1_000_000);
  return result.reason === "no_answer" ? null : 0;
}

const event = (name: string, details: Record<string, string | number | null>) => JSON.stringify({ event: `signups_assistant.${name}`, ...details });

export type ChatDeps = {
  client: ReturnType<typeof chatClient>;
  now: Date;
  /** Runs after the answer was sent. */
  later: (work: () => Promise<void>) => void;
};

export async function answerMessage(
  context: SignupsAdminContext,
  body: unknown,
  deps: ChatDeps,
): Promise<{ ok: true; reply: ChatReply } | Refusal> {
  const parsed = inputSchema.safeParse(body);
  if (!parsed.success) return refuse("INVALID_ASSISTANT_REQUEST", 400);
  const { messageId, said: words, turns } = parsed.data;
  if ("text" in words && words.text.length > MAX_MESSAGE) return refuse("ASSISTANT_MESSAGE_TOO_LONG", 422);
  const typed = [words, ...turns.filter((item) => item.from === "staff")].flatMap((item) => ("text" in item ? [item.text] : []));
  if (typed.some(hasCardNumber)) return refuse("ASSISTANT_CARD_NUMBER", 422);
  if (JSON.stringify([words, turns]).length > MAX_CONVERSATION) return refuse("ASSISTANT_CONVERSATION_TOO_LONG", 422);

  const { supabase, club, userId, portal } = context;
  const times: ChatTimes = { read: 0, limits: 0, model: 0, card: 0 };
  let mark = performance.now();
  const took = (step: keyof ChatTimes) => {
    const at = performance.now();
    times[step] = Math.round(at - mark);
    mark = at;
  };

  const [forms, waivers, paymentMethods, cards] = await Promise.all([
    loadFormDetails(supabase, club.id),
    listWaiverOptions(supabase, club.id),
    listClubPaymentMethods(supabase, club.id),
    loadCards(context, turns.flatMap((item) => ("actionId" in item ? [item.actionId] : [])), messageId),
  ]);
  took("read");
  if (!cards) return refuse("ASSISTANT_ACTION_NOT_FOUND", 404);
  // The same message again, when its card was made: no second call to the AI.
  const made = cards.get(messageId);
  const shown = made && shownFromLog(made);
  if (made && shown) {
    const { toCome = [], already = [], cannot = [] } = made.request.source === "chat" ? made.request.reply ?? {} : {};
    return { ok: true, reply: cardReply(shown, toCome, { already, cannot: cannot.map((topic) => cannotLine(topic)) }) };
  }

  const chatClub: ChatClub = { timeZone: portal.timeZone, forms, waivers, paymentMethods };
  const message = "text" in words ? words.text : pickedWords(words.picked, chatClub);
  if (message === null) return refuse("ASSISTANT_OPTION_GONE", 409);
  const request = { now: deps.now, club: chatClub, conversation: turns.map((item) => turnForModel(item, cards, chatClub)), message };

  if (!deps.client) {
    console.error(event("chat_failed", { reason: "no_key", status: null }));
    return refuse("ASSISTANT_DOWN", 503);
  }
  const start = await beginAiCall({
    clubId: club.id, messageId, userId, giveUpAfterSeconds: GIVE_UP_AFTER_SECONDS,
    most: Math.ceil(mostOf(CHAT_CONFIG.model, modelRequest(request, CHAT_CONFIG).body) * 1_000_000),
  });
  took("limits");
  if (start.status !== "started") {
    return start.status === "in_progress" ? refuse("ASSISTANT_STILL_THINKING", 409) : refuse(start.status === "club_limit" ? "ASSISTANT_CLUB_LIMIT" : "ASSISTANT_TOTAL_LIMIT", 429);
  }
  if (start.half) console.warn(event("spend_half", { limit: start.half }));

  const ask = () => askModel(deps.client!, request, CHAT_CONFIG, { timeoutMs: CUT_OFF_MS });
  let result = await ask();
  // Turned away at once because Anthropic is busy, which costs nothing, so the amount taken still covers the next try.
  if (!result.ok && result.reason === "busy") result = await ask();
  took("model");
  const cost = costOfResult(result);
  deps.later(() => settleAiCall(club.id, start.callId, cost));

  if (!result.ok && !("usage" in result)) {
    console.error(event("chat_failed", { reason: result.reason, status: result.status }));
    return result.reason === "out_of_money" ? refuse("ASSISTANT_OUT_OF_CREDIT", 503) : refuse("ASSISTANT_DOWN", 503);
  }
  const outcome: ChatOutcome = result.ok ? translateAnswer(result.answer, result.names, chatClub) : { kind: "unusable", problem: result.reason };
  const extra = { times, half: start.half };
  switch (outcome.kind) {
    case "unusable":
      console.warn(event("chat_unusable", { reason: outcome.problem }));
      return { ok: true, reply: chatReply({ kind: "unclear", text: "I didn't get that. Can you say it another way?", ...extra }) };
    case "cannot":
      return { ok: true, reply: chatReply({ kind: "cannot", text: "", cannot: outcome.cannot.map(({ topic, part }) => cannotLine(topic, part)), ...extra }) };
    case "question": {
      const options = outcome.options.map((option) => shownOption(option, chatClub, deps.now));
      return { ok: true, reply: chatReply({
        kind: "question", text: outcome.text, options: options.slice(0, MAX_OPTIONS), more: Math.max(0, options.length - MAX_OPTIONS),
        cannot: outcome.cannot.map(({ topic, part }) => cannotLine(topic, part)), ...extra,
      }) };
    }
    case "cards": {
      const { already } = outcome;
      const cannot = outcome.cannot.map(({ topic, part }) => cannotLine(topic, part));
      const [first, ...rest] = outcome.cards.map(({ formId, asked }): ToCome => {
        const form = forms.find((candidate) => candidate.id === formId)!;
        const names = typeof asked === "string" ? { prices: {}, questions: {} } : namesFor(form, asked);
        return { formId, asked, names, title: form.draft.title, text: askedText(names, asked) };
      });
      if (!first) {
        const replyText = already.length > 0 ? "Nothing to change." : "Okay, I left that out.";
        return { ok: true, reply: chatReply({ kind: "nothing", text: replyText, already, cannot, replaces: true, ...extra }) };
      }
      const [spotsTaken, referencedPriceIds] = await Promise.all([
        loadSpotsTaken(supabase, club.id, first.formId),
        listReferencedPriceIds(supabase, club.id, first.formId),
      ]);
      const form = { ...forms.find((candidate) => candidate.id === first.formId)!, referencedPriceIds };
      // The words that name a part it can't do are staff's own, so only the topic is stored.
      const card = await makeCard(context, { form, methods: paymentMethods, waivers, spotsTaken }, {
        ...first, actionId: messageId, reply: { toCome: rest, already, cannot: outcome.cannot.map(({ topic }) => topic) },
      });
      took("card");
      return card.ok ? { ok: true, reply: cardReply(card.shown, rest, { already, cannot, ...extra }) } : card;
    }
  }
}
