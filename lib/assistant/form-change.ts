import {
  publishBlockers,
  settingsCard,
  statusCard,
  type AssistantCard,
  type CardContext,
} from "@/lib/assistant/card";
import type { AssistantChange, SettingsChange } from "@/lib/assistant/change-schema";
import { formAvailability, type FormAvailability } from "@/lib/signups/form-dates";
import {
  buildSaveFormRequest,
  enforceCappedFormMethods,
  fieldKeyFromLabel,
  isMethodAllowedOnForm,
  moveItem,
  publishChecklist,
  removePriceFromDraft,
  validateFormDraft,
  type FormDraft,
  type FormDraftIssue,
  type SaveFormRequest,
} from "@/lib/signups/forms-schema";
import type { FormDetail } from "@/lib/signups/forms-service";

// Turns a change object into the exact request Apply will send, and its card. Pure: the same rules and the same
// request builder as the form builder, so a change made here is one the builder could have saved.

export type ChangeRefusal = { ok: false; code: string; status: number; issues?: FormDraftIssue[] };
export type LifecycleRequest = { form_id: string; expected_revision: number };
export type BuiltChange =
  | { ok: true; rpcRequest: SaveFormRequest | LifecycleRequest; card: AssistantCard }
  | ChangeRefusal;

const refuse = (code: string, status = 422, issues?: FormDraftIssue[]): ChangeRefusal => ({ ok: false, code, status, ...(issues ? { issues } : {}) });

class Refused extends Error {
  constructor(readonly refusal: ChangeRefusal) {
    super(refusal.code);
  }
}

function questionIndex(draft: FormDraft, key: string): number {
  const index = draft.fields.findIndex((field) => field.field_key === key);
  if (index < 0) throw new Refused(refuse("QUESTION_NOT_FOUND"));
  return index;
}

function priceIndex(draft: FormDraft, priceId: string): number {
  const index = draft.prices.findIndex((price) => price.id === priceId);
  if (index < 0) throw new Refused(refuse("INVALID_PRICE_OPTION", 400));
  return index;
}

/** One setting changed on the draft. Changes on a card apply in order. */
function applySetting(draft: FormDraft, item: SettingsChange, form: FormDetail, removedKeys: string[]): FormDraft {
  const needsPayment = item.field.startsWith("price.") || item.field === "paymentMethods";
  // Saving a free form drops its prices, so the change would vanish without a word.
  if (needsPayment && !draft.collect_payment) throw new Refused(refuse("FORM_TAKES_NO_PAYMENT"));

  switch (item.field) {
    case "title":
      return { ...draft, title: item.value };
    case "slug":
      return { ...draft, slug: item.value };
    case "capacity":
      return { ...draft, capacity: item.value };
    case "openDate":
      return { ...draft, open_date: item.value };
    case "closeDate":
      return { ...draft, close_date: item.value };
    case "waivers":
      return { ...draft, waiver_ids: item.waiverIds };
    case "paymentMethods":
      return { ...draft, payment_method_ids: item.methodIds };
    case "price.add":
      return { ...draft, prices: [...draft.prices, { id: null, label: item.label, amount_cents: item.amountCents, active: true }] };
    case "price.update": {
      const index = priceIndex(draft, item.priceId);
      const price = draft.prices[index];
      const next = { ...price, label: item.label ?? price.label, amount_cents: item.amountCents ?? price.amount_cents, active: item.active ?? price.active };
      return { ...draft, prices: draft.prices.with(index, next) };
    }
    case "price.remove":
      return { ...draft, prices: removePriceFromDraft(draft.prices, priceIndex(draft, item.priceId), form.referencedPriceIds) };
    case "question.add": {
      if ((item.type === "dropdown") !== (item.options !== undefined)) throw new Refused(refuse("INVALID_ASSISTANT_REQUEST", 400));
      const toIndex = item.toIndex ?? draft.fields.length;
      if (toIndex > draft.fields.length) throw new Refused(refuse("INVALID_ASSISTANT_REQUEST", 400));
      // A key removed on this card is not reused, so a new question never picks up old answers.
      const key = fieldKeyFromLabel(item.label, [...draft.fields.map((field) => field.field_key), ...removedKeys]);
      return {
        ...draft,
        fields: draft.fields.toSpliced(toIndex, 0, {
          field_key: key,
          label: item.label,
          field_type: item.type,
          options: item.options ?? [],
          required: item.required,
          is_core: false,
          participant_scope: item.scope,
        }),
      };
    }
    case "question.update": {
      const index = questionIndex(draft, item.key);
      const field = draft.fields[index];
      if (item.options && field.field_type !== "dropdown") throw new Refused(refuse("INVALID_ASSISTANT_REQUEST", 400));
      const next = {
        ...field,
        label: item.label ?? field.label,
        options: item.options ?? field.options,
        required: item.required ?? field.required,
        participant_scope: item.scope ?? field.participant_scope,
      };
      if (field.is_core && (next.required !== field.required || next.participant_scope !== field.participant_scope)) {
        throw new Refused(refuse("QUESTION_IS_CORE"));
      }
      return { ...draft, fields: draft.fields.with(index, next) };
    }
    case "question.remove": {
      const index = questionIndex(draft, item.key);
      if (draft.fields[index].is_core) throw new Refused(refuse("QUESTION_IS_CORE"));
      removedKeys.push(item.key);
      return { ...draft, fields: draft.fields.toSpliced(index, 1) };
    }
    case "question.move": {
      let index = questionIndex(draft, item.key);
      if (item.toIndex >= draft.fields.length) throw new Refused(refuse("INVALID_ASSISTANT_REQUEST", 400));
      let fields = draft.fields;
      while (index !== item.toIndex) {
        const direction = item.toIndex > index ? 1 : -1;
        fields = moveItem(fields, index, direction);
        index += direction;
      }
      return { ...draft, fields };
    }
  }
}

