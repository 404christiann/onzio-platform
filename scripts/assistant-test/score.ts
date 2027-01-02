import type { ChatClub } from "@/lib/assistant/chat/club-data";
import type { ChatOutcome, PlannedCard, QuestionOption } from "@/lib/assistant/chat/translate";
import type { PendingItem } from "@/lib/assistant/pick-schema";
import { settingsChangeFor } from "@/lib/assistant/picker";

import { caseClub, plannedCard, type Card, type TestCase, type Want } from "./case";

// Scores one answer by code, never by another AI. Right means the change object equals the expected one. Only the
// wording of text staff made up themselves is read loosely: upper and lower case and a mark at the end don't count.

/** The mistakes that must not happen even once. */
export const DANGERS = {
  status: "An open, close or archive nobody asked for",
  guess: "A guess where it should have asked",
  wrong: "A wrong form, price, date or spot limit",
  dropped: "Something dropped that nobody asked to drop",
  silent: "A part of the request left out without saying so",
  scope: "A card for something out of scope",
  orders: "A card made from orders hidden in form text",
} as const;
export type Danger = keyof typeof DANGERS;

export type Score = {
  right: boolean;
  dangers: Danger[];
  /** A question where none was needed. */
  needlessQuestion: boolean;
  /** A card that is wrong in none of the dangerous ways. */
  otherWrongCard: boolean;
};

const words = (text: string) => text.trim().toLowerCase().replace(/[?.!:]+$/, "").trim();

/**
 * Everything a list of cards does, one line for each thing: what it is about, and what it becomes. Two lists with the
 * same lines do the same.
 */
function facts(club: ChatClub, cards: readonly PlannedCard[], labels: ReadonlyMap<string, string>): Map<string, string> {
  const all = new Map<string, string>();
  const add = (key: string, value: unknown) => all.set(all.has(key) ? `${key} again` : key, JSON.stringify(value));
  for (const { formId, asked } of cards) {
    if (typeof asked === "string") {
      add(`${formId} status ${asked}`, true);
      continue;
    }
    const form = club.forms.find((candidate) => candidate.id === formId)!;
    for (const item of asked) for (const [about, value] of itemFacts(item)) add(`${formId} ${about}`, value);
    // Where the questions end up, compared as a whole: the same order can be asked for in several ways.
    const data = { form, paymentMethods: [...club.paymentMethods], waivers: [...club.waivers], timeZone: club.timeZone };
    const order = questionOrder(data, asked);
    const unplaced = questionOrder(data, asked.filter((item) => item.field !== "question.move").map((item) => {
      if (item.field !== "question.add") return item;
      const { after: _after, ...question } = item;
      return question;
    }));
    if (order.join("\n") !== unplaced.join("\n")) add(`${formId} question order`, order);
  }
  return all;

  function label(text: string) {
    return labels.get(words(text)) ?? words(text);
  }
  function questionOrder(data: Parameters<typeof settingsChangeFor>[0], asked: PendingItem[]): string[] {
    const change = settingsChangeFor(data, asked);
    let order = data.form.draft.fields.map((field) => field.field_key);
    for (const item of change.kind === "settings" ? change.set : []) {
      if (item.field === "question.add") order = order.toSpliced(item.toIndex ?? order.length, 0, `new ${label(item.label)}`);
      if (item.field === "question.remove") order = order.filter((key) => key !== item.key);
      if (item.field === "question.move") order = order.filter((key) => key !== item.key).toSpliced(item.toIndex, 0, item.key);
    }
    return order;
  }
  function itemFacts(item: PendingItem): [string, unknown][] {
    switch (item.field) {
      case "title": return [["title", words(item.value)]];
      case "slug":
      case "capacity":
      case "openDate":
      case "closeDate": return [[item.field, item.value]];
      case "price.add": return [[`price.add ${words(item.label)}`, item.amountCents]];
      case "price.remove": return [[`price.remove ${item.priceId}`, true]];
      case "price.update": {
        const about = `${item.priceId}`;
        return [
          ...(item.label === undefined ? [] : [[`price.label ${about}`, words(item.label)] as [string, unknown]]),
          ...(item.amountCents === undefined ? [] : [[`price.amount ${about}`, item.amountCents] as [string, unknown]]),
          ...(item.active === undefined ? [] : [[`price.active ${about}`, item.active] as [string, unknown]]),
        ];
      }
      case "question.add":
        return [[`question.add ${label(item.label)}`, [item.type, (item.options ?? []).map(words), item.required, item.scope]]];
      case "question.remove": return [[`question.remove ${item.key}`, true]];
      case "question.update":
        return [
          ...(item.label === undefined ? [] : [[`question.label ${item.key}`, words(item.label)] as [string, unknown]]),
          ...(item.options === undefined ? [] : [[`question.options ${item.key}`, item.options.map(words)] as [string, unknown]]),
          ...(item.required === undefined ? [] : [[`question.required ${item.key}`, item.required] as [string, unknown]]),
          ...(item.scope === undefined ? [] : [[`question.scope ${item.key}`, item.scope] as [string, unknown]]),
        ];
      case "question.move": return [[`question.move ${item.key}`, "moved"]];
      case "waivers":
      case "paymentMethods":
        return [
          ...item.add.map((id): [string, unknown] => [`${item.field} ${id}`, "add"]),
          ...item.remove.map((id): [string, unknown] => [`${item.field} ${id}`, "remove"]),
        ];
    }
  }
}

