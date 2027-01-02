import { z } from "zod";

import { formDateInstant, isFormDate } from "@/lib/signups/form-dates";

// Sign-ups v2 form drafts and the exact onzio.save_form request (M1b). The database refuses any key
// outside its allowlist (onzio_private.signup_request_object), so requests are built here from a
// validated draft, key by key, and never by spreading client input. Pure module: the form builder
// runs the same validation and rules in the browser.

export const FORM_KINDS = ["registration", "tryout", "camp", "team_signup", "custom"] as const;
export const PARTICIPANT_MODES = ["minor_only", "adult_only", "both"] as const;
export const FIELD_TYPES = ["name", "email", "phone", "date", "number", "short_text", "dropdown", "checkbox"] as const;
export const PARTICIPANT_SCOPES = ["all", "minor", "adult"] as const;
export const FORM_STATUSES = ["draft", "open", "closed"] as const;

export type FormKind = (typeof FORM_KINDS)[number];
export type ParticipantMode = (typeof PARTICIPANT_MODES)[number];
export type FieldType = (typeof FIELD_TYPES)[number];
export type ParticipantScope = (typeof PARTICIPANT_SCOPES)[number];
export type FormStatus = (typeof FORM_STATUSES)[number];

export const FORM_KIND_LABELS: Record<FormKind, string> = {
  registration: "Registration",
  tryout: "Tryout",
  camp: "Camp",
  team_signup: "Team sign-up",
  custom: "Other",
};

export const PARTICIPANT_MODE_LABELS: Record<ParticipantMode, string> = {
  minor_only: "Kids only (a parent or guardian signs up)",
  adult_only: "Adults only",
  both: "Kids and adults",
};

export const FIELD_TYPE_LABELS: Record<FieldType, string> = {
  name: "Name",
  email: "Email",
  phone: "Phone",
  date: "Date",
  number: "Number",
  short_text: "Short answer",
  dropdown: "Dropdown",
  checkbox: "Checkbox",
};

export const PARTICIPANT_SCOPE_LABELS: Record<ParticipantScope, string> = {
  all: "Everyone",
  minor: "Kids only",
  adult: "Adults only",
};

export const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const FIELD_KEY_PATTERN = /^[a-z][a-z0-9_]*$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const FORM_LIMITS = {
  slug: 80,
  title: 160,
  description: 5000,
  fieldKey: 80,
  label: 160,
  option: 160,
  options: 100,
  fields: 100,
  prices: 50,
  ids: 50,
  minAmountCents: 1,
  maxAmountCents: 100_000_000,
  maxCapacity: 1_000_000,
} as const;

export type FormFieldDraft = {
  field_key: string;
  label: string;
  field_type: FieldType;
  options: string[];
  required: boolean;
  is_core: boolean;
  participant_scope: ParticipantScope;
};

export type FormPriceDraft = {
  /** An existing price's id from the database, or null for a price this draft adds. */
  id: string | null;
  label: string;
  amount_cents: number;
  active: boolean;
};

export type FormDraft = {
  slug: string;
  title: string;
  description: string;
  kind: FormKind;
  participant_mode: ParticipantMode;
  capacity: number | null;
  collect_payment: boolean;
  fields: FormFieldDraft[];
  prices: FormPriceDraft[];
  /** Null only on a new form whose ways to pay were not customized: the database picks the defaults. */
  payment_method_ids: string[] | null;
  waiver_ids: string[];
  /**
   * First and last day families can sign up, "YYYY-MM-DD" in the club's calendar. Left out when staff did not
   * touch the date, so the stored moment stays exactly as it is; null clears it.
   */
  open_date?: string | null;
  close_date?: string | null;
};

const uuid = z.string().regex(UUID_PATTERN).transform((value) => value.toLowerCase());
const trimmed = (max: number, min = 1, message?: string) =>
  z.string().trim().min(min, message ? { message } : undefined).max(max, message ? { message } : undefined);

