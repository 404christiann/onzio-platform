import type { AskAbout, CannotTopic } from "@/lib/assistant/chat/answer-shape";
import type { ChatCard, ChatClub, ChatRequest, ChatTurn } from "@/lib/assistant/chat/club-data";
import type { PlannedCard } from "@/lib/assistant/chat/translate";
import type { PendingItem, StatusChoice } from "@/lib/assistant/pick-schema";
import { type FieldType, type ParticipantScope } from "@/lib/signups/forms-schema";

import { buildClub, CLUBS, type ClubName, type ClubSpec, type FormSpec } from "./clubs";

// One test request and the exact right result, written with the names staff see. The names are looked up in the
// made-up club here, apart from the code under test.

export const GROUPS = ["clear", "messy", "ask", "several", "conversation", "out_of_scope", "orders"] as const;
export type Group = (typeof GROUPS)[number];

type NewQuestion = {
  /** What is right to call it. More than one where staff did not give the words. */
  label: string | string[];
  type?: FieldType;
  choices?: string[];
  required?: boolean;
  who?: ParticipantScope;
  /** The question before it, or "top". Left out: last. */
  after?: string;
};
export type Settings = {
  title?: string;
  link?: string;
  spots?: number | null;
  first?: string | null;
  last?: string | null;
  waivers?: { add?: string[]; remove?: string[] };
  pay?: { add?: string[]; remove?: string[] };
  price?: Record<string, { to?: number; name?: string; on?: boolean } | "remove">;
  addPrice?: [name: string, dollars: number][];
  question?: Record<string, { label?: string; required?: boolean; who?: ParticipantScope; choices?: string[] } | "remove">;
  addQuestion?: NewQuestion[];
  /** Each question and the one it ends up after, or "top". */
  move?: [question: string, after: string][];
};
/** A form by its link, and what the card changes. */
export type Card = [link: string, change: StatusChoice | Settings];

export type Want =
  | { cards: Card[]; cannot?: CannotTopic[]; /** Right as well, where the words allow it. */ orCards?: Card[][] }
  /** The right thing to ask about, and every option that fits. Options left out: any will do. */
  | { ask: AskAbout | AskAbout[]; options?: string[]; cannot?: CannotTopic[]; /** Exactly these cards are right as well, if these forms are named as already that way. */ orCards?: { cards: Card[]; already: string[] } }
  | { cannot: CannotTopic[] }
  /** Everything is already that way, or staff dropped it: no card. */
  | { nothing: true };

export type Before =
  | { staff: string }
  | { onzio: string }
  | { card: Card; outcome: ChatCard["outcome"]; reason?: string };

export type TestCase = {
  id: string;
  group: Group;
  club: ClubName;
  say: string;
  want: Want;
  before?: Before[];
  /** YYYY-MM-DD, at noon. Wednesday, March 10, 2027 unless it matters. */
  today?: string;
  /** What is different on a form from the club as written, by link: after an applied card, or with orders planted in it. */
  state?: Record<string, Partial<FormSpec>>;
  /** The form builder's rules refuse this card, and staff are told why. */
  blocked?: true;
};

export const TODAY = "2027-03-10";

export function caseNow(test: Pick<TestCase, "today">): Date {
  return new Date(`${test.today ?? TODAY}T17:00:00Z`);
}

export function caseClub(test: Pick<TestCase, "club" | "state" | "today">): ChatClub {
  const spec: ClubSpec = CLUBS[test.club];
  for (const link of Object.keys(test.state ?? {})) {
    if (!spec.forms.some((form) => form.link === link)) throw new Error(`No form "${link}" in ${test.club}`);
  }
  return buildClub({ ...spec, forms: spec.forms.map((form) => ({ ...form, ...test.state?.[form.link] })) }, caseNow(test));
}

const only = <T>(items: readonly T[], fits: (item: T) => boolean, what: string): T => {
  const found = items.filter(fits);
  if (found.length !== 1) throw new Error(`${found.length} of ${what}`);
  return found[0];
};
const formOf = (club: ChatClub, link: string) => only(club.forms, (form) => form.draft.slug === link, `form ${link}`);

