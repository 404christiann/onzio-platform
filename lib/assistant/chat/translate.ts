import type { AskAbout, CannotTopic, ChatAction, ChatAnswer } from "@/lib/assistant/chat/answer-shape";
import type { ChatClub, NamedForm, Names } from "@/lib/assistant/chat/club-data";
import { parseAssistantChange } from "@/lib/assistant/change-schema";
import { MAX_PENDING, type Adjust, type PendingItem, type StatusChoice } from "@/lib/assistant/pick-schema";
import { adjusted, sameList, settingsChangeFor, type PickerForm } from "@/lib/assistant/picker";
import { formatClubDate } from "@/lib/club-time";
import { formDateFromInstant, isFormDate } from "@/lib/signups/form-dates";
import { formatCents, parseDollarsToCents, PARTICIPANT_SCOPES, slugifyTitle, type FieldType, type ParticipantScope } from "@/lib/signups/forms-schema";

// Turns the AI's answer into the picks the guided picker would have made. The answer is untrusted: every name has to
// be one of this request's, and amounts, positions and lists are worked out here. No part is lost on the way. Parts
// about one thing become one pick, parts that exclude each other become a question, and a part that is already that
// way is named. Pure; whether a change fits the form is still decided by form-change.ts.

/** One card: a change of status, or everything else about one form. */
export type PlannedCard = { formId: string; asked: StatusChoice | PendingItem[] };
export type CannotPart = { topic: CannotTopic; part: string };
export type QuestionOption =
  | { about: "form"; formId: string }
  | { about: "price"; formId: string; priceId: string }
  | { about: "question"; formId: string; key: string }
  | { about: "waiver"; waiverId: string }
  | { about: "pay_way"; methodId: string }
  | { about: "day"; day: string };

export type ChatOutcome =
  /** In the order to show them. None when everything asked for is already that way, or staff dropped it. */
  | { kind: "cards"; cards: PlannedCard[]; already: string[]; cannot: CannotPart[] }
  | { kind: "question"; about: AskAbout; options: QuestionOption[]; text: string; cannot: CannotPart[] }
  | { kind: "cannot"; cannot: CannotPart[] }
  /** An answer that does not hold together. Staff are asked to say it another way. */
  | { kind: "unusable"; problem: string };

const MAX_TEXT = 200;
const short = (text: string) => {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > MAX_TEXT ? `${line.slice(0, MAX_TEXT - 1)}…` : line;
};

class Unusable extends Error {}
/** Two parts that exclude each other. The message is the question for staff. */
class Contradiction extends Error {}

const contradiction = (about: string) => new Contradiction(short(`That asks for two different things for ${about}. Which one do you want?`));

function find<T>(names: ReadonlyMap<string, T>, name: string): T {
  const item = names.get(name);
  if (item === undefined) throw new Unusable("unknown_name");
  return item;
}

/** A value that may be named more than once, as long as it is the same one. */
class Once<T> {
  value: T | undefined;
  set(next: T, about: string) {
    if (this.value !== undefined && this.value !== next) throw contradiction(about);
    this.value = next;
  }
}

function cents(text: string): number {
  const amount = parseDollarsToCents(text);
  if (amount === null) throw new Unusable("bad_amount");
  return amount;
}

/** The new price, and how to work it out again if someone changes the price in the meantime. */
function newAmount(now: number, how: Extract<ChatAction, { do: "price_amount" }>["how"], number: string): { amount: number; adjust?: Adjust } {
  // A percentage has the shape of an amount too: "12.5" is read as 1250 hundredths.
  const by = cents(number);
  return how === "set" ? { amount: by } : { amount: adjusted(now, { how, by }), adjust: { how, by } };
}

const sameWords = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

type PriceParts = { name: Once<string>; amount: Once<number>; adjust?: Adjust; on: Once<boolean>; remove: boolean };
type QuestionParts = {
  label: Once<string>;
  required: Once<boolean>;
  who: Once<ParticipantScope>;
  choices: string[] | null;
  /** Something was asked about the choices, also when it changes nothing. */
  choicesAsked: boolean;
  move: { after: string | null } | null;
  remove: boolean;
};

