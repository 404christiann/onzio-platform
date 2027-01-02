import type { AssistantChange, SettingsChange } from "@/lib/assistant/change-schema";
import { formatClubDate } from "@/lib/club-time";
import { formatCents, type PaymentMethodOption, type WaiverOption } from "@/lib/signups/forms-schema";
import type { FormDetail } from "@/lib/signups/forms-service";

// The assistant's guided picker: which changes a form can take right now, and the change object for what staff picked.
// Pure, for the browser. It only decides what to offer; the server checks every change again and works out the card.

/** What the picker knows about one form, as GET /api/admin/signups/forms/[formId] answers it. */
export type PickerForm = {
  form: FormDetail;
  paymentMethods: PaymentMethodOption[];
  waivers: WaiverOption[];
  timeZone: string;
};

export type StatusChoice = "open" | "close" | "archive";
type SingleField = "title" | "slug" | "capacity" | "openDate" | "closeDate" | "waivers" | "paymentMethods";
type ItemField = "price.add" | "price.update" | "price.remove" | "question.add" | "question.update" | "question.remove" | "question.move";
export type SettingChoice = SingleField | ItemField;
export type ChoiceId = StatusChoice | SettingChoice;

export type Choice = {
  id: ChoiceId;
  label: string;
  /** Other words staff may type for it. */
  keywords: string;
  /** Why it can't be picked now. */
  unavailable?: string;
};

/** A question's new place is kept as "after which question", because its number depends on the card's other changes. */
type PendingMove = { field: "question.move"; key: string; after: string | null };
export type PendingItem = Exclude<SettingsChange, { field: "question.move" }> | PendingMove;

/** The most changes one card takes (change-schema.ts). */
export const MAX_PENDING = 20;

const removedKeys = (pending: readonly PendingItem[]) =>
  pending.flatMap((item) => (item.field === "question.remove" ? [item.key] : []));
const removedPrices = (pending: readonly PendingItem[]) =>
  pending.flatMap((item) => (item.field === "price.remove" ? [item.priceId] : []));

/** The questions a next change can still be about. */
export const openQuestions = (data: PickerForm, pending: readonly PendingItem[]) =>
  data.form.draft.fields.filter((field) => !removedKeys(pending).includes(field.field_key));

/** The prices a next change can still be about. */
export const openPrices = (data: PickerForm, pending: readonly PendingItem[]) =>
  data.form.draft.prices.filter((price) => price.id !== null && !removedPrices(pending).includes(price.id));

export function choicesFor(data: PickerForm, pending: readonly PendingItem[]): Choice[] {
  const { form, paymentMethods, waivers } = data;
  const isOpen = form.availability === "open" || form.availability === "scheduled";
  const alone = pending.length > 0 ? "Finish the changes you picked first." : undefined;
  const free = form.draft.collect_payment ? undefined : "This form is free. Turn on payment in the form builder first.";
  const prices = openPrices(data, pending);
  const questions = openQuestions(data, pending);
  const noPrices = free ?? (prices.length === 0 ? "This form has no prices yet." : undefined);
  const noQuestions = questions.length === 0 ? "This form has no questions yet." : undefined;

  const status: Choice[] = isOpen
    ? [{ id: "close", label: "Close sign-ups", keywords: "stop end shut", unavailable: alone }]
    : [{
        id: "open",
        label: "Open sign-ups",
        keywords: "publish start go live",
        unavailable: alone ?? (form.closeDatePassed ? "Its last day to sign up has passed. Change that first." : undefined),
      }];
  return [
    ...status,
    { id: "title", label: "Change the title", keywords: "name rename" },
    { id: "slug", label: "Change the link", keywords: "web address url" },
    { id: "capacity", label: "Change the number of spots", keywords: "capacity limit cap full" },
    { id: "openDate", label: "Change the first day to sign up", keywords: "open date start schedule" },
    { id: "closeDate", label: "Change the last day to sign up", keywords: "close date deadline end schedule" },
    { id: "price.add", label: "Add a price", keywords: "fee cost payment early bird", unavailable: free },
    { id: "price.update", label: "Change a price", keywords: "fee cost amount turn on off payment", unavailable: noPrices },
    { id: "price.remove", label: "Remove a price", keywords: "delete fee cost payment", unavailable: noPrices },
    { id: "question.add", label: "Add a question", keywords: "ask field" },
    { id: "question.update", label: "Change a question", keywords: "edit field required optional choices", unavailable: noQuestions },
    {
      id: "question.remove",
      label: "Remove a question",
      keywords: "delete field",
      unavailable: noQuestions ?? (questions.every((field) => field.is_core) ? "Every question left is one each form needs." : undefined),
    },
    {
      id: "question.move",
      label: "Move a question",
      keywords: "order reorder field",
      unavailable: noQuestions ?? (questions.length < 2 ? "There is only one question." : undefined),
    },
    {
      id: "waivers",
      label: "Choose waivers",
      keywords: "sign agreement attach remove",
      unavailable: waivers.length === 0 ? "Your club has no waivers yet." : undefined,
    },
    {
      id: "paymentMethods",
      label: "Choose ways to pay",
      keywords: "card stripe cash check method",
      unavailable: free ?? (paymentMethods.length === 0 ? "Your club has no ways to pay yet." : undefined),
    },
    { id: "archive", label: "Archive this form", keywords: "hide delete retire", unavailable: alone },
  ];
}

