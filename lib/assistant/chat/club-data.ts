import type { ChatAction } from "@/lib/assistant/chat/answer-shape";
import type { PendingItem, StatusChoice } from "@/lib/assistant/pick-schema";
import { clubToday } from "@/lib/club-time";
import { formDateFromInstant, formatFormMoment } from "@/lib/signups/form-dates";
import {
  FORM_KIND_LABELS,
  type FormFieldDraft,
  type FormPriceDraft,
  type PaymentMethodOption,
  type WaiverOption,
} from "@/lib/signups/forms-schema";
import type { FormDetail } from "@/lib/signups/forms-service";

// Everything Anthropic gets to see about a club, copied one field at a time. A new form field stays out until it is
// added here and to "What the outside companies see" in docs/specs/onzio-assistant-chat.md. Families' data is never in
// it, and neither is any real id: each thing gets a short name that exists in this one request.

export type ChatClub = {
  timeZone: string;
  /** The club's forms that are not archived. */
  forms: readonly FormDetail[];
  waivers: readonly WaiverOption[];
  paymentMethods: readonly PaymentMethodOption[];
};

/** A card staff saw or will see in this visit: what they asked for, kept as picks, and what became of it. */
export type ChatCard = {
  formId: string;
  asked: StatusChoice | readonly PendingItem[];
  outcome: "waiting" | "to_come" | "applied" | "undone" | "skipped" | "blocked" | "conflicted";
  /** Why it was blocked, in our own words. */
  reason?: string;
};

export type ChatTurn =
  | { from: "staff"; text: string }
  | { from: "onzio"; text: string }
  | { from: "card"; card: ChatCard };

export type ChatRequest = {
  now: Date;
  club: ChatClub;
  /** What is still being discussed, oldest first. */
  conversation: readonly ChatTurn[];
  message: string;
};

export type NamedForm = {
  form: FormDetail;
  prices: ReadonlyMap<string, FormPriceDraft & { id: string }>;
  questions: ReadonlyMap<string, FormFieldDraft>;
};
/** What each short name stands for. */
export type Names = {
  forms: ReadonlyMap<string, NamedForm>;
  waivers: ReadonlyMap<string, WaiverOption>;
  paymentMethods: ReadonlyMap<string, PaymentMethodOption>;
};

export function nameEverything(club: ChatClub): Names {
  const named = <T>(prefix: string, items: readonly T[]) => new Map(items.map((item, index) => [`${prefix}${index + 1}`, item]));
  return {
    forms: named("f", club.forms.filter((form) => !form.archived).map((form, index) => ({
      form,
      prices: named(`f${index + 1}.p`, form.draft.prices.filter((price): price is FormPriceDraft & { id: string } => price.id !== null)),
      questions: named(`f${index + 1}.q`, form.draft.fields),
    }))),
    waivers: named("w", club.waivers),
    paymentMethods: named("m", club.paymentMethods),
  };
}

const nameOf = <T>(names: ReadonlyMap<string, T>, fits: (item: T) => boolean) =>
  [...names].find(([, item]) => fits(item))?.[0];

const dollars = (cents: number) => (cents / 100).toFixed(2);

function dayOf(instant: string | null, edge: "open" | "close", timeZone: string): string | null {
  if (instant === null) return null;
  return formDateFromInstant(instant, edge, timeZone) ?? formatFormMoment(instant, timeZone);
}

const STATUS_WORDS = {
  draft: "draft, never opened",
  scheduled: "open, waiting for its first day",
  open: "open",
  closed: "closed",
  closed_by_date: "closed, its last day has passed",
  archived: "archived",
} as const;

function formData(name: string, { form, prices, questions }: NamedForm, names: Names, timeZone: string) {
  const { draft } = form;
  const used = <T extends { id: string }>(all: ReadonlyMap<string, T>, ids: readonly string[]) =>
    [...all].filter(([, item]) => ids.includes(item.id)).map(([short]) => short);
  return {
    form: name,
    title: draft.title,
    link: draft.slug,
    for: FORM_KIND_LABELS[draft.kind],
    status: STATUS_WORDS[form.availability],
    first_day: dayOf(form.opensAt, "open", timeZone),
    last_day: dayOf(form.closesAt, "close", timeZone),
    spots: draft.capacity,
    takes_payment: draft.collect_payment,
    // The database keeps nothing of a free form's prices, so there are none to change.
    prices: draft.collect_payment
      ? [...prices].map(([price, { label, amount_cents, active }]) => ({ price, name: label, dollars: dollars(amount_cents), on: active }))
      : [],
    pay_ways: used(names.paymentMethods, draft.payment_method_ids ?? []),
    questions: [...questions].map(([question, field]) => ({
      question,
      label: field.label,
      type: field.field_type,
      ...(field.field_type === "dropdown" ? { choices: field.options } : {}),
      required: field.required,
      who: field.participant_scope,
    })),
    waivers: used(names.waivers, draft.waiver_ids),
  };
}