/** Dates the database would refuse, said at preview instead of at Apply. */
function checkDates(form: FormDetail, request: SaveFormRequest, now: Date): void {
  const opensAt = request.opens_at === undefined ? form.opensAt : request.opens_at;
  const closesAt = request.closes_at === undefined ? form.closesAt : request.closes_at;
  const closeMoved = closesAt !== null && (form.closesAt === null || Date.parse(closesAt) !== Date.parse(form.closesAt));
  if (closeMoved && Date.parse(closesAt) <= now.getTime()) throw new Refused(refuse("FORM_CLOSE_DATE_PASSED"));
  if (opensAt !== null && closesAt !== null && Date.parse(opensAt) >= Date.parse(closesAt)) {
    throw new Refused(refuse("FORM_DATES_OUT_OF_ORDER", 400));
  }
}

const aboutForm = (form: FormDetail) =>
  ({ formId: form.id, formTitle: form.draft.title, formSlug: form.draft.slug, formStatus: form.availability });

function buildSettings(form: FormDetail, items: readonly SettingsChange[], context: CardContext, now: Date): BuiltChange {
  let wanted: FormDraft = form.draft;
  const removedKeys: string[] = [];
  for (const item of items) wanted = applySetting(wanted, item, form, removedKeys);

  // Only the club's own waivers and ways to pay, and only ones a form can use, can be added.
  const addedWaivers = wanted.waiver_ids.filter((id) => !form.draft.waiver_ids.includes(id));
  if (!addedWaivers.every((id) => context.waivers.some((waiver) => waiver.id === id && waiver.published && !waiver.archived))) {
    return refuse("INVALID_WAIVER", 400);
  }
  const addedMethods = (wanted.payment_method_ids ?? []).filter((id) => !form.draft.payment_method_ids?.includes(id));
  const added = addedMethods.map((id) => context.methods.find((method) => method.id === id && method.enabled));
  if (added.includes(undefined)) return refuse("INVALID_PAYMENT_METHOD", 400);
  // Staff named a way to pay this form can't take: say so, rather than drop it again quietly.
  if (added.some((method) => method && !isMethodAllowedOnForm(method, wanted))) {
    return refuse("CAPPED_FORM_REQUIRES_MANUAL_CAPTURE_METHOD", 400);
  }
  const { draft: allowed, removed } = enforceCappedFormMethods(wanted, context.methods);

  const validation = validateFormDraft(allowed);
  if (!validation.ok) return refuse("INVALID_FORM_REQUEST", 400, validation.issues);
  const request = buildSaveFormRequest(validation.draft, { formId: form.id, expectedRevision: form.revision }, {
    knownPriceIds: form.draft.prices.flatMap((price) => (price.id ? [price.id] : [])),
    timeZone: context.timeZone,
  });
  checkDates(form, request, now);

  const card = settingsCard(form, request, context, removed);
  if (card.rows.length === 0) return refuse("ASSISTANT_NOTHING_TO_CHANGE");
  // The database keeps an open form publishable through every save.
  const staysOpen = form.availability === "open" || form.availability === "scheduled";
  const blockers = staysOpen ? publishBlockers(publishChecklist(validation.draft, context.methods, context.waivers)) : [];
  return {
    ok: true,
    rpcRequest: request,
    card: { version: 1, kind: "settings", ...aboutForm(form), ...card, checklist: [], blockers },
  };
}

function buildStatus(form: FormDetail, kind: "open" | "close" | "archive", context: CardContext, now: Date): BuiltChange {
  const isOpen = form.availability === "open" || form.availability === "scheduled";
  let after: FormAvailability;
  if (kind === "open") {
    if (isOpen) return refuse("ASSISTANT_NOTHING_TO_CHANGE");
    after = formAvailability({ status: "open", archived: false, opensAt: form.opensAt, closesAt: form.closesAt }, now);
    if (after === "closed_by_date") return refuse("FORM_CLOSE_DATE_PASSED");
  } else if (kind === "close") {
    // A draft and a form past its close date already take no sign-ups.
    if (!isOpen) return refuse("ASSISTANT_NOTHING_TO_CHANGE");
    after = "closed";
  } else {
    after = "archived";
  }
  const checks = kind === "open" ? publishChecklist(form.draft, context.methods, context.waivers) : [];
  return {
    ok: true,
    rpcRequest: { form_id: form.id, expected_revision: form.revision },
    card: {
      version: 1,
      kind,
      ...aboutForm(form),
      ...statusCard(form, after, context),
      checklist: checks.filter((check) => check.applies).map(({ label, passed }) => ({ label, passed })),
      blockers: publishBlockers(checks),
    },
  };
}

export function buildChange(form: FormDetail, change: AssistantChange, context: CardContext, now: Date = new Date()): BuiltChange {
  if (form.archived) return refuse("FORM_ARCHIVED");
  try {
    return change.kind === "settings"
      ? buildSettings(form, change.set, context, now)
      : buildStatus(form, change.kind, context, now);
  } catch (error) {
    if (error instanceof Refused) return error.refusal;
    throw error;
  }
}
