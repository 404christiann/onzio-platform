import { z } from "zod";

// Sign-ups list (onzio.signup_list, M1b) filters, pagination and the money-button, cancel and
// reminder request bodies. Pure module: the sign-ups list screen builds the same query strings and
// reads the same row shape in the browser.

export const PAYMENT_STATUS_FILTERS = ["all", "unpaid", "paid", "waived", "refunded", "hold_active", "free"] as const;
export const WAIVER_STATUS_FILTERS = ["all", "signed", "unsigned", "email_matched"] as const;
export const SPOT_FILTERS = ["all", "confirmed", "unconfirmed"] as const;
export const CANCELLED_FILTERS = ["active", "cancelled", "all"] as const;

export type PaymentStatusFilter = (typeof PAYMENT_STATUS_FILTERS)[number];
export type WaiverStatusFilter = (typeof WAIVER_STATUS_FILTERS)[number];
export type SpotFilter = (typeof SPOT_FILTERS)[number];
export type CancelledFilter = (typeof CANCELLED_FILTERS)[number];

export const PAYMENT_STATUS_FILTER_LABELS: Record<PaymentStatusFilter, string> = {
  all: "Any payment",
  unpaid: "Unpaid",
  paid: "Paid",
  waived: "Waived",
  refunded: "Refunded",
  hold_active: "Card hold in progress",
  free: "Free (no payment)",
};

export const WAIVER_STATUS_FILTER_LABELS: Record<WaiverStatusFilter, string> = {
  all: "Any waiver status",
  signed: "All waivers signed",
  unsigned: "Waivers missing",
  email_matched: "Matched by email",
};

export const SPOT_FILTER_LABELS: Record<SpotFilter, string> = {
  all: "Any spot status",
  confirmed: "Spot confirmed",
  unconfirmed: "Spot not confirmed",
};

export const CANCELLED_FILTER_LABELS: Record<CancelledFilter, string> = {
  active: "Active",
  cancelled: "Canceled",
  all: "All",
};

export const SIGNUP_LIST_LIMITS = {
  search: 120,
  defaultPageSize: 25,
  maxPageSize: 100,
  reason: 500,
  maxAmountCents: 100_000_000,
} as const;

export const CSV_EXPORT_MAX_ROWS = 5000;

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const uuid = z.string().regex(UUID_PATTERN).transform((value) => value.toLowerCase());

// ---- List filters -----------------------------------------------------------------------------

export type SignupListFilters = {
  q: string;
  formId: string | null;
  paymentStatus: PaymentStatusFilter;
  waiverStatus: WaiverStatusFilter;
  spotConfirmed: SpotFilter;
  cancelled: CancelledFilter;
  page: number;
  pageSize: number;
};

export const DEFAULT_SIGNUP_LIST_FILTERS: SignupListFilters = Object.freeze({
  q: "",
  formId: null,
  paymentStatus: "all",
  waiverStatus: "all",
  spotConfirmed: "all",
  cancelled: "active",
  page: 1,
  pageSize: SIGNUP_LIST_LIMITS.defaultPageSize,
});

const positiveInt = (max: number) =>
  z.union([z.number(), z.string().trim().regex(/^\d{1,9}$/).transform(Number)]).pipe(z.number().int().min(1).max(max));

export const signupListQuerySchema = z
  .object({
    q: z.string().trim().max(SIGNUP_LIST_LIMITS.search).optional().default(""),
    formId: z.union([z.literal(""), uuid]).optional().transform((value) => value || null),
    paymentStatus: z.enum(PAYMENT_STATUS_FILTERS).optional().default("all"),
    waiverStatus: z.enum(WAIVER_STATUS_FILTERS).optional().default("all"),
    spotConfirmed: z.enum(SPOT_FILTERS).optional().default("all"),
    cancelled: z.enum(CANCELLED_FILTERS).optional().default("active"),
    page: positiveInt(1_000_000).optional().default(1),
    pageSize: positiveInt(SIGNUP_LIST_LIMITS.maxPageSize).optional().default(SIGNUP_LIST_LIMITS.defaultPageSize),
  })
  .strict();

type QueryInput = URLSearchParams | Record<string, string | string[] | undefined>;

function queryRecord(input: QueryInput): Record<string, string> {
  const record: Record<string, string> = {};
  if (input instanceof URLSearchParams) {
    for (const [key, value] of input) if (!(key in record)) record[key] = value;
    return record;
  }
  for (const [key, value] of Object.entries(input)) {
    const first = Array.isArray(value) ? value[0] : value;
    if (typeof first === "string") record[key] = first;
  }
  return record;
}