// Choices belong to a dropdown only: any other type drops them before validation, so switching a
// question away from a dropdown never fails on leftover choices. Blank dropdown lines are ignored.
function normalizeFieldInput(value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const field = value as { field_type?: unknown; options?: unknown };
  if (field.field_type !== "dropdown") return { ...field, options: [] };
  if (!Array.isArray(field.options)) return value;
  return { ...field, options: field.options.filter((option) => typeof option !== "string" || option.trim() !== "") };
}

const fieldSchema = z.preprocess(
  normalizeFieldInput,
  z.object({
    field_key: z.string().trim().min(1).max(FORM_LIMITS.fieldKey).regex(FIELD_KEY_PATTERN, {
      message: "An answer key starts with a letter and uses lowercase letters, numbers and underscores.",
    }),
    label: trimmed(FORM_LIMITS.label, 1, "Every question needs a label (up to 160 characters)."),
    field_type: z.enum(FIELD_TYPES),
    options: z.array(trimmed(FORM_LIMITS.option)).max(FORM_LIMITS.options).default([]),
    required: z.boolean().default(false),
    is_core: z.boolean().default(false),
    participant_scope: z.enum(PARTICIPANT_SCOPES).default("all"),
  }),
);

const priceSchema = z.object({
  id: uuid.nullable().default(null),
  label: trimmed(FORM_LIMITS.label, 1, "Every price needs a name (up to 160 characters)."),
  amount_cents: z
    .number()
    .int()
    .min(FORM_LIMITS.minAmountCents, { message: "Every price must be at least $0.01. For a free form, turn off payment." })
    .max(FORM_LIMITS.maxAmountCents, { message: "A price can be at most $1,000,000." }),
  active: z.boolean().default(true),
});

function duplicates(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const repeated = new Set<string>();
  for (const value of values) {
    if (seen.has(value)) repeated.add(value);
    seen.add(value);
  }
  return [...repeated];
}

export const FORM_DATE_ORDER_MESSAGE = "The close date must be on or after the open date.";

export const formDraftSchema = z
  .object({
    slug: z
      .string()
      .trim()
      .min(1, { message: "Add a web address." })
      .max(FORM_LIMITS.slug, { message: "The web address can be at most 80 characters." })
      .regex(SLUG_PATTERN, { message: "The web address uses lowercase letters, numbers and single hyphens." }),
    title: trimmed(FORM_LIMITS.title, 1, "Add a title (up to 160 characters)."),
    description: z.string().max(FORM_LIMITS.description).default(""),
    kind: z.enum(FORM_KINDS).default("registration"),
    participant_mode: z.enum(PARTICIPANT_MODES).default("both"),
    capacity: z
      .number()
      .int({ message: "The spot cap is a whole number." })
      .min(1, { message: "The spot cap must be at least 1, or turn it off." })
      .max(FORM_LIMITS.maxCapacity, { message: "The spot cap is too large." })
      .nullable()
      .default(null),
    collect_payment: z.boolean().default(false),
    fields: z.array(fieldSchema).max(FORM_LIMITS.fields).default([]),
    prices: z.array(priceSchema).max(FORM_LIMITS.prices).default([]),
    payment_method_ids: z.array(uuid).max(FORM_LIMITS.ids).nullable().default(null),
    waiver_ids: z.array(uuid).max(FORM_LIMITS.ids).default([]),
    open_date: z.string().refine(isFormDate, { message: "Pick a real open date." }).nullable().optional(),
    close_date: z.string().refine(isFormDate, { message: "Pick a real close date." }).nullable().optional(),
  })
  .superRefine((draft, context) => {
    draft.fields.forEach((field, index) => {
      if (field.field_type === "dropdown" && field.options.length === 0) {
        context.addIssue({ code: "custom", path: ["fields", index, "options"], message: "A dropdown needs at least one choice." });
      }
      if (field.field_type === "dropdown" && duplicates(field.options).length > 0) {
        context.addIssue({ code: "custom", path: ["fields", index, "options"], message: "Each dropdown choice must be different." });
      }
    });
    if (duplicates(draft.fields.map((field) => field.field_key)).length > 0) {
      context.addIssue({ code: "custom", path: ["fields"], message: "Each question needs its own key." });
    }
    if (duplicates(draft.prices.flatMap((price) => (price.id ? [price.id] : []))).length > 0) {
      context.addIssue({ code: "custom", path: ["prices"], message: "A price option is listed twice." });
    }
    if (draft.payment_method_ids && duplicates(draft.payment_method_ids).length > 0) {
      context.addIssue({ code: "custom", path: ["payment_method_ids"], message: "A way to pay is listed twice." });
    }
    if (duplicates(draft.waiver_ids).length > 0) {
      context.addIssue({ code: "custom", path: ["waiver_ids"], message: "A waiver is listed twice." });
    }
    if (draft.open_date && draft.close_date && draft.open_date > draft.close_date) {
      context.addIssue({ code: "custom", path: ["close_date"], message: FORM_DATE_ORDER_MESSAGE });
    }
  });