/** A pick in the model's own words, so that it can say it again for the next card. */
export function pickAsActions(item: PendingItem, { prices, questions }: NamedForm, names: Names): ChatAction[] {
  const gone = "gone";
  const price = (id: string) => nameOf(prices, (candidate) => candidate.id === id) ?? gone;
  const question = (key: string) => nameOf(questions, (candidate) => candidate.field_key === key) ?? gone;
  const place = (after: string | null | undefined) => (after === undefined ? "end" : after === null ? "start" : question(after));
  switch (item.field) {
    case "title": return [{ do: "title", to: item.value }];
    case "slug": return [{ do: "link", to: item.value }];
    case "capacity":
      return [item.value === null ? { do: "spots", how: "no_limit", number: 0 } : { do: "spots", how: "set", number: item.value }];
    case "openDate": return [{ do: "first_day", to: item.value ?? "none" }];
    case "closeDate": return [{ do: "last_day", to: item.value ?? "none" }];
    case "price.add": return [{ do: "price_add", name: item.label, dollars: dollars(item.amountCents) }];
    case "price.update": {
      const about = price(item.priceId);
      return [
        ...(item.label === undefined ? [] : [{ do: "price_name" as const, item: about, to: item.label }]),
        ...(item.amountCents === undefined ? [] : [{ do: "price_amount" as const, item: about, how: "set" as const, number: dollars(item.amountCents) }]),
        ...(item.active === undefined ? [] : [{ do: item.active ? "price_on" as const : "price_off" as const, item: about }]),
      ];
    }
    case "price.remove": return [{ do: "price_remove", item: price(item.priceId) }];
    case "question.add":
      return [{
        do: "question_add", label: item.label, type: item.type, choices: item.options ?? [], required: item.required, who: item.scope, place: place(item.after),
      }];
    case "question.update": {
      const about = question(item.key);
      return [
        ...(item.label === undefined ? [] : [{ do: "question_label" as const, item: about, to: item.label }]),
        ...(item.options === undefined ? [] : [{ do: "choices_replace" as const, item: about, choices: item.options }]),
        ...(item.required === undefined ? [] : [{ do: item.required ? "question_required" as const : "question_optional" as const, item: about }]),
        ...(item.scope === undefined ? [] : [{ do: "question_who" as const, item: about, to: item.scope }]),
      ];
    }
    case "question.remove": return [{ do: "question_remove", item: question(item.key) }];
    case "question.move": return [{ do: "question_move", item: question(item.key), to: item.last ? "end" : place(item.after) }];
    case "waivers": {
      const waiver = (id: string) => nameOf(names.waivers, (candidate) => candidate.id === id) ?? gone;
      return [
        ...item.add.map((id) => ({ do: "waiver_add" as const, item: waiver(id) })),
        ...item.remove.map((id) => ({ do: "waiver_remove" as const, item: waiver(id) })),
      ];
    }
    case "paymentMethods": {
      const payWay = (id: string) => nameOf(names.paymentMethods, (candidate) => candidate.id === id) ?? gone;
      return [
        ...item.add.map((id) => ({ do: "pay_way_add" as const, item: payWay(id) })),
        ...item.remove.map((id) => ({ do: "pay_way_remove" as const, item: payWay(id) })),
      ];
    }
  }
}

function cardData(card: ChatCard, names: Names) {
  const short = nameOf(names.forms, ({ form }) => form.id === card.formId);
  if (!short) return { form: "no longer available", outcome: card.outcome };
  const named = names.forms.get(short)!;
  return {
    form: short,
    actions: typeof card.asked === "string" ? [{ do: card.asked }] : card.asked.flatMap((item) => pickAsActions(item, named, names)),
    outcome: card.outcome,
    ...(card.reason ? { reason: card.reason } : {}),
  };
}

const DAY_MS = 86_400_000;
const weekday = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "long" });

/** Today and the 13 days after it, so that the model never works out a weekday itself. */
export function nextDays(now: Date, timeZone: string): { day: string; weekday: string }[] {
  const today = Date.parse(`${clubToday(timeZone, now)}T00:00:00Z`);
  return [...Array(14).keys()].map((index) => {
    const at = new Date(today + index * DAY_MS);
    return { day: at.toISOString().slice(0, 10), weekday: weekday.format(at) };
  });
}

/**
 * The days a weekday can mean, worked out here so that the model only looks them up. Two days means it is unclear:
 * a weekday said on that same weekday, and "next Friday" while this week's Friday is still to come.
 */
export function saidDays(days: readonly { day: string; weekday: string }[]): Record<string, string[]> {
  const inWeek = ({ day }: { day: string }) => new Date(`${day}T00:00:00Z`).getUTCDay();
  const today = inWeek(days[0]);
  return Object.fromEntries(days.slice(0, 7).flatMap((first, index) => {
    const both = [first.day, days[index + 7].day];
    // Sunday ends the week that is under way, and starts one when it is today.
    const stillThisWeek = index > 0 && (inWeek(first) || 7) > today;
    return [
      [first.weekday, index === 0 ? both : [first.day]],
      [`next ${first.weekday}`, index === 0 ? [both[1]] : stillThisWeek ? both : [first.day]],
    ];
  }));
}

/**
 * JSON that cannot close the block it stands in: a "<" in a title or a message arrives as its escape, which means
 * the same in JSON.
 */
const block = (tag: string, value: unknown) => `<${tag}>\n${JSON.stringify(value).replaceAll("<", "\\u003c")}\n</${tag}>`;

/** The one user message of a request: the club's settings, what was said before, and the new words. */
export function requestText(request: ChatRequest, names: Names): string {
  const { club, now, conversation, message } = request;
  const days = nextDays(now, club.timeZone);
  return [
    block("days", { today: `${days[0].weekday} ${days[0].day}`, next: days.slice(1).map(({ day, weekday: name }) => `${name} ${day}`), said: saidDays(days) }),
    block("club", {
      waivers: [...names.waivers].map(([waiver, { title, published, archived }]) => ({ waiver, name: title, can_be_added: published && !archived })),
      pay_ways: [...names.paymentMethods].map(([payWay, { label, enabled }]) => ({ pay_way: payWay, name: label, can_be_added: enabled })),
      forms: [...names.forms].map(([name, named]) => formData(name, named, names, club.timeZone)),
    }),
    block("earlier", conversation.map((turn) => (turn.from === "card" ? { card: cardData(turn.card, names) } : { [turn.from]: turn.text }))),
    block("message", message),
  ].join("\n\n");
}