/** Strict parse for the API: any unknown key or out-of-range value is a 400. */
export function parseSignupListQuery(
  input: QueryInput,
): { ok: true; filters: SignupListFilters } | { ok: false } {
  const parsed = signupListQuerySchema.safeParse(queryRecord(input));
  return parsed.success ? { ok: true, filters: parsed.data } : { ok: false };
}

/** Lenient parse for the page: each bad value falls back to its default, unknown keys are ignored. */
export function signupListFiltersFromSearchParams(input: QueryInput): SignupListFilters {
  const record = queryRecord(input);
  const filters = { ...DEFAULT_SIGNUP_LIST_FILTERS };
  for (const key of Object.keys(DEFAULT_SIGNUP_LIST_FILTERS) as Array<keyof SignupListFilters>) {
    if (record[key] === undefined) continue;
    const parsed = signupListQuerySchema.safeParse({ [key]: record[key] });
    if (parsed.success) Object.assign(filters, { [key]: parsed.data[key] });
  }
  return filters;
}

/** The query string for these filters, without the defaults. Pagination is left out when `withPage` is false. */
export function signupListQueryString(filters: SignupListFilters, { withPage = true } = {}): string {
  const params = new URLSearchParams();
  if (filters.q) params.set("q", filters.q);
  if (filters.formId) params.set("formId", filters.formId);
  if (filters.paymentStatus !== "all") params.set("paymentStatus", filters.paymentStatus);
  if (filters.waiverStatus !== "all") params.set("waiverStatus", filters.waiverStatus);
  if (filters.spotConfirmed !== "all") params.set("spotConfirmed", filters.spotConfirmed);
  if (filters.cancelled !== "active") params.set("cancelled", filters.cancelled);
  if (withPage && filters.page !== 1) params.set("page", String(filters.page));
  if (withPage && filters.pageSize !== SIGNUP_LIST_LIMITS.defaultPageSize) params.set("pageSize", String(filters.pageSize));
  return params.toString();
}

// ---- Search sanitization ----------------------------------------------------------------------