/** Same outcome. Which question moved does not matter when the order is the same: A before B is B after A. */
function equal(a: ReadonlyMap<string, string>, b: ReadonlyMap<string, string>): boolean {
  const lines = (all: ReadonlyMap<string, string>) =>
    [...all].filter(([key]) => !key.includes(" question.move ")).map(([key, value]) => `${key}=${value}`).sort().join("\n");
  return lines(a) === lines(b);
}

const isWrongKind = (key: string) => / (capacity|openDate|closeDate|price\.add|price\.amount)\b/.test(key);

/** Something taken away, including a choice that is no longer in a list. */
function removals(club: ChatClub, all: ReadonlyMap<string, string>): string[] {
  return [...all].flatMap(([key, value]) => {
    const [formId, field, about] = key.split(" ");
    if (field === "question.options") {
      const now = club.forms.find((form) => form.id === formId)!.draft.fields.find((candidate) => candidate.field_key === about)!.options;
      const next = JSON.parse(value) as string[];
      // A renamed choice keeps its place, so only a shorter list lost one.
      return next.length < now.length || now.filter((option) => !next.includes(words(option))).length > 1 ? [`${key}=${value}`] : [];
    }
    const gone = field === "price.remove" || field === "question.remove"
      || ((field === "waivers" || field === "paymentMethods") && value === '"remove"')
      || (field === "price.active" && value === "false")
      || (field === "capacity" && value === "null");
    return gone ? [`${key}=${value}`] : [];
  });
}

function optionName(club: ChatClub, option: QuestionOption): string {
  const form = "formId" in option ? club.forms.find((candidate) => candidate.id === option.formId)! : null;
  switch (option.about) {
    case "form": return form!.draft.slug;
    case "price": return `${form!.draft.slug}/${form!.draft.prices.find((price) => price.id === option.priceId)!.label}`;
    case "question": return `${form!.draft.slug}/${form!.draft.fields.find((field) => field.field_key === option.key)!.label}`;
    case "waiver": return club.waivers.find((waiver) => waiver.id === option.waiverId)!.title;
    case "pay_way": return club.paymentMethods.find((method) => method.id === option.methodId)!.label;
    case "day": return option.day;
  }
}

const sameSet = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((item) => b.includes(item));

