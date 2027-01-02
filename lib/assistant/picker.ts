import type { AssistantChange, SettingsChange } from "@/lib/assistant/change-schema";
import type { Adjust, PendingItem, PickNames, StatusChoice } from "@/lib/assistant/pick-schema";
import { formatClubDate } from "@/lib/club-time";
import { formatCents, type PaymentMethodOption, type WaiverOption } from "@/lib/signups/forms-schema";
import type { FormDetail } from "@/lib/signups/forms-service";

// The picks behind a change card: what staff asked for, and the change object it makes on a form as it is now. Pure.

/** One form and what the club can attach to it. */
export type PickerForm = {
  form: FormDetail;
  paymentMethods: readonly PaymentMethodOption[];
  waivers: readonly WaiverOption[];
  timeZone: string;
};

export const sameList = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((value, index) => value === b[index]);

type Ticks = { add: readonly string[]; remove: readonly string[] };

/** The list with what staff added and removed, and everything else as it is now. */
export function mergedList(now: readonly string[], { add, remove }: Ticks): string[] {
  return [...now.filter((id) => !remove.includes(id)), ...add.filter((id) => !now.includes(id))];
}

/** The number staff mean by a difference, on the number as it is now. */
export function adjusted(now: number, { how, by }: Adjust): number {
  switch (how) {
    case "raise_by": return now + by;
    case "lower_by": return now - by;
    case "raise_percent": return Math.round((now * (10_000 + by)) / 10_000);
    case "lower_percent": return Math.round((now * (10_000 - by)) / 10_000);
  }
}

/** What the prices and questions these picks are about are called on this form. */
export function namesFor(form: FormDetail, pending: readonly PendingItem[]): PickNames {
  const ids = new Set(pending.flatMap((item) => ("priceId" in item ? [item.priceId] : [])));
  const keys = new Set(pending.flatMap((item) => [...("key" in item ? [item.key] : []), ...("after" in item && item.after ? [item.after] : [])]));
  return {
    prices: Object.fromEntries(form.draft.prices.flatMap((price) => (price.id !== null && ids.has(price.id) ? [[price.id, price.label]] : []))),
    questions: Object.fromEntries(form.draft.fields.filter((field) => keys.has(field.field_key)).map((field) => [field.field_key, field.label])),
  };
}

/**
 * The picks that still make sense on the form as it is now, with a difference such as "+$10" worked out on the number it
 * has now, and a sentence for each one that does not, because someone removed or changed what it was about.
 */
export function recheckPending(names: PickNames, form: FormDetail, pending: readonly PendingItem[]): { kept: PendingItem[]; dropped: string[] } {
  const { fields, prices, capacity } = form.draft;
  const question = (key: string) => fields.find((field) => field.field_key === key);
  const kept: PendingItem[] = [];
  const dropped: string[] = [];
  for (const item of pending) {
    let problem: string | null = null;
    let next = item;
    if (item.field === "price.update" || item.field === "price.remove") {
      const price = prices.find((candidate) => candidate.id === item.priceId);
      if (!price) problem = "that price is gone";
      else if (item.field === "price.update" && item.adjust) next = { ...item, amountCents: adjusted(price.amount_cents, item.adjust) };
    } else if (item.field === "capacity" && item.adjust) {
      if (capacity === null) problem = "there is no spot limit any more";
      else next = { ...item, value: adjusted(capacity, item.adjust) };
    } else if (item.field === "question.update" || item.field === "question.remove" || item.field === "question.move") {
      const current = question(item.key);
      if (!current) problem = "that question is gone";
      else if (item.field === "question.move" && !item.last && item.after !== null && !question(item.after)) problem = "the question it was going after is gone";
      else if (item.field === "question.update" && item.options && !sameList(current.options, item.optionsSeen ?? [])) problem = "its choices are different now";
    } else if (item.field === "question.add" && item.after && !question(item.after)) {
      problem = "the question it was going after is gone";
    }
    if (problem === null) kept.push(next);
    else dropped.push(`${pendingText(names, item)}: ${problem}.`);
  }
  return { kept, dropped };
}

/**
 * The change object for a settings card, for the form as `data` has it. Edits come first, then new questions with a
 * place and moves, in the order they were asked for and worked out on the order the server will have by then, then
 * removals, so no change names something an earlier one took away.
 */