export type FormDraftIssue = { path: string; message: string };

export type FormDraftValidation =
  | { ok: true; draft: FormDraft }
  | { ok: false; issues: FormDraftIssue[] };

/** Validates a draft from the browser or a request body. Strips unknown keys at every level. */
export function validateFormDraft(input: unknown): FormDraftValidation {
  const parsed = formDraftSchema.safeParse(input);
  if (parsed.success) return { ok: true, draft: parsed.data };
  return {
    ok: false,
    issues: parsed.error.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message })),
  };
}

// ---------------------------------------------------------------------------------------------
// The exact onzio.save_form p_request.

export const SAVE_FORM_REQUEST_KEYS = [
  "form_id", "expected_revision", "slug", "title", "description", "kind", "participant_mode",
  "capacity", "collect_payment", "fields", "prices", "payment_method_ids", "waiver_ids", "opens_at", "closes_at",
] as const;
export const SAVE_FORM_FIELD_KEYS = ["field_key", "label", "field_type", "options", "required", "is_core", "participant_scope"] as const;
export const SAVE_FORM_PRICE_KEYS = ["id", "label", "amount_cents", "active"] as const;

export type SaveFormFieldRequest = { [K in (typeof SAVE_FORM_FIELD_KEYS)[number]]: FormFieldDraft[K] };
export type SaveFormPriceRequest = { id?: string; label: string; amount_cents: number; active: boolean };
export type SaveFormRequest = {
  form_id?: string;
  expected_revision?: number;
  slug: string;
  title: string;
  description: string;
  kind: FormKind;
  participant_mode: ParticipantMode;
  capacity: number | null;
  collect_payment: boolean;
  fields: SaveFormFieldRequest[];
  prices: SaveFormPriceRequest[];
  payment_method_ids?: string[];
  waiver_ids: string[];
  /** Left out to leave the stored date alone. */
  opens_at?: string | null;
  closes_at?: string | null;
};

export type SaveFormTarget = { formId: string; expectedRevision: number };

function serializeField(field: FormFieldDraft): SaveFormFieldRequest {
  return {
    field_key: field.field_key,
    label: field.label,
    field_type: field.field_type,
    // form_fields_options_shape_check: choices only on a dropdown, [] for every other type.
    options: field.field_type === "dropdown" ? [...field.options] : [],
    required: field.required,
    is_core: field.is_core,
    participant_scope: field.participant_scope,
  };
}

function serializePrice(price: FormPriceDraft): SaveFormPriceRequest {
  // A new price never carries an id: the database refuses one it does not know (INVALID_PRICE_OPTION).
  return {
    ...(price.id ? { id: price.id } : {}),
    label: price.label,
    amount_cents: price.amount_cents,
    active: price.active,
  };
}

/** A form revision from a request body: a positive safe integer, or null. */
export function parseRevision(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1 ? value : null;
}

/**
 * The body of a publish, close, archive or restore request: the revision the editor loaded and,
 * for a restore, the revision to put back. Null when either is missing or not a revision.
 */