// PostgREST reads , ( ) as filter-list syntax, " and \ as quoting, { } as array literals and * as a
// like wildcard; control characters have no place in a search. All of them are dropped, so a search
// can never add or change a filter clause.
const SEARCH_DROPPED = /[\u0000-\u001f\u007f,()"\\{}*]/g;

/** The search text with PostgREST syntax removed and spaces collapsed; "" when nothing is left. */
export function sanitizeSignupSearch(value: string): string {
  return value.replace(SEARCH_DROPPED, " ").replace(/\s+/g, " ").trim().slice(0, SIGNUP_LIST_LIMITS.search);
}

/** A sanitized term as an ILIKE pattern: % and _ match themselves, wrapped in % for "contains". */
export function ilikeContainsPattern(term: string): string {
  return `%${term.replace(/[%_]/g, (character) => `\\${character}`)}%`;
}

/**
 * The PostgREST `or` filter for one search: contact email, the participant name answer, and the
 * name a standalone (email-matched) waiver was signed for. The signer name matches the exact full
 * name, case-sensitively (PostgREST has no partial match over text[] elements). Null when the search
 * is empty.
 */
export function signupSearchOrFilter(rawSearch: string): string | null {
  const term = sanitizeSignupSearch(rawSearch);
  if (!term) return null;
  const pattern = ilikeContainsPattern(term);
  return [
    `contact_email.ilike.${pattern}`,
    `contact_email_normalized.ilike.${pattern}`,
    `answers->>participant_name.ilike.${pattern}`,
    `email_matched_signed_for_names.cs.{"${term}"}`,
  ].join(",");
}

// ---- Row shape --------------------------------------------------------------------------------

export type SignupWaiverStatus = {
  waiver_id: string;
  waiver_title: string;
  signed: boolean;
  match_kind: "direct" | "email" | null;
  signature_id: string | null;
  waiver_version_id: string | null;
  signed_at: string | null;
  typed_name: string | null;
  signed_for_name: string | null;
};

export type SignupPaymentStatus = "unpaid" | "paid" | "waived" | "refunded";

/** One onzio.signup_list row as the admin sees it (club_id is never sent to the browser). */
export type SignupListRow = {
  signup_id: string;
  form_id: string;
  form_slug: string;
  form_title: string;
  form_kind: string;
  form_capacity: number | null;
  form_collect_payment: boolean;
  participant_type: "adult" | "minor";
  answers: Record<string, unknown>;
  contact_email: string;
  contact_email_normalized: string;
  price_option_id: string | null;
  price_label: string | null;
  amount_cents: number;
  spot_confirmed_at: string | null;
  spot_confirmed: boolean;
  cancelled_at: string | null;
  cancelled_by: string | null;
  submitted_at: string;
  payment_id: string | null;
  payment_status: SignupPaymentStatus | null;
  payment_method_id: string | null;
  payment_method_label: string | null;
  payment_method_kind: string | null;
  payment_provider: string | null;
  amount_refunded_cents: number;
  payment_confirmed_at: string | null;
  payment_confirmed_via: string | null;
  has_active_hold: boolean;
  active_hold_capture_before: string | null;
  waivers_required_count: number;
  waivers_signed_count: number;
  all_waivers_signed: boolean;
  waiver_statuses: SignupWaiverStatus[];
  has_email_matched_waiver: boolean;
  email_matched_signed_for_names: string[];
};

export type SignupListPage = {
  items: SignupListRow[];
  totalCount: number;
  page: number;
  pageSize: number;
  totalPages: number;
};

export type SignupFieldLabel = { key: string; label: string; fieldType: string };

export type SignupPaymentEvent = {
  id: string;
  fromStatus: string | null;
  toStatus: string;
  amountCents: number | null;
  actorType: string;
  reason: string | null;
  createdAt: string;
};

export type SignupPaymentAttempt = {
  id: string;
  provider: string;
  environment: string;
  outcome: string;
  captureMode: string;
  captureBefore: string | null;
  expiresAt: string | null;
  createdAt: string;
};

export type SignupWaiverRequest = {
  id: string;
  waiverId: string;
  recipientEmail: string;
  expiresAt: string;
  sentAt: string;
};

export type SignupManualPaymentMethod = { id: string; label: string };

export type SignupResponseDetail = {
  signup: SignupListRow;
  fields: SignupFieldLabel[];
  paymentEvents: SignupPaymentEvent[];
  paymentAttempts: SignupPaymentAttempt[];
  waiverRequests: SignupWaiverRequest[];
  manualPaymentMethods: SignupManualPaymentMethod[];
};

const NAME_ANSWER_KEYS =["participant_name", "name", "full_name", "player_name", "child_name"] as const;

/** The participant's name from the answers (the core participant_name question first), or "". */
export function participantNameFromAnswers(answers: Record<string, unknown> | null | undefined): string {
  if (!answers) return "";
  for (const key of NAME_ANSWER_KEYS) {
    const value = answers[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  const first = typeof answers.first_name === "string" ? answers.first_name.trim() : "";
  const last = typeof answers.last_name === "string" ? answers.last_name.trim() : "";
  return [first, last].filter(Boolean).join(" ");
}

/** Whether a manual "Mark paid" undo applies: staff confirmed it, not a provider. */
export function isStaffConfirmedPayment(row: Pick<SignupListRow, "payment_status" | "payment_confirmed_via" | "payment_provider">): boolean {
  return row.payment_status === "paid" && row.payment_confirmed_via === "staff" && row.payment_provider === "manual";
}

/** Whether a payment reminder applies: an unpaid, active sign-up with no card hold and money due. */
export function paymentReminderApplies(
  row: Pick<SignupListRow, "cancelled_at" | "payment_status" | "amount_cents" | "has_active_hold">,
): boolean {
  return row.cancelled_at === null && row.payment_status === "unpaid" && row.amount_cents > 0 && !row.has_active_hold;
}

// ---- Action bodies ----------------------------------------------------------------------------

const reason = z
  .string()
  .trim()
  .max(SIGNUP_LIST_LIMITS.reason)
  .nullable()
  .optional()
  .transform((value) => value || null);
const operationId = uuid.optional();

export const markPaidBodySchema = z
  .object({ methodId: uuid.nullable().optional().transform((value) => value ?? null), reason, operationId })
  .strict();

export const reasonOnlyBodySchema = z.object({ reason, operationId }).strict();

export const markRefundedBodySchema = z
  .object({
    amountRefundedCents: z.number().int().min(1).max(SIGNUP_LIST_LIMITS.maxAmountCents),
    releaseSpot: z.boolean().optional().default(true),
    reason,
    operationId,
  })
  .strict();

export const cancelBodySchema = z.object({ operationId }).strict();

export const reminderBodySchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("payment"), operationId }).strict(),
  z.object({ kind: z.literal("waiver"), waiverId: uuid, operationId }).strict(),
]);

export type MarkPaidBody = z.infer<typeof markPaidBodySchema>;
export type ReasonOnlyBody = z.infer<typeof reasonOnlyBodySchema>;
export type MarkRefundedBody = z.infer<typeof markRefundedBodySchema>;
export type CancelBody = z.infer<typeof cancelBodySchema>;
export type ReminderBody = z.infer<typeof reminderBodySchema>;

/** Parses an action body; a missing body counts as an empty object. Null when invalid. */
export function parseActionBody<T>(schema: z.ZodType<T>, body: unknown): T | null {
  const parsed = schema.safeParse(body === undefined || body === null ? {} : body);
  return parsed.success ? parsed.data : null;
}