/** Everything asked for about one form, put together. */
class FormParts {
  private readonly title = new Once<string>();
  private readonly link = new Once<string>();
  private readonly spots = new Once<number | null>();
  private spotsAdjust?: Adjust;
  private readonly firstDay = new Once<string | null>();
  private readonly lastDay = new Once<string | null>();
  private readonly prices = new Map<string, PriceParts>();
  private readonly questions = new Map<string, QuestionParts>();
  private readonly waivers = new Map<string, boolean>();
  private readonly payWays = new Map<string, boolean>();
  private readonly addedPrices: PendingItem[] = [];
  /** New questions and moves, in the order they were asked for. */
  private readonly placed: PendingItem[] = [];
  private readonly statuses: StatusChoice[] = [];
  private order: string[];
  readonly already: string[] = [];

  constructor(private readonly named: NamedForm, private readonly names: Names, private readonly timeZone: string) {
    this.order = [...named.questions.values()].map((field) => field.field_key);
  }

  private get form() {
    return this.named.form;
  }

  private same(text: string) {
    this.already.push(short(`${this.form.draft.title}: ${text}`));
  }

  private price(name: string) {
    const { id, label } = find(this.named.prices, name);
    let parts = this.prices.get(id);
    if (!parts) this.prices.set(id, (parts = { name: new Once(), amount: new Once(), on: new Once(), remove: false }));
    return { id, about: `the price "${label}"`, parts };
  }

  private question(name: string) {
    const field = find(this.named.questions, name);
    let parts = this.questions.get(field.field_key);
    if (!parts) {
      parts = { label: new Once(), required: new Once(), who: new Once(), choices: null, choicesAsked: false, move: null, remove: false };
      this.questions.set(field.field_key, parts);
    }
    return { field, about: `the question "${field.label}"`, parts };
  }

  private choices(name: string) {
    const { field, about, parts } = this.question(name);
    if (field.field_type !== "dropdown") throw new Unusable("choices_without_dropdown");
    const first = !parts.choicesAsked;
    parts.choicesAsked = true;
    return { field, about, parts, first, now: parts.choices ?? field.options };
  }

  private placeChoice(now: readonly string[], choice: string): number {
    const index = now.findIndex((option) => sameWords(option, choice));
    if (index < 0) throw new Unusable("unknown_choice");
    return index;
  }

  /** The key a place comes right after: null for the top. */
  private after(place: string, moving?: string): string | null {
    if (place === "start") return null;
    if (place === "end") return this.order.filter((key) => key !== moving).at(-1) ?? null;
    const { field_key: key } = find(this.named.questions, place);
    if (key === moving) throw new Unusable("moved_after_itself");
    return key;
  }

  private list(ticks: Map<string, boolean>, id: string, on: boolean, about: string, attached: readonly string[]) {
    if ((ticks.get(id) ?? on) !== on) throw contradiction(about);
    if (ticks.has(id)) return;
    ticks.set(id, on);
    if (attached.includes(id) === on) this.same(`${about} is ${on ? "already on it" : "not on it"}.`);
  }