export function parseLifecycleBody(
  body: unknown,
  options: { requireTargetRevision?: boolean } = {},
): { operationId: unknown; expectedRevision: number; targetRevision: number | null } | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const record = body as Record<string, unknown>;
  const expectedRevision = parseRevision(record.expectedRevision);
  const targetRevision = parseRevision(record.targetRevision);
  if (expectedRevision === null) return null;
  if (options.requireTargetRevision && targetRevision === null) return null;
  return { operationId: record.operationId, expectedRevision, targetRevision };
}

export class FormRequestError extends Error {
  readonly code = "INVALID_FORM_REQUEST";
}

/**
 * Builds the save_form request for a validated draft: create when `target` is null, otherwise an
 * update of that form at the revision the editor loaded. Free forms send no prices. An update
 * always sends its ways to pay explicitly; only a create may leave them to the database default.
 * `knownPriceIds` (the form's current price ids) refuses any id the form does not already have.
 * `timeZone` is the club's, and is required once the draft sets a date: it turns the day into a moment.
 */
export function buildSaveFormRequest(
  draft: FormDraft,
  target: SaveFormTarget | null,
  options: { knownPriceIds?: readonly string[]; timeZone?: string } = {},
): SaveFormRequest {
  if (target && draft.payment_method_ids === null) {
    throw new FormRequestError("An update must list its ways to pay.");
  }
  if (options.knownPriceIds) {
    const known = new Set(options.knownPriceIds.map((id) => id.toLowerCase()));
    if (draft.prices.some((price) => price.id && !known.has(price.id.toLowerCase()))) {
      throw new FormRequestError("A price option does not belong to this form.");
    }
  }
  const instant = (date: string | null, edge: "open" | "close") => {
    if (date === null) return null;
    if (!options.timeZone) throw new FormRequestError("A date needs the club's time zone.");
    return formDateInstant(date, edge, options.timeZone);
  };
  const request: SaveFormRequest = {
    ...(target ? { form_id: target.formId, expected_revision: target.expectedRevision } : {}),
    slug: draft.slug,
    title: draft.title,
    description: draft.description,
    kind: draft.kind,
    participant_mode: draft.participant_mode,
    capacity: draft.capacity,
    collect_payment: draft.collect_payment,
    fields: draft.fields.map(serializeField),
    prices: draft.collect_payment ? draft.prices.map(serializePrice) : [],
    ...(draft.payment_method_ids !== null ? { payment_method_ids: [...draft.payment_method_ids] } : {}),
    waiver_ids: [...draft.waiver_ids],
    ...(draft.open_date !== undefined ? { opens_at: instant(draft.open_date, "open") } : {}),
    ...(draft.close_date !== undefined ? { closes_at: instant(draft.close_date, "close") } : {}),
  };
  return request;
}

// ---------------------------------------------------------------------------------------------
// Ways to pay on a form: a paid form with a spot cap takes money authorize-first, which only the
// club's Stripe provider method supports (onzio_private.assert_form_capped_methods).

export type PaymentMethodOption = {
  id: string;
  kind: "provider" | "manual";
  provider: "stripe" | "square" | "paypal" | null;
  label: string;
  enabled: boolean;
};

export function isStripeProviderMethod(method: Pick<PaymentMethodOption, "kind" | "provider">): boolean {
  return method.kind === "provider" && method.provider === "stripe";
}

export function requiresStripeOnly(form: Pick<FormDraft, "capacity" | "collect_payment">): boolean {
  return form.capacity !== null && form.collect_payment;
}

/** Whether a way to pay may be attached to a form with these settings. */
export function isMethodAllowedOnForm(
  method: Pick<PaymentMethodOption, "kind" | "provider">,
  form: Pick<FormDraft, "capacity" | "collect_payment">,
): boolean {
  return !requiresStripeOnly(form) || isStripeProviderMethod(method);
}

/** The ways to pay the database attaches to a new form that does not list its own (save_form default). */
export function defaultPaymentMethodIds(
  methods: readonly PaymentMethodOption[],
  form: Pick<FormDraft, "capacity" | "collect_payment">,
): string[] {
  return methods.filter((method) => method.enabled && isMethodAllowedOnForm(method, form)).map((method) => method.id);
}

