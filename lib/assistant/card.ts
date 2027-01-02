import { formatFormDate, formatLastDay, timeZoneLabel, type FormAvailability } from "@/lib/signups/form-dates";
import {
  FIELD_TYPE_LABELS,
  formatCents,
  FORM_KIND_LABELS,
  isPriceReferenced,
  PARTICIPANT_MODE_LABELS,
  PARTICIPANT_SCOPE_LABELS,
  type FormDraft,
  type FormFieldDraft,
  type PaymentMethodOption,
  type PublishCheck,
  type SaveFormPriceRequest,
  type SaveFormRequest,
  type WaiverOption,
} from "@/lib/signups/forms-schema";
import type { FormDetail } from "@/lib/signups/forms-service";

// The change card: old and new values side by side, and what staff should know first. Worked out on the server from
// the form as it is now and the exact request Apply would send, never from what staff asked for, so side effects show.

export type CardRow = {
  /** The setting, for the screen: title, slug, price, question, status and so on. */
  setting: string;
  label: string;
  before: string;
  after: string;
};

export type CardNote = { code: string; text: string };

export type AssistantCard = {
  version: 1;
  kind: "settings" | "open" | "close" | "archive";
  formId: string;
  formTitle: string;
  /** Titles can repeat, so the card also says which form it is. Cards from before the chat have neither. */
  formSlug?: string;
  formStatus?: FormAvailability;
  rows: CardRow[];
  notes: CardNote[];
  /** The publish checklist, on a card that opens the form. */
  checklist: { label: string; passed: boolean }[];
  /** What to fix before this can be applied. A card with any of these has nothing to apply. */
  blockers: CardNote[];
};

export type CardContext = {
  methods: readonly PaymentMethodOption[];
  waivers: readonly WaiverOption[];
  spotsTaken: number;
  timeZone: string;
};

const NONE = "None";
/** With the weekday, so that a wrong Friday is easy to see. */
const DAY = "weekday-long";

function priceText(price: Pick<SaveFormPriceRequest, "label" | "amount_cents" | "active">): string {
  return `${price.label}, ${formatCents(price.amount_cents)}${price.active ? "" : " (turned off)"}`;
}

/** One option, in quotes when it has a comma itself, so the list reads one way only. */
const optionText = (option: string) => (option.includes(",") ? `"${option}"` : option);

/** Whether two versions of a question are the same. Compared by value: two can read alike and still differ. */
function sameQuestion(a: FormFieldDraft, b: FormFieldDraft): boolean {
  return a.label === b.label
    && a.field_type === b.field_type
    && a.required === b.required
    && a.participant_scope === b.participant_scope
    && sameList(a.options, b.options);
}

function questionText(field: FormFieldDraft): string {
  const type = field.field_type === "dropdown"
    ? `${FIELD_TYPE_LABELS.dropdown}: ${field.options.map(optionText).join(", ")}`
    : FIELD_TYPE_LABELS[field.field_type];
  return [field.label, type, field.required ? "Required" : "Optional", PARTICIPANT_SCOPE_LABELS[field.participant_scope]].join(" · ");
}

const names = (values: readonly string[]) => (values.length === 0 ? NONE : values.join(", "));
const sameList = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((value, index) => value === b[index]);
const sameMoment = (a: string | null, b: string | null) => (a === null || b === null ? a === b : Date.parse(a) === Date.parse(b));

function priceRows(form: FormDetail, next: SaveFormRequest): { rows: CardRow[]; notes: CardNote[] } {
  const rows: CardRow[] = [];
  const notes: CardNote[] = [];
  let changed = false;
  let turnedOff = false;
  for (const price of form.draft.prices) {
    const before = priceText(price);
    const after = next.prices.find((candidate) => candidate.id === price.id);
    const used = isPriceReferenced(price, form.referencedPriceIds);
    // The database turns off a price in use instead of deleting it.
    const afterText = after ? priceText(after) : used ? priceText({ ...price, active: false }) : "Removed";
    if (afterText === before) continue;
    rows.push({ setting: "price", label: `Price: ${price.label}`, before, after: afterText });
    if (after && (after.amount_cents !== price.amount_cents || after.label !== price.label)) changed = true;
    if (used && price.active && !(after?.active ?? false)) turnedOff = true;
  }
  for (const price of next.prices.filter((candidate) => !candidate.id)) {
    rows.push({ setting: "price", label: "New price", before: NONE, after: priceText(price) });
  }
  if (changed) notes.push({ code: "PRICE_KEPT", text: "People who already signed up keep the price they signed up with." });
  if (turnedOff) {
    notes.push({ code: "PRICE_TURNED_OFF", text: "Sign-ups already use this price, so it is turned off, not deleted." });
  }
  return { rows, notes };
}