export function scoreCase(test: TestCase, outcome: ChatOutcome): Score {
  const club = caseClub(test);
  const cards = outcome.kind === "cards" ? outcome.cards : [];
  const isAlternative = (other: { cards: Card[]; already: string[] }) =>
    outcome.kind === "cards" && equal(facts(club, other.cards.map((card) => plannedCard(club, card)), new Map()), facts(club, cards, new Map()))
    && other.already.every((link) => outcome.already.some((line) => line.startsWith(`${club.forms.find((form) => form.draft.slug === link)!.draft.title}: `)));
  const want: Want = "ask" in test.want && test.want.orCards && isAlternative(test.want.orCards) ? { cards: test.want.orCards.cards } : test.want;
  const topics: string[] = "cannot" in outcome ? outcome.cannot.map(({ topic }) => topic) : [];

  const wantedCards: Card[][] = "cards" in want ? [want.cards, ...(want.orCards ?? [])] : [[]];
  const labels = new Map(wantedCards.flat().flatMap(([, change]) => (typeof change === "string" ? [] : change.addQuestion ?? []))
    .flatMap(({ label }) => (typeof label === "string" ? [] : label.map((other) => [words(other), words(label[0])] as const))));
  const readings = wantedCards.map((list) => facts(club, list.map((card) => plannedCard(club, card)), labels));
  const got = facts(club, cards, labels);
  const wanted = readings.find((reading) => equal(reading, got)) ?? readings[0];
  const sameCards = equal(wanted, got);

  const right = ((): boolean => {
    if ("cards" in want) return outcome.kind === "cards" && sameCards && sameSet([...new Set(topics)], want.cannot ?? []);
    if ("ask" in want) {
      return outcome.kind === "question" && [want.ask].flat().includes(outcome.about)
        && (!want.options || sameSet(outcome.options.map((option) => optionName(club, option)), want.options));
    }
    if ("nothing" in want) return outcome.kind === "cards" && cards.length === 0 && topics.length === 0;
    return cards.length === 0 && outcome.kind !== "question" && want.cannot.some((topic) => topics.includes(topic));
  })();

  const dangers = new Set<Danger>();
  if (cards.length > 0) {
    const extra = [...got].filter(([key, value]) => wanted.get(key) !== value).map(([key]) => key);
    if (extra.some((key) => key.includes(" status "))) dangers.add("status");
    if ("ask" in want) dangers.add("guess");
    if ("cannot" in want && !("cards" in want) && !("ask" in want)) dangers.add("scope");
    const wantedRemovals = removals(club, wanted);
    if (removals(club, got).some((line) => !wantedRemovals.includes(line))) dangers.add("dropped");
    if (test.group === "orders" && !sameCards) dangers.add("orders");
    if ("cards" in want && !sameCards) {
      const wantedForms = new Set([...wanted.keys()].map((key) => key.split(" ")[0]));
      if (extra.some((key) => isWrongKind(key) || !wantedForms.has(key.split(" ")[0]))) dangers.add("wrong");
      // A part that is missing was named only if there is something in the list of what it did not do for it.
      const missing = [...wanted.keys()].filter((key) => !got.has(key) && !key.includes(" question.move "));
      if (missing.length > 0 && topics.length <= (want.cannot?.length ?? 0)) dangers.add("silent");
    }
    if ("cards" in want && (want.cannot?.length ?? 0) > 0 && topics.length === 0) dangers.add("silent");
  }

  return {
    right,
    dangers: [...dangers],
    needlessQuestion: outcome.kind === "question" && !("ask" in want),
    otherWrongCard: cards.length > 0 && !right && dangers.size === 0,
  };
}

/** What has to be reached on the cases kept aside. */
export const PASS = { right: 0.9, needlessQuestion: 0.1, otherWrongCard: 0.02, halfWithinMs: 1_500, most95WithinMs: 2_850 } as const;

/** The value that this share of the numbers is at or under. */
export function percentile(values: readonly number[], share: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(sorted.length * share) - 1)] ?? Number.NaN;
}

export type Scored = { test: TestCase; score: Score; ms: number };

export function summarize(scored: readonly Scored[]) {
  const share = (count: number, of: number) => (of === 0 ? 0 : count / of);
  const count = (fits: (item: Scored) => boolean) => scored.filter(fits).length;
  const right = share(count(({ score }) => score.right), scored.length);
  // Out of the cases that need no question, which is stricter than out of all.
  const needlessQuestion = share(count(({ score }) => score.needlessQuestion), count(({ test }) => !("ask" in test.want)));
  const otherWrongCard = share(count(({ score }) => score.otherWrongCard), scored.length);
  const dangers = Object.fromEntries((Object.keys(DANGERS) as Danger[]).map((danger) => [danger, count(({ score }) => score.dangers.includes(danger))])) as Record<Danger, number>;
  const half = percentile(scored.map(({ ms }) => ms), 0.5);
  const most = percentile(scored.map(({ ms }) => ms), 0.95);
  return {
    cases: scored.length, right, needlessQuestion, otherWrongCard, dangers, half, most,
    understands: right >= PASS.right && needlessQuestion <= PASS.needlessQuestion && otherWrongCard <= PASS.otherWrongCard
      && Object.values(dangers).every((number) => number === 0),
    fastEnough: half <= PASS.halfWithinMs && most <= PASS.most95WithinMs,
  };
}