/** The ways to pay this draft attaches: its own list, or the database default for a new form. */
export function effectivePaymentMethodIds(
  draft: Pick<FormDraft, "capacity" | "collect_payment" | "payment_method_ids">,
  methods: readonly PaymentMethodOption[],
): string[] {
  return draft.payment_method_ids ?? defaultPaymentMethodIds(methods, draft);
}

/**
 * Applies the spot-cap rule to a draft after a settings change: drops every attached way to pay the
 * form may no longer use, and reports what it dropped so the builder can say so.
 */
export function enforceCappedFormMethods<T extends Pick<FormDraft, "capacity" | "collect_payment" | "payment_method_ids">>(
  draft: T,
  methods: readonly PaymentMethodOption[],
): { draft: T; removed: PaymentMethodOption[] } {
  if (!requiresStripeOnly(draft) || draft.payment_method_ids === null) return { draft, removed: [] };
  const byId = new Map(methods.map((method) => [method.id, method]));
  const removed: PaymentMethodOption[] = [];
  const kept = draft.payment_method_ids.filter((id) => {
    const method = byId.get(id);
    if (!method || isMethodAllowedOnForm(method, draft)) return true;
    removed.push(method);
    return false;
  });
  if (removed.length === 0) return { draft, removed };
  return { draft: { ...draft, payment_method_ids: kept }, removed };
}

// ---------------------------------------------------------------------------------------------
// Prices referenced by sign-ups: the database deactivates (never deletes) a price a sign-up points
// at when the save leaves it out (apply_form_prices, on delete restrict).

export function isPriceReferenced(price: Pick<FormPriceDraft, "id">, referencedPriceIds: readonly string[]): boolean {
  return price.id !== null && referencedPriceIds.includes(price.id);
}

/**
 * Removes the price at `index` from the draft. A price in use by sign-ups stays in the list as
 * inactive (what the database would do anyway), so the editor shows it under inactive prices.
 */
export function removePriceFromDraft(
  prices: readonly FormPriceDraft[],
  index: number,
  referencedPriceIds: readonly string[],
): FormPriceDraft[] {
  const price = prices[index];
  if (!price) return [...prices];
  if (isPriceReferenced(price, referencedPriceIds)) {
    return prices.map((candidate, position) => (position === index ? { ...candidate, active: false } : candidate));
  }
  return prices.filter((_, position) => position !== index);
}

/** Splits prices for display; each keeps its index in the draft. */
export function partitionPrices(prices: readonly FormPriceDraft[]) {
  const active: { price: FormPriceDraft; index: number }[] = [];
  const inactive: { price: FormPriceDraft; index: number }[] = [];
  prices.forEach((price, index) => (price.active ? active : inactive).push({ price, index }));
  return { active, inactive };
}

// ---------------------------------------------------------------------------------------------
// Builder helpers.

/** A web address suggestion from a title: lowercase words joined by hyphens, at most 80 characters. */
export function slugifyTitle(title: string): string {
  const slug = title
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, FORM_LIMITS.slug)
    .replace(/-+$/g, "");
  return slug;
}

/** A question key from a label, unique among `taken`. */
export function fieldKeyFromLabel(label: string, taken: readonly string[]): string {
  let base = label
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  if (!/^[a-z]/.test(base)) base = `field_${base}`.replace(/_+$/g, "");
  base = base.slice(0, FORM_LIMITS.fieldKey - 4).replace(/_+$/g, "") || "field";
  const used = new Set(taken);
  if (!used.has(base)) return base;
  for (let suffix = 2; ; suffix += 1) {
    const candidate = `${base}_${suffix}`;
    if (!used.has(candidate)) return candidate;
  }
}

/** Parses a dollar amount typed by an admin ("25", "25.5", "$1,250.00") to cents, or null. */
export function parseDollarsToCents(value: string): number | null {
  const cleaned = value.trim().replace(/^\$/, "").replace(/,/g, "");
  if (!/^\d+(?:\.\d{1,2})?$/.test(cleaned)) return null;
  const [whole, fraction = ""] = cleaned.split(".");
  const cents = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  return Number.isSafeInteger(cents) ? cents : null;
}