/** The options where every word typed starts a word of the label or its keywords. An empty search keeps everything. */
export function searchOptions<T extends { label: string; keywords?: string }>(options: readonly T[], search: string): T[] {
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  return options.filter((option) => {
    const text = ` ${option.label} ${option.keywords ?? ""}`.toLowerCase();
    return words.every((word) => text.includes(` ${word}`));
  });
}

/** What a change is about. Picking the same thing again replaces the earlier pick; something new never replaces. */
function subject(item: PendingItem): string | null {
  switch (item.field) {
    case "price.add":
    case "question.add":
      return null;
    case "price.update":
    case "price.remove":
      return `price:${item.priceId}`;
    case "question.update":
    case "question.remove":
      return `question:${item.key}`;
    case "question.move":
      return `move:${item.key}`;
    default:
      return item.field;
  }
}

export function addPending(pending: readonly PendingItem[], item: PendingItem): PendingItem[] {
  const about = subject(item);
  const kept = pending.filter((earlier) => {
    if (about !== null && subject(earlier) === about) return false;
    // Moving a question that is now going away would do nothing.
    return !(item.field === "question.remove" && earlier.field === "question.move" && earlier.key === item.key);
  });
  return [...kept, item];
}

/**
 * The change object for a settings card. Edits and new questions come first, then moves, worked out on the order the
 * server will have by then, then removals, so no change names something an earlier one took away.
 */
export function settingsChangeFor(data: PickerForm, pending: readonly PendingItem[]): AssistantChange {
  const edits: SettingsChange[] = [];
  const moves: PendingMove[] = [];
  const removals: SettingsChange[] = [];
  for (const item of pending) {
    if (item.field === "question.move") moves.push(item);
    else if (item.field === "question.remove" || item.field === "price.remove") removals.push(item);
    else edits.push(item);
  }
  let order: (string | null)[] = [
    ...data.form.draft.fields.map((field) => field.field_key),
    ...edits.filter((item) => item.field === "question.add").map(() => null),
  ];
  const placed = moves.map((move): SettingsChange => {
    const rest = order.filter((key) => key !== move.key);
    const toIndex = move.after === null ? 0 : rest.indexOf(move.after) + 1;
    order = rest.toSpliced(toIndex, 0, move.key);
    return { field: "question.move", key: move.key, toIndex };
  });
  return { version: 1, formId: data.form.id, kind: "settings", set: [...edits, ...placed, ...removals] };
}

export const statusChangeFor = (data: PickerForm, kind: StatusChoice): AssistantChange => ({ version: 1, formId: data.form.id, kind });

/** One picked change in a few words, for the list staff build up before they see the card. */
export function pendingText(data: PickerForm, item: PendingItem): string {
  const { draft } = data.form;
  const price = (id: string) => draft.prices.find((candidate) => candidate.id === id)?.label ?? "a price";
  const question = (key: string) => draft.fields.find((candidate) => candidate.field_key === key)?.label ?? "a question";
  const day = (value: string | null) => (value ? formatClubDate(value, "long") ?? value : "no date");
  switch (item.field) {
    case "title": return `Title: ${item.value}`;
    case "slug": return `Link: /signup/${item.value}`;
    case "capacity": return item.value === null ? "Spots: no limit" : `Spots: ${item.value}`;
    case "openDate": return `First day to sign up: ${day(item.value)}`;
    case "closeDate": return `Last day to sign up: ${day(item.value)}`;
    case "price.add": return `New price: ${item.label}, ${formatCents(item.amountCents)}`;
    case "price.update": return `Change price: ${price(item.priceId)}`;
    case "price.remove": return `Remove price: ${price(item.priceId)}`;
    case "question.add": return `New question: ${item.label}`;
    case "question.update": return `Change question: ${question(item.key)}`;
    case "question.remove": return `Remove question: ${question(item.key)}`;
    case "question.move":
      return item.after === null ? `Move to the top: ${question(item.key)}` : `Move ${question(item.key)} after ${question(item.after)}`;
    case "waivers": return item.waiverIds.length === 0 ? "No waivers" : `Waivers: ${item.waiverIds.length} chosen`;
    case "paymentMethods": return item.methodIds.length === 0 ? "No ways to pay" : `Ways to pay: ${item.methodIds.length} chosen`;
  }
}