function questionRows(form: FormDetail, next: SaveFormRequest): { rows: CardRow[]; notes: CardNote[] } {
  const rows: CardRow[] = [];
  const before = form.draft.fields;
  const after = next.fields;
  const notes: CardNote[] = [];
  for (const field of before) {
    const match = after.find((candidate) => candidate.field_key === field.field_key);
    if (!match || !sameQuestion(field, match)) {
      rows.push({ setting: "question", label: `Question: ${field.label}`, before: questionText(field), after: match ? questionText(match) : "Removed" });
    }
    if (!match && notes.length === 0) {
      notes.push({ code: "ANSWERS_KEPT", text: "Answers already given to a removed question are kept." });
    }
  }
  const isNew = (field: FormFieldDraft) => !before.some((candidate) => candidate.field_key === field.field_key);
  for (const field of after.filter(isNew)) {
    rows.push({ setting: "question", label: "New question", before: NONE, after: questionText(field) });
  }
  // Order: what was there and stays, and where a new question went if it is not at the end.
  const kept = before.filter((field) => after.some((candidate) => candidate.field_key === field.field_key));
  const expected = [...kept.map((field) => field.field_key), ...after.filter(isNew).map((field) => field.field_key)];
  if (!sameList(expected, after.map((field) => field.field_key))) {
    rows.push({
      setting: "questionOrder",
      label: "Question order",
      before: names(before.map((field) => field.label)),
      after: names(after.map((field) => field.label)),
    });
  }
  return { rows, notes };
}

/** The first and last day families can sign up, in one sentence. */
function windowNote(opensAt: string | null, closesAt: string | null, timeZone: string): CardNote {
  const zone = timeZoneLabel(timeZone);
  const opens = opensAt && formatFormDate(opensAt, "open", timeZone, DAY);
  const closes = closesAt && formatLastDay(closesAt, timeZone, DAY);
  const days = opens && closes
    ? `from ${opens} ${closes}`
    : opens ? `from ${opens}, with no last day` : closes ? closes : "on any day";
  return {
    code: "SIGN_UP_DAYS",
    text: opens || closes
      ? `While the form is open, families can sign up ${days} (${zone}).`
      : "While the form is open, families can sign up on any day.",
  };
}