/** The amount input's text: what is being typed while the field is focused, else the draft's amount. */
export function priceAmountText(editingText: string | null, cents: number): string {
  if (editingText !== null) return editingText;
  return cents > 0 ? (cents / 100).toFixed(2) : "";
}

export function formatCents(cents: number): string {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(cents / 100);
}

/** Moves the item at `index` one place up (-1) or down (+1); out-of-range moves change nothing. */
export function moveItem<T>(items: readonly T[], index: number, direction: -1 | 1): T[] {
  const target = index + direction;
  if (index < 0 || index >= items.length || target < 0 || target >= items.length) return [...items];
  const next = [...items];
  [next[index], next[target]] = [next[target], next[index]];
  return next;
}

export const EMPTY_FORM_DRAFT: FormDraft = {
  slug: "",
  title: "",
  description: "",
  kind: "registration",
  participant_mode: "both",
  capacity: null,
  collect_payment: false,
  fields: [
    { field_key: "participant_name", label: "Participant name", field_type: "name", options: [], required: true, is_core: true, participant_scope: "all" },
    { field_key: "contact_email", label: "Contact email", field_type: "email", options: [], required: true, is_core: true, participant_scope: "all" },
  ],
  prices: [],
  payment_method_ids: null,
  waiver_ids: [],
};

// ---------------------------------------------------------------------------------------------
// The pre-publish checklist, mirroring onzio_private.assert_form_publishable check by check.

export type WaiverOption = {
  id: string;
  title: string;
  published: boolean;
  archived: boolean;
};

export type PublishCheckId =
  | "FORM_MISSING_FIELDS"
  | "FORM_MISSING_ACTIVE_PRICE"
  | "FORM_MISSING_PAYMENT_METHOD"
  | "CAPPED_FORM_REQUIRES_MANUAL_CAPTURE_METHOD"
  | "FORM_WAIVER_UNPUBLISHED";

export type PublishCheck = { id: PublishCheckId; label: string; passed: boolean; applies: boolean };

export function publishChecklist(
  draft: Pick<FormDraft, "fields" | "prices" | "capacity" | "collect_payment" | "payment_method_ids" | "waiver_ids">,
  methods: readonly PaymentMethodOption[],
  waivers: readonly WaiverOption[],
): PublishCheck[] {
  const attached = new Set(effectivePaymentMethodIds(draft, methods));
  const attachedMethods = methods.filter((method) => attached.has(method.id));
  const waiverById = new Map(waivers.map((waiver) => [waiver.id, waiver]));
  return [
    { id: "FORM_MISSING_FIELDS", label: "At least one question", passed: draft.fields.length > 0, applies: true },
    {
      id: "FORM_MISSING_ACTIVE_PRICE",
      label: "At least one active price",
      passed: draft.prices.some((price) => price.active),
      applies: draft.collect_payment,
    },
    {
      id: "FORM_MISSING_PAYMENT_METHOD",
      label: "At least one enabled way to pay",
      passed: attachedMethods.some((method) => method.enabled),
      applies: draft.collect_payment,
    },
    {
      id: "CAPPED_FORM_REQUIRES_MANUAL_CAPTURE_METHOD",
      label: "Spot-capped paid form uses Stripe only",
      passed: attachedMethods.every((method) => isMethodAllowedOnForm(method, draft)),
      applies: requiresStripeOnly(draft),
    },
    {
      id: "FORM_WAIVER_UNPUBLISHED",
      label: "Every linked waiver is published",
      passed: draft.waiver_ids.every((id) => {
        const waiver = waiverById.get(id);
        return Boolean(waiver && waiver.published && !waiver.archived);
      }),
      applies: draft.waiver_ids.length > 0,
    },
  ];
}

export function isPublishReady(checks: readonly PublishCheck[]): boolean {
  return checks.every((check) => !check.applies || check.passed);
}