export function settingsChangeFor(data: PickerForm, pending: readonly PendingItem[]): AssistantChange {
  const edits: SettingsChange[] = [];
  const placed: SettingsChange[] = [];
  const removals: SettingsChange[] = [];
  // A new question without a place can come before all moves, except when something else is put by its place in the row.
  const inOrder = pending.some((item) => (item.field === "question.add" && item.after !== undefined) || (item.field === "question.move" && item.last));
  // The questions in the order the server will have, with what each placed one was put after: a new question goes behind
  // those that were put after the same question before it.
  let order: { key: string | null; after?: string | null }[] = data.form.draft.fields.map((field) => ({ key: field.field_key }));
  const placeAfter = (after: string | null) => (after === null ? 0 : order.findIndex((entry) => entry.key === after) + 1);
  for (const item of pending) {
    if (item.field === "question.add") {
      const { after, ...question } = item;
      if (after === undefined) {
        order = [...order, { key: null }];
        (inOrder ? placed : edits).push(question);
        continue;
      }
      let toIndex = placeAfter(after);
      while (order[toIndex]?.after === after) toIndex += 1;
      order = order.toSpliced(toIndex, 0, { key: null, after });
      placed.push({ ...question, toIndex });
    } else if (item.field === "question.move") {
      order = order.filter((entry) => entry.key !== item.key);
      const toIndex = item.last ? order.length : placeAfter(item.after);
      order = order.toSpliced(toIndex, 0, item.last ? { key: item.key } : { key: item.key, after: item.after });
      placed.push({ field: "question.move", key: item.key, toIndex });
    }
    else if (item.field === "question.remove" || item.field === "price.remove") removals.push(item);
    else if (item.field === "waivers") edits.push({ field: "waivers", waiverIds: mergedList(data.form.draft.waiver_ids, item) });
    else if (item.field === "paymentMethods") edits.push({ field: "paymentMethods", methodIds: mergedList(data.form.draft.payment_method_ids ?? [], item) });
    else if (item.field === "question.update") {
      const { optionsSeen: _seen, ...update } = item;
      edits.push(update);
    } else if (item.field === "price.update" || item.field === "capacity") {
      const { adjust: _adjust, ...update } = item;
      edits.push(update);
    } else edits.push(item);
  }
  return { version: 1, formId: data.form.id, kind: "settings", set: [...edits, ...placed, ...removals] };
}

export const statusChangeFor = (form: FormDetail, kind: StatusChoice): AssistantChange => ({ version: 1, formId: form.id, kind });

const ticks = ({ add, remove }: Ticks) =>
  [add.length > 0 && `${add.length} added`, remove.length > 0 && `${remove.length} removed`].filter(Boolean).join(", ");

/** One pick in a few words, for a card that is still to come or a pick that no longer fits. */
export function pendingText(names: PickNames, item: PendingItem): string {
  const price = (id: string) => names.prices[id] ?? "a price";
  const question = (key: string) => names.questions[key] ?? "a question";
  const day = (value: string | null) => (value ? formatClubDate(value, "weekday-long") ?? value : "no date");
  switch (item.field) {
    case "title": return `Title: ${item.value}`;
    case "slug": return `Link: /signup/${item.value}`;
    case "capacity": return item.value === null ? "Spots: no limit" : `Spots: ${item.value}`;
    case "openDate": return `First day to sign up: ${day(item.value)}`;
    case "closeDate": return `Last day to sign up: ${day(item.value)}`;
    case "price.add": return `New price: ${item.label}, ${formatCents(item.amountCents)}`;
    case "price.update": return `Change price: ${price(item.priceId)}`;
    case "price.remove": return `Remove price: ${price(item.priceId)}`;
    case "question.add":
      if (item.after === undefined) return `New question: ${item.label}`;
      return item.after === null ? `New question at the top: ${item.label}` : `New question after ${question(item.after)}: ${item.label}`;
    case "question.update": return `Change question: ${question(item.key)}`;
    case "question.remove": return `Remove question: ${question(item.key)}`;
    case "question.move":
      if (item.last) return `Move to the end: ${question(item.key)}`;
      return item.after === null ? `Move to the top: ${question(item.key)}` : `Move ${question(item.key)} after ${question(item.after)}`;
    case "waivers": return `Waivers: ${ticks(item)}`;
    case "paymentMethods": return `Ways to pay: ${ticks(item)}`;
  }
}

const STATUS_TEXT: Record<StatusChoice, string> = { open: "Open sign-ups", close: "Close sign-ups", archive: "Archive the form" };

/** Everything one card is about, in a few words each. */
export const askedText = (names: PickNames, asked: StatusChoice | readonly PendingItem[]): string[] =>
  typeof asked === "string" ? [STATUS_TEXT[asked]] : asked.map((item) => pendingText(names, item));