  take(action: ChatAction) {
    const { draft } = this.form;
    switch (action.do) {
      case "open":
      case "close":
      case "archive":
        if (this.statuses.some((status) => status !== action.do && (status === "open" || action.do === "open"))) {
          throw contradiction(`"${draft.title}"`);
        }
        if (!this.statuses.includes(action.do)) this.statuses.push(action.do);
        return;
      case "title": return this.title.set(action.to.trim(), "the title");
      case "link": return this.link.set(slugifyTitle(action.to), "the link");
      case "spots": {
        if (action.how === "no_limit") return this.spots.set(null, "the spot limit");
        if (action.number < 1) throw new Unusable("bad_number");
        if (action.how === "set") return this.spots.set(action.number, "the spot limit");
        // There is no limit to change, so none it stays.
        if (draft.capacity === null) return this.spots.set(null, "the spot limit");
        this.spotsAdjust = { how: action.how, by: action.number };
        return this.spots.set(adjusted(draft.capacity, this.spotsAdjust), "the spot limit");
      }
      case "first_day":
      case "last_day": {
        if (action.to !== "none" && !isFormDate(action.to)) throw new Unusable("bad_day");
        const day = action.to === "none" ? null : action.to;
        return action.do === "first_day" ? this.firstDay.set(day, "the first day") : this.lastDay.set(day, "the last day");
      }
      case "price_add":
        this.addedPrices.push({ field: "price.add", label: action.name.trim(), amountCents: cents(action.dollars) });
        return;
      case "price_amount": {
        const now = find(this.named.prices, action.item).amount_cents;
        const { about, parts } = this.price(action.item);
        const { amount, adjust } = newAmount(now, action.how, action.number);
        parts.adjust = adjust;
        return parts.amount.set(amount, about);
      }
      case "price_name": {
        const { about, parts } = this.price(action.item);
        return parts.name.set(action.to.trim(), about);
      }
      case "price_on":
      case "price_off": {
        const { about, parts } = this.price(action.item);
        return parts.on.set(action.do === "price_on", about);
      }
      case "price_remove":
        this.price(action.item).parts.remove = true;
        return;
      case "question_add": {
        const type: FieldType = action.type;
        if ((type === "dropdown") !== (action.choices.length > 0)) throw new Unusable("choices_without_dropdown");
        this.placed.push({
          field: "question.add",
          label: action.label.trim(),
          type,
          ...(type === "dropdown" ? { options: action.choices.map((choice) => choice.trim()) } : {}),
          required: action.required,
          scope: action.who,
          ...(action.place === "end" ? {} : { after: this.after(action.place) }),
        });
        return;
      }
      case "question_label": {
        const { about, parts } = this.question(action.item);
        return parts.label.set(action.to.trim(), about);
      }
      case "question_required":
      case "question_optional": {
        const { about, parts } = this.question(action.item);
        return parts.required.set(action.do === "question_required", about);
      }
      case "question_who": {
        const { about, parts } = this.question(action.item);
        const who = PARTICIPANT_SCOPES.find((scope) => scope === action.to);
        if (!who) throw new Unusable("bad_value");
        return parts.who.set(who, about);
      }
      case "choice_add": {
        const { field, parts, now } = this.choices(action.item);
        if (now.some((option) => sameWords(option, action.to))) this.same(`"${field.label}" already has the choice "${action.to.trim()}".`);
        else parts.choices = [...now, action.to.trim()];
        return;
      }
      case "choice_remove": {
        const { parts, now } = this.choices(action.item);
        parts.choices = now.toSpliced(this.placeChoice(now, action.to), 1);
        return;
      }
      case "choice_rename": {
        const { parts, now } = this.choices(action.item);
        parts.choices = now.with(this.placeChoice(now, action.choice), action.to.trim());
        return;
      }
      case "choices_replace": {
        const { about, parts, first, now } = this.choices(action.item);
        const next = action.choices.map((choice) => choice.trim());
        // A whole new list would wipe what was asked for before it.
        if (!first && !sameList(next, now)) throw contradiction(about);
        parts.choices = next;
        return;
      }
      case "question_move": {
        const { field, about, parts } = this.question(action.item);
        const key = field.field_key;
        const after = this.after(action.to, key);
        if (parts.move && parts.move.after !== after) throw contradiction(about);
        if (parts.move) return;
        parts.move = { after };
        const rest = this.order.filter((other) => other !== key);
        const next = rest.toSpliced(after === null ? 0 : rest.indexOf(after) + 1, 0, key);
        // A new question may stand in between by now, and then it is not there already.
        if (sameList(next, this.order) && !this.placed.some((item) => item.field === "question.add")) return this.same(`"${field.label}" is already there.`);
        this.order = next;
        this.placed.push({ field: "question.move", key, after, ...(action.to === "end" ? { last: true as const } : {}) });
        return;
      }
      case "question_remove":
        this.question(action.item).parts.remove = true;
        return;
      case "waiver_add":
      case "waiver_remove": {
        const waiver = find(this.names.waivers, action.item);
        return this.list(this.waivers, waiver.id, action.do === "waiver_add", `the waiver "${waiver.title}"`, draft.waiver_ids);
      }
      case "pay_way_add":
      case "pay_way_remove": {
        const method = find(this.names.paymentMethods, action.item);
        return this.list(this.payWays, method.id, action.do === "pay_way_add", `the way to pay "${method.label}"`, draft.payment_method_ids ?? []);
      }
    }
  }