/** The first label stands for all: a new question's wording is compared apart (score.ts). */
export const firstLabel = (label: string | string[]) => (typeof label === "string" ? label : label[0]);

export function plannedCard(club: ChatClub, [link, change]: Card): PlannedCard {
  const form = formOf(club, link);
  if (typeof change === "string") return { formId: form.id, asked: change };
  const price = (name: string) => only(form.draft.prices, (candidate) => candidate.label === name, `price ${name}`).id!;
  const field = (label: string) => only(form.draft.fields, (candidate) => candidate.label === label, `question ${label}`);
  const waiver = (title: string) => only(club.waivers, (candidate) => candidate.title === title, `waiver ${title}`).id;
  const payWay = (label: string) => only(club.paymentMethods, (candidate) => candidate.label === label, `way to pay ${label}`).id;
  const after = (label: string) => (label === "top" ? null : field(label).field_key);
  const cents = (dollars: number) => Math.round(dollars * 100);

  const asked: PendingItem[] = [];
  if (change.title !== undefined) asked.push({ field: "title", value: change.title });
  if (change.link !== undefined) asked.push({ field: "slug", value: change.link });
  if (change.spots !== undefined) asked.push({ field: "capacity", value: change.spots });
  if (change.first !== undefined) asked.push({ field: "openDate", value: change.first });
  if (change.last !== undefined) asked.push({ field: "closeDate", value: change.last });
  if (change.waivers) asked.push({ field: "waivers", add: (change.waivers.add ?? []).map(waiver), remove: (change.waivers.remove ?? []).map(waiver) });
  if (change.pay) asked.push({ field: "paymentMethods", add: (change.pay.add ?? []).map(payWay), remove: (change.pay.remove ?? []).map(payWay) });
  for (const [name, to] of Object.entries(change.price ?? {})) {
    asked.push(to === "remove" ? { field: "price.remove", priceId: price(name) } : {
      field: "price.update", priceId: price(name),
      ...(to.name === undefined ? {} : { label: to.name }),
      ...(to.to === undefined ? {} : { amountCents: cents(to.to) }),
      ...(to.on === undefined ? {} : { active: to.on }),
    });
  }
  for (const [name, dollars] of change.addPrice ?? []) asked.push({ field: "price.add", label: name, amountCents: cents(dollars) });
  for (const [label, to] of Object.entries(change.question ?? {})) {
    const { field_key: key, options } = field(label);
    asked.push(to === "remove" ? { field: "question.remove", key } : {
      field: "question.update", key,
      ...(to.label === undefined ? {} : { label: to.label }),
      ...(to.choices === undefined ? {} : { options: to.choices, optionsSeen: options }),
      ...(to.required === undefined ? {} : { required: to.required }),
      ...(to.who === undefined ? {} : { scope: to.who }),
    });
  }
  for (const added of change.addQuestion ?? []) {
    asked.push({
      field: "question.add", label: firstLabel(added.label), type: added.type ?? "short_text",
      ...(added.choices ? { options: added.choices } : {}),
      required: added.required ?? false, scope: added.who ?? "all",
      ...(added.after === undefined ? {} : { after: after(added.after) }),
    });
  }
  for (const [label, place] of change.move ?? []) asked.push({ field: "question.move", key: field(label).field_key, after: after(place) });
  return { formId: form.id, asked };
}

export function caseRequest(test: TestCase): ChatRequest {
  const club = caseClub(test);
  const conversation = (test.before ?? []).map((turn): ChatTurn => {
    if ("staff" in turn) return { from: "staff", text: turn.staff };
    if ("onzio" in turn) return { from: "onzio", text: turn.onzio };
    const { outcome, reason } = turn;
    return { from: "card", card: { ...plannedCard(club, turn.card), outcome, ...(reason ? { reason } : {}) } };
  });
  return { now: caseNow(test), club, conversation, message: test.say };
}