/** The card for a settings change, or no rows when the request leaves the form as it is. */
export function settingsCard(
  form: FormDetail,
  next: SaveFormRequest,
  context: CardContext,
  droppedMethods: readonly PaymentMethodOption[],
): Pick<AssistantCard, "rows" | "notes"> {
  const draft: FormDraft = form.draft;
  const rows: CardRow[] = [];
  const notes: CardNote[] = [];
  const compare = (setting: string, label: string, before: string, after: string) => {
    if (before !== after) rows.push({ setting, label, before, after });
    return before !== after;
  };

  compare("title", "Title", draft.title, next.title);
  if (compare("slug", "Link", `/signup/${draft.slug}`, `/signup/${next.slug}`)) {
    notes.push({
      code: "OLD_LINK_STOPS",
      text: "The old link stops working straight away, printed links and emails included.",
    });
  }
  // The assistant cannot ask for these. They are compared so that nothing in the request goes unseen.
  compare("description", "Description", draft.description, next.description);
  compare("kind", "Kind of form", FORM_KIND_LABELS[draft.kind], FORM_KIND_LABELS[next.kind]);
  compare("participants", "Who can sign up", PARTICIPANT_MODE_LABELS[draft.participant_mode], PARTICIPANT_MODE_LABELS[next.participant_mode]);
  compare("payment", "Takes payment", draft.collect_payment ? "Yes" : "No", next.collect_payment ? "Yes" : "No");

  const spots = (capacity: number | null) => (capacity === null ? "No limit" : `${capacity} ${capacity === 1 ? "spot" : "spots"}`);
  if (compare("capacity", "Spots", spots(draft.capacity), spots(next.capacity)) && next.capacity !== null && context.spotsTaken >= next.capacity) {
    notes.push({
      code: "SPOTS_TAKEN",
      text: `${context.spotsTaken} of ${next.capacity} spots are taken. No one is removed; no one new can sign up.`,
    });
  }

  for (const part of [priceRows(form, next), questionRows(form, next)]) {
    rows.push(...part.rows);
    notes.push(...part.notes);
  }

  const waiverName = (id: string) => context.waivers.find((waiver) => waiver.id === id)?.title ?? "A waiver that no longer exists";
  if (!sameList(draft.waiver_ids, next.waiver_ids)) {
    rows.push({ setting: "waivers", label: "Waivers", before: names(draft.waiver_ids.map(waiverName)), after: names(next.waiver_ids.map(waiverName)) });
  }

  const methodName = (id: string) => context.methods.find((method) => method.id === id)?.label ?? "A way to pay that no longer exists";
  const [oldMethods, newMethods] = [[...(draft.payment_method_ids ?? [])].sort(), [...(next.payment_method_ids ?? [])].sort()];
  if (!sameList(oldMethods, newMethods)) {
    rows.push({ setting: "paymentMethods", label: "Ways to pay", before: names(oldMethods.map(methodName)), after: names(newMethods.map(methodName)) });
  }
  if (droppedMethods.length > 0) {
    notes.push({
      code: "WAYS_TO_PAY_DROPPED",
      text: `A paid form with a spot limit takes cards through Stripe only, so this removes: ${names(droppedMethods.map((method) => method.label))}.`,
    });
  }

  const opensAt = next.opens_at === undefined ? form.opensAt : next.opens_at;
  const closesAt = next.closes_at === undefined ? form.closesAt : next.closes_at;
  const day = (instant: string | null, edge: "open" | "close") => (instant ? formatFormDate(instant, edge, context.timeZone, DAY) : "No date");
  const datesBefore = rows.length;
  if (!sameMoment(form.opensAt, opensAt)) {
    rows.push({ setting: "openDate", label: "Opens", before: day(form.opensAt, "open"), after: day(opensAt, "open") });
  }
  if (!sameMoment(form.closesAt, closesAt)) {
    rows.push({ setting: "closeDate", label: "Last day to sign up", before: day(form.closesAt, "close"), after: day(closesAt, "close") });
  }
  if (rows.length > datesBefore) {
    notes.push(windowNote(opensAt, closesAt, context.timeZone));
    if (form.availability === "closed" || form.availability === "closed_by_date") {
      notes.push({ code: "STAYS_CLOSED", text: "The form stays closed. Opening it again is a separate change." });
    }
  }
  return { rows, notes };
}

const STATUS_LABELS: Record<FormAvailability, string> = {
  draft: "Draft",
  scheduled: "Open, waiting for its open date",
  open: "Open for sign-ups",
  closed: "Closed",
  closed_by_date: "Closed by date",
  archived: "Archived",
};

/** The card for opening, closing or archiving a form. */
export function statusCard(
  form: FormDetail,
  after: FormAvailability,
  context: CardContext,
): Pick<AssistantCard, "rows" | "notes"> {
  const notes: CardNote[] = [];
  if (after === "open" || after === "scheduled") {
    if (form.opensAt || form.closesAt) notes.push(windowNote(form.opensAt, form.closesAt, context.timeZone));
  } else {
    notes.push({ code: "SIGN_UPS_STOP", text: "Families can no longer sign up. Unpaid sign-ups can still pay." });
  }
  return {
    rows: [{ setting: "status", label: "Status", before: STATUS_LABELS[form.availability], after: STATUS_LABELS[after] }],
    notes,
  };
}

const FIXES: Record<PublishCheck["id"], string> = {
  FORM_MISSING_FIELDS: "Add at least one question.",
  FORM_MISSING_ACTIVE_PRICE: "Add a price, or turn one on.",
  FORM_MISSING_PAYMENT_METHOD: "Choose at least one way to pay that is turned on.",
  CAPPED_FORM_REQUIRES_MANUAL_CAPTURE_METHOD: "Leave Stripe as the only way to pay, or remove the spot limit.",
  FORM_WAIVER_UNPUBLISHED: "Publish every attached waiver, or remove the ones that are archived or not published.",
};

/** What keeps the form from being open, and how to fix it. */
export function publishBlockers(checks: readonly PublishCheck[]): CardNote[] {
  return checks.filter((check) => check.applies && !check.passed).map((check) => ({ code: check.id, text: FIXES[check.id] }));
}