  private singlePicks(): PendingItem[] {
    const { draft, opensAt, closesAt } = this.form;
    const picks: PendingItem[] = [];
    const day = (instant: string | null, edge: "open" | "close") => (instant === null ? null : formDateFromInstant(instant, edge, this.timeZone));
    const say = (value: string | null) => (value === null ? "already not set" : `already ${formatClubDate(value, "long") ?? value}`);
    const { title, link, spots, firstDay, lastDay } = this;
    if (title.value === draft.title) this.same("that is already the title.");
    else if (title.value !== undefined) picks.push({ field: "title", value: title.value });
    if (link.value === draft.slug) this.same("that is already the link.");
    else if (link.value !== undefined) picks.push({ field: "slug", value: link.value });
    if (spots.value === draft.capacity) this.same(spots.value === null ? "there is already no spot limit." : `the spot limit is already ${spots.value}.`);
    else if (spots.value !== undefined) picks.push({ field: "capacity", value: spots.value, ...(this.spotsAdjust ? { adjust: this.spotsAdjust } : {}) });
    // A stored moment that is not the edge of a day reads as null, and is not the same as having none.
    if (firstDay.value !== undefined) {
      if (firstDay.value === day(opensAt, "open") && (firstDay.value !== null || opensAt === null)) this.same(`the first day is ${say(firstDay.value)}.`);
      else picks.push({ field: "openDate", value: firstDay.value });
    }
    if (lastDay.value !== undefined) {
      if (lastDay.value === day(closesAt, "close") && (lastDay.value !== null || closesAt === null)) this.same(`the last day is ${say(lastDay.value)}.`);
      else picks.push({ field: "closeDate", value: lastDay.value });
    }
    const list = (field: "waivers" | "paymentMethods", all: Map<string, boolean>, attached: readonly string[]) => {
      const changed = (on: boolean) => [...all].filter(([id, value]) => value === on && attached.includes(id) !== on).map(([id]) => id);
      const [add, remove] = [changed(true), changed(false)];
      if (add.length > 0 || remove.length > 0) picks.push({ field, add, remove });
    };
    list("waivers", this.waivers, draft.waiver_ids);
    list("paymentMethods", this.payWays, draft.payment_method_ids ?? []);
    return picks;
  }

  private pricePicks(): PendingItem[] {
    const picks: PendingItem[] = [];
    for (const price of this.named.prices.values()) {
      const parts = this.prices.get(price.id);
      if (!parts) continue;
      const { name, amount, adjust, on, remove } = parts;
      if (remove) {
        if (name.value !== undefined || amount.value !== undefined || on.value !== undefined) throw contradiction(`the price "${price.label}"`);
        picks.push({ field: "price.remove", priceId: price.id });
        continue;
      }
      if (name.value === price.label) this.same(`a price is already called "${price.label}".`);
      if (amount.value === price.amount_cents) this.same(`"${price.label}" is already ${formatCents(price.amount_cents)}.`);
      if (on.value === price.active) this.same(`"${price.label}" is already turned ${price.active ? "on" : "off"}.`);
      const update = {
        ...(name.value !== undefined && name.value !== price.label ? { label: name.value } : {}),
        ...(amount.value !== undefined && amount.value !== price.amount_cents ? { amountCents: amount.value, ...(adjust ? { adjust } : {}) } : {}),
        ...(on.value !== undefined && on.value !== price.active ? { active: on.value } : {}),
      };
      if (Object.keys(update).length > 0) picks.push({ field: "price.update", priceId: price.id, ...update });
    }
    return picks;
  }

  private questionPicks(): PendingItem[] {
    const picks: PendingItem[] = [];
    for (const field of this.named.questions.values()) {
      const parts = this.questions.get(field.field_key);
      if (!parts) continue;
      const { label, required, who, choices, choicesAsked, move, remove } = parts;
      if (remove) {
        if (label.value !== undefined || required.value !== undefined || who.value !== undefined || choicesAsked || move) {
          throw contradiction(`the question "${field.label}"`);
        }
        picks.push({ field: "question.remove", key: field.field_key });
        continue;
      }
      if (label.value === field.label) this.same(`a question is already called "${field.label}".`);
      if (required.value === field.required) this.same(`"${field.label}" is already ${field.required ? "required" : "optional"}.`);
      if (who.value === field.participant_scope) this.same(`"${field.label}" is already asked of the same people.`);
      const newChoices = choices && !sameList(choices, field.options) ? choices : null;
      if (choices && !newChoices) this.same(`"${field.label}" already has those choices.`);
      const update = {
        ...(label.value !== undefined && label.value !== field.label ? { label: label.value } : {}),
        ...(newChoices ? { options: newChoices, optionsSeen: [...field.options] } : {}),
        ...(required.value !== undefined && required.value !== field.required ? { required: required.value } : {}),
        ...(who.value !== undefined && who.value !== field.participant_scope ? { scope: who.value } : {}),
      };
      if (Object.keys(update).length > 0) picks.push({ field: "question.update", key: field.field_key, ...update });
    }
    return picks;
  }

  /** Settings come first, so that a form opens the way staff want it. */
  cards(data: PickerForm): PlannedCard[] {
    const picks = [...this.singlePicks(), ...this.pricePicks(), ...this.questionPicks(), ...this.addedPrices, ...this.placed];
    if (picks.length > MAX_PENDING) throw new Unusable("too_many_changes");
    // The same reading as the preview's: a value no form can have is found here.
    if (picks.length > 0 && !parseAssistantChange(settingsChangeFor(data, picks))) throw new Unusable("bad_value");
    const isOpen = this.form.availability === "open" || this.form.availability === "scheduled";
    const statuses = this.statuses.filter((status) => {
      if (status === "open" && isOpen) this.same("it is already open.");
      else if (status === "close" && !isOpen) this.same("it is already not taking sign-ups.");
      else return true;
      return false;
    });
    // An archived form can't be closed any more.
    const inTurn = [...statuses.filter((status) => status !== "archive"), ...statuses.filter((status) => status === "archive")];
    return [...(picks.length > 0 ? [picks] : []), ...inTurn].map((asked) => ({ formId: this.form.id, asked }));
  }
}

function planCards(answer: Extract<ChatAnswer["answer"], { kind: "changes" }>, names: Names, club: ChatClub) {
  const forms = new Map<string, FormParts>();
  for (const { form, actions } of answer.forms) {
    if (actions.length === 0) throw new Unusable("nothing_for_a_form");
    const parts = forms.get(form) ?? new FormParts(find(names.forms, form), names, club.timeZone);
    forms.set(form, parts);
    for (const action of actions) parts.take(action);
  }
  const cards = [...forms].flatMap(([name, parts]) => parts.cards({
    form: find(names.forms, name).form,
    paymentMethods: [...club.paymentMethods],
    waivers: [...club.waivers],
    timeZone: club.timeZone,
  }));
  return { cards, already: [...forms.values()].flatMap((parts) => parts.already) };
}

function questionOptions(about: AskAbout, options: readonly string[], names: Names): QuestionOption[] {
  /** A price or question of any form: its name starts with its form's. */
  const inForm = (name: string) => find(names.forms, name.split(".")[0]);
  return [...new Set(options)].flatMap((name): QuestionOption[] => {
    switch (about) {
      case "form": return [{ about, formId: find(names.forms, name).form.id }];
      case "price": return [{ about, formId: inForm(name).form.id, priceId: find(inForm(name).prices, name).id }];
      case "question": return [{ about, formId: inForm(name).form.id, key: find(inForm(name).questions, name).field_key }];
      case "waiver": return [{ about, waiverId: find(names.waivers, name).id }];
      case "pay_way": return [{ about, methodId: find(names.paymentMethods, name).id }];
      case "day":
        if (!isFormDate(name)) throw new Unusable("bad_day");
        return [{ about, day: name }];
      // Nothing to tap: staff type the answer.
      case "value":
      case "meaning": return [];
    }
  });
}

export function translateAnswer({ answer, cannot_do }: ChatAnswer, names: Names, club: ChatClub): ChatOutcome {
  const cannot = cannot_do.map(({ topic, part }) => ({ topic, part: short(part) }));
  try {
    switch (answer.kind) {
      case "changes": return { kind: "cards", ...planCards(answer, names, club), cannot };
      case "question": {
        const text = short(answer.text);
        if (!text) throw new Unusable("empty_question");
        return { kind: "question", about: answer.about, options: questionOptions(answer.about, answer.options, names), text, cannot };
      }
      case "cannot":
        if (cannot.length === 0) throw new Unusable("nothing_said");
        return { kind: "cannot", cannot };
    }
  } catch (error) {
    if (error instanceof Unusable) return { kind: "unusable", problem: error.message };
    if (error instanceof Contradiction) return { kind: "question", about: "meaning", options: [], text: error.message, cannot };
    throw error;
  }
}
