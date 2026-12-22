import {
  sendSignupPaymentReminderEmail,
  type SignupPaymentReminderEmailStatus,
  type SignupPaymentReminderMethod,
} from "@/lib/email/send-signup-payment-reminder-email";
import { createClient } from "@/lib/supabase-server";
import { SignupsReadError, type RpcResult } from "@/lib/signups/payment-methods-service";
import {
  CSV_EXPORT_MAX_ROWS,
  paymentReminderApplies,
  signupSearchOrFilter,
  type SignupFieldLabel,
  type SignupListFilters,
  type SignupListPage,
  type SignupListRow,
  type SignupManualPaymentMethod,
  type SignupPaymentAttempt,
  type SignupPaymentEvent,
  type SignupPaymentStatus,
  type SignupResponseDetail,
  type SignupWaiverRequest,
  type SignupWaiverStatus,
} from "@/lib/signups/responses-schema";
import type { SignupsDatabaseError } from "@/lib/signups/rpc-errors";

// The admin sign-ups list (SIGNUPS P7). Every read goes through the signed-in person's own client
// and the staff read policies (onzio.signup_list is security invoker); every change goes through
// the M1b owner/admin RPCs (mark_signup_payment_paid, undo_mark_signup_payment_paid,
// waive_signup_payment, mark_signup_payment_refunded, cancel_signup). Nothing here writes a table.
// Token hashes are never selected.

type UserClient = Awaited<ReturnType<typeof createClient>>;

// Every signup_list column except club_id (the filter, never sent to the browser).
export const SIGNUP_LIST_COLUMNS = "signup_id, form_id, form_slug, form_title, form_kind, form_capacity, form_collect_payment, participant_type, answers, contact_email, contact_email_normalized, price_option_id, price_label, amount_cents, spot_confirmed_at, spot_confirmed, cancelled_at, cancelled_by, submitted_at, payment_id, payment_status, payment_method_id, payment_method_label, payment_method_kind, payment_provider, amount_refunded_cents, payment_confirmed_at, payment_confirmed_via, has_active_hold, active_hold_capture_before, waivers_required_count, waivers_signed_count, all_waivers_signed, waiver_statuses, has_email_matched_waiver, email_matched_signed_for_names";

const PAYMENT_STATUSES: readonly SignupPaymentStatus[] = ["unpaid", "paid", "waived", "refunded"];
// PostgREST's default max_rows on hosted projects; exports read in pages of this size.
const READ_BATCH = 1000;

const str = (value: unknown): string => (typeof value === "string" ? value : "");
const strOrNull = (value: unknown): string | null => (typeof value === "string" ? value : null);
const int = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) ? value : 0);
const intOrNull = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? value : null);

function parseWaiverStatus(value: unknown): SignupWaiverStatus | null {
  if (!value || typeof value !== "object") return null;
  const status = value as Record<string, unknown>;
  if (typeof status.waiver_id !== "string") return null;
  return {
    waiver_id: status.waiver_id,
    waiver_title: str(status.waiver_title),
    signed: status.signed === true,
    match_kind: status.match_kind === "direct" || status.match_kind === "email" ? status.match_kind : null,
    signature_id: strOrNull(status.signature_id),
    waiver_version_id: strOrNull(status.waiver_version_id),
    signed_at: strOrNull(status.signed_at),
    typed_name: strOrNull(status.typed_name),
    signed_for_name: strOrNull(status.signed_for_name),
  };
}

export function parseSignupListRow(row: Record<string, unknown>): SignupListRow {
  const answers = row.answers && typeof row.answers === "object" && !Array.isArray(row.answers)
    ? (row.answers as Record<string, unknown>)
    : {};
  return {
    signup_id: str(row.signup_id),
    form_id: str(row.form_id),
    form_slug: str(row.form_slug),
    form_title: str(row.form_title),
    form_kind: str(row.form_kind),
    form_capacity: intOrNull(row.form_capacity),
    form_collect_payment: row.form_collect_payment === true,
    participant_type: row.participant_type === "minor" ? "minor" : "adult",
    answers,
    contact_email: str(row.contact_email),
    contact_email_normalized: str(row.contact_email_normalized),
    price_option_id: strOrNull(row.price_option_id),
    price_label: strOrNull(row.price_label),
    amount_cents: int(row.amount_cents),
    spot_confirmed_at: strOrNull(row.spot_confirmed_at),
    spot_confirmed: row.spot_confirmed === true,
    cancelled_at: strOrNull(row.cancelled_at),
    cancelled_by: strOrNull(row.cancelled_by),
    submitted_at: str(row.submitted_at),
    payment_id: strOrNull(row.payment_id),
    payment_status: PAYMENT_STATUSES.includes(row.payment_status as SignupPaymentStatus)
      ? (row.payment_status as SignupPaymentStatus)
      : null,
    payment_method_id: strOrNull(row.payment_method_id),
    payment_method_label: strOrNull(row.payment_method_label),
    payment_method_kind: strOrNull(row.payment_method_kind),
    payment_provider: strOrNull(row.payment_provider),
    amount_refunded_cents: int(row.amount_refunded_cents),
    payment_confirmed_at: strOrNull(row.payment_confirmed_at),
    payment_confirmed_via: strOrNull(row.payment_confirmed_via),
    has_active_hold: row.has_active_hold === true,
    active_hold_capture_before: strOrNull(row.active_hold_capture_before),
    waivers_required_count: int(row.waivers_required_count),
    waivers_signed_count: int(row.waivers_signed_count),
    all_waivers_signed: row.all_waivers_signed === true,
    waiver_statuses: Array.isArray(row.waiver_statuses)
      ? row.waiver_statuses.map(parseWaiverStatus).filter((status): status is SignupWaiverStatus => status !== null)
      : [],
    has_email_matched_waiver: row.has_email_matched_waiver === true,
    email_matched_signed_for_names: Array.isArray(row.email_matched_signed_for_names)
      ? row.email_matched_signed_for_names.filter((name): name is string => typeof name === "string")
      : [],
  };
}

// The PostgREST builder methods the filters use. Typed loosely: the server client is untyped, and
// each method returns the same builder.
type FilterableQuery = {
  eq(column: string, value: unknown): FilterableQuery;
  gt(column: string, value: unknown): FilterableQuery;
  is(column: string, value: null): FilterableQuery;
  not(column: string, operator: string, value: unknown): FilterableQuery;
  or(filters: string): FilterableQuery;
};

/** Applies the club scope and every active filter. The search is sanitized into one `or` clause. */
export function applySignupListFilters<Q>(query: Q, clubId: string, filters: SignupListFilters): Q {
  let next = (query as unknown as FilterableQuery).eq("club_id", clubId);
  const search = signupSearchOrFilter(filters.q);
  if (search) next = next.or(search);
  if (filters.formId) next = next.eq("form_id", filters.formId);

  if (filters.paymentStatus === "hold_active") next = next.eq("has_active_hold", true);
  else if (filters.paymentStatus === "free") next = next.is("payment_status", null);
  else if (filters.paymentStatus !== "all") next = next.eq("payment_status", filters.paymentStatus);

  if (filters.waiverStatus === "signed") next = next.eq("all_waivers_signed", true).gt("waivers_required_count", 0);
  else if (filters.waiverStatus === "unsigned") next = next.eq("all_waivers_signed", false);
  else if (filters.waiverStatus === "email_matched") next = next.eq("has_email_matched_waiver", true);

  if (filters.spotConfirmed !== "all") next = next.eq("spot_confirmed", filters.spotConfirmed === "confirmed");

  if (filters.cancelled === "active") next = next.is("cancelled_at", null);
  else if (filters.cancelled === "cancelled") next = next.not("cancelled_at", "is", null);
  return next as unknown as Q;
}

function signupListQuery(supabase: UserClient, clubId: string, filters: SignupListFilters, withCount = false) {
  const base = supabase
    .schema("onzio")
    .from("signup_list")
    .select(SIGNUP_LIST_COLUMNS, withCount ? { count: "exact" } : undefined);
  return applySignupListFilters(base, clubId, filters);
}

function signupListCount(supabase: UserClient, clubId: string, filters: SignupListFilters) {
  const base = supabase.schema("onzio").from("signup_list").select("signup_id", { count: "exact", head: true });
  return applySignupListFilters(base, clubId, filters);
}

/** One page of the club's sign-ups, newest first (ties broken by id), with the total match count. */
export async function listSignupResponses(
  supabase: UserClient,
  clubId: string,
  filters: SignupListFilters,
): Promise<SignupListPage> {
  const from = (filters.page - 1) * filters.pageSize;
  const { data, error, count } = await signupListQuery(supabase, clubId, filters, true)
    .order("submitted_at", { ascending: false })
    .order("signup_id", { ascending: false })
    .range(from, from + filters.pageSize - 1);

  let totalCount = typeof count === "number" ? count : 0;
  let rows = (data ?? []) as Record<string, unknown>[];
  if (error) {
    // PGRST103: the page starts past the last match. Answer an empty page with the real total.
    if ((error as { code?: string }).code !== "PGRST103") throw new SignupsReadError("signup_list");
    const counted = await signupListCount(supabase, clubId, filters);
    if (counted.error) throw new SignupsReadError("signup_list");
    totalCount = typeof counted.count === "number" ? counted.count : 0;
    rows = [];
  }
  return {
    items: rows.map(parseSignupListRow),
    totalCount,
    page: filters.page,
    pageSize: filters.pageSize,
    totalPages: Math.max(1, Math.ceil(totalCount / filters.pageSize)),
  };
}

/** Up to CSV_EXPORT_MAX_ROWS matching sign-ups, in list order, and whether more matched. */
export async function listSignupRowsForExport(
  supabase: UserClient,
  clubId: string,
  filters: SignupListFilters,
  maxRows = CSV_EXPORT_MAX_ROWS,
): Promise<{ rows: SignupListRow[]; truncated: boolean }> {
  const wanted = maxRows + 1;
  const rows: SignupListRow[] = [];
  while (rows.length < wanted) {
    const from = rows.length;
    const to = Math.min(from + READ_BATCH, wanted) - 1;
    const { data, error } = await signupListQuery(supabase, clubId, filters)
      .order("submitted_at", { ascending: false })
      .order("signup_id", { ascending: false })
      .range(from, to);
    if (error) {
      if ((error as { code?: string }).code === "PGRST103") break;
      throw new SignupsReadError("signup_list");
    }
    const batch = ((data ?? []) as Record<string, unknown>[]).map(parseSignupListRow);
    rows.push(...batch);
    if (batch.length < to - from + 1) break;
  }
  return { rows: rows.slice(0, maxRows), truncated: rows.length > maxRows };
}

/** One sign-up of this club, or null when it is not this club's (or the person cannot read it). */
export async function getSignupListRow(supabase: UserClient, clubId: string, signupId: string): Promise<SignupListRow | null> {
  const { data, error } = await supabase
    .schema("onzio")
    .from("signup_list")
    .select(SIGNUP_LIST_COLUMNS)
    .eq("club_id", clubId)
    .eq("signup_id", signupId)
    .maybeSingle();
  if (error) throw new SignupsReadError("signup_list");
  return data ? parseSignupListRow(data as Record<string, unknown>) : null;
}

/** The club's enabled manual ways to pay, for the "Mark paid" method picker. */
export async function listManualPaymentMethods(supabase: UserClient, clubId: string): Promise<SignupManualPaymentMethod[]> {
  const { data, error } = await supabase
    .schema("onzio")
    .from("club_payment_methods")
    .select("id, label")
    .eq("club_id", clubId)
    .eq("kind", "manual")
    .eq("enabled", true)
    .order("position", { ascending: true });
  if (error) throw new SignupsReadError("club_payment_methods");
  return ((data ?? []) as Record<string, unknown>[]).map((row) => ({ id: str(row.id), label: str(row.label) }));
}

type Rows = { data: unknown; error: unknown };
const rowsOf = (result: Rows) => (result.data ?? []) as Record<string, unknown>[];
const EMPTY: Rows = { data: [], error: null };

/** Everything the sign-up detail shows, or null when the sign-up is not this club's. */
export async function getSignupResponseDetail(
  supabase: UserClient,
  clubId: string,
  signupId: string,
): Promise<SignupResponseDetail | null> {
  const signup = await getSignupListRow(supabase, clubId, signupId);
  if (!signup) return null;
  const onzio = supabase.schema("onzio");
  const paymentId = signup.payment_id;

  const [fields, events, attempts, requests, manualPaymentMethods] = await Promise.all([
    onzio.from("form_fields").select("field_key, label, field_type, position")
      .eq("club_id", clubId).eq("form_id", signup.form_id).order("position", { ascending: true }),
    paymentId
      ? onzio.from("signup_payment_events")
        .select("id, from_status, to_status, amount_cents, actor_type, reason, created_at")
        .eq("club_id", clubId).eq("payment_id", paymentId).order("created_at", { ascending: false })
      : Promise.resolve(EMPTY),
    paymentId
      ? onzio.from("signup_payment_attempts")
        .select("id, provider, environment, outcome, capture_mode, capture_before, expires_at, created_at")
        .eq("club_id", clubId).eq("payment_id", paymentId).order("created_at", { ascending: false })
      : Promise.resolve(EMPTY),
    onzio.from("waiver_requests").select("id, waiver_id, recipient_email, expires_at, sent_at")
      .eq("club_id", clubId).eq("signup_id", signupId).order("sent_at", { ascending: false }),
    listManualPaymentMethods(supabase, clubId),
  ]);
  for (const [name, result] of [
    ["form_fields", fields],
    ["signup_payment_events", events],
    ["signup_payment_attempts", attempts],
    ["waiver_requests", requests],
  ] as const) {
    if ((result as Rows).error) throw new SignupsReadError(name);
  }

  return {
    signup,
    fields: rowsOf(fields as Rows).map((row): SignupFieldLabel => ({
      key: str(row.field_key),
      label: str(row.label),
      fieldType: str(row.field_type),
    })),
    paymentEvents: rowsOf(events as Rows).map((row): SignupPaymentEvent => ({
      id: String(row.id ?? ""),
      fromStatus: strOrNull(row.from_status),
      toStatus: str(row.to_status),
      amountCents: intOrNull(row.amount_cents),
      actorType: str(row.actor_type),
      reason: strOrNull(row.reason),
      createdAt: str(row.created_at),
    })),
    paymentAttempts: rowsOf(attempts as Rows).map((row): SignupPaymentAttempt => ({
      id: str(row.id),
      provider: str(row.provider),
      environment: str(row.environment),
      outcome: str(row.outcome),
      captureMode: str(row.capture_mode),
      captureBefore: strOrNull(row.capture_before),
      expiresAt: strOrNull(row.expires_at),
      createdAt: str(row.created_at),
    })),
    waiverRequests: rowsOf(requests as Rows).map((row): SignupWaiverRequest => ({
      id: str(row.id),
      waiverId: str(row.waiver_id),
      recipientEmail: str(row.recipient_email),
      expiresAt: str(row.expires_at),
      sentAt: str(row.sent_at),
    })),
    manualPaymentMethods,
  };
}

// ---------------------------------------------------------------------------------------------
// Owner/admin RPCs. Each runs on the signed-in person's own client, created here from the request
// cookies (never the service role). Call only from a route handler, after
// requireSignupsAdminAuthorization.

export type SignupPaymentActionResult = {
  signup_id: string;
  payment_id: string;
  status: SignupPaymentStatus;
  spot_confirmed_at: string | null;
};
export type SignupRefundResult = {
  signup_id: string;
  payment_id: string;
  status: SignupPaymentStatus;
  amount_refunded_cents: number;
  cancelled_at: string | null;
};
export type SignupCancelResult = {
  signup_id: string;
  cancelled_at: string;
  cancelled_by: string | null;
  has_active_hold: boolean;
};

async function callRpc<T>(name: string, args: Record<string, unknown>): Promise<RpcResult<T>> {
  const rpcClient = await createClient();
  const { data, error } = await rpcClient.schema("onzio").rpc(name, args);
  return { data: (data ?? null) as T | null, error: (error ?? null) as SignupsDatabaseError | null };
}

type ActionBase = { clubId: string; signupId: string; operationId: string };

export function markSignupPaymentPaid(input: ActionBase & { methodId: string | null; reason: string | null }) {
  return callRpc<SignupPaymentActionResult>("mark_signup_payment_paid", {
    p_club_id: input.clubId,
    p_signup_id: input.signupId,
    p_method_id: input.methodId,
    p_reason: input.reason,
    p_operation_id: input.operationId,
  });
}

export function undoMarkSignupPaymentPaid(input: ActionBase & { reason: string | null }) {
  return callRpc<SignupPaymentActionResult>("undo_mark_signup_payment_paid", {
    p_club_id: input.clubId,
    p_signup_id: input.signupId,
    p_reason: input.reason,
    p_operation_id: input.operationId,
  });
}

export function waiveSignupPayment(input: ActionBase & { reason: string | null }) {
  return callRpc<SignupPaymentActionResult>("waive_signup_payment", {
    p_club_id: input.clubId,
    p_signup_id: input.signupId,
    p_reason: input.reason,
    p_operation_id: input.operationId,
  });
}

export function markSignupPaymentRefunded(
  input: ActionBase & { amountRefundedCents: number; releaseSpot: boolean; reason: string | null },
) {
  return callRpc<SignupRefundResult>("mark_signup_payment_refunded", {
    p_club_id: input.clubId,
    p_signup_id: input.signupId,
    p_amount_refunded_cents: input.amountRefundedCents,
    p_release_spot: input.releaseSpot,
    p_provider_event_id: null,
    p_reason: input.reason,
    p_operation_id: input.operationId,
  });
}

export function cancelSignup(input: ActionBase) {
  return callRpc<SignupCancelResult>("cancel_signup", {
    p_club_id: input.clubId,
    p_signup_id: input.signupId,
    p_operation_id: input.operationId,
  });
}

// ---------------------------------------------------------------------------------------------
// Reminders.

export const REMINDER_COOLDOWN_MS = 5 * 60 * 1000;
const COOLDOWN_MAX_ENTRIES = 5000;

let paymentReminderSentAt = new Map<string, number>();

const RELEASED_SLOT = 0;

/**
 * Claims the per-(club, sign-up) payment reminder slot: false while a reminder for this sign-up was
 * sent (or is being sent by a concurrent request) in the last five minutes on this server instance.
 * The caller keeps the claim only when an email was actually sent, and otherwise calls
 * releasePaymentReminderSlot. Bounded: expired entries are dropped once the map grows, then the oldest.
 */
export function claimPaymentReminderSlot(clubId: string, signupId: string, now = Date.now()): boolean {
  const key = `${clubId}:${signupId}:payment`;
  const last = paymentReminderSentAt.get(key);
  if (last !== undefined && last !== RELEASED_SLOT && now - last < REMINDER_COOLDOWN_MS) return false;
  if (paymentReminderSentAt.size >= COOLDOWN_MAX_ENTRIES) {
    const fresh = [...paymentReminderSentAt].filter(([, sentAt]) => now - sentAt < REMINDER_COOLDOWN_MS);
    paymentReminderSentAt = new Map(fresh.slice(-Math.floor(COOLDOWN_MAX_ENTRIES / 2)));
  }
  paymentReminderSentAt.set(key, now);
  return true;
}

/**
 * Releases a claim made by claimPaymentReminderSlot(…, claimedAt) when nothing was sent. A newer
 * claim for the same sign-up is left alone. Marks the entry expired rather than removing it.
 */
export function releasePaymentReminderSlot(clubId: string, signupId: string, claimedAt: number): void {
  const key = `${clubId}:${signupId}:payment`;
  if (paymentReminderSentAt.get(key) === claimedAt) paymentReminderSentAt.set(key, RELEASED_SLOT);
}

/** Test hook: forget every payment reminder slot. */
export function resetPaymentReminderSlots(): void {
  paymentReminderSentAt = new Map();
}

/**
 * How a family can pay for this form: its enabled manual ways to pay (with instructions), and whether
 * it takes online payment. A form that links nothing uses the club's enabled manual ways to pay.
 */
export async function loadReminderPaymentOptions(
  supabase: UserClient,
  clubId: string,
  formId: string,
): Promise<{ methods: SignupPaymentReminderMethod[]; paysOnline: boolean }> {
  const onzio = supabase.schema("onzio");
  const [linked, enabled] = await Promise.all([
    onzio.from("form_payment_methods").select("method_id").eq("club_id", clubId).eq("form_id", formId),
    onzio.from("club_payment_methods").select("id, kind, label, instructions, link_url")
      .eq("club_id", clubId).eq("enabled", true).order("position", { ascending: true }),
  ]);
  if (linked.error) throw new SignupsReadError("form_payment_methods");
  if (enabled.error) throw new SignupsReadError("club_payment_methods");
  const linkedIds = new Set(rowsOf(linked).map((row) => str(row.method_id)));
  const all = rowsOf(enabled);
  const manual = all.filter((row) => row.kind === "manual" && (linkedIds.size === 0 || linkedIds.has(str(row.id))));
  return {
    methods: manual.map((row) => ({
      label: str(row.label),
      instructions: strOrNull(row.instructions),
      linkUrl: strOrNull(row.link_url),
    })),
    paysOnline: all.some((row) => row.kind === "provider" && linkedIds.has(str(row.id))),
  };
}

export type PaymentReminderOutcome =
  | { ok: true; emailStatus: SignupPaymentReminderEmailStatus }
  | { ok: false; code: "REMINDER_NOT_APPLICABLE" | "REMINDER_COOLDOWN_ACTIVE" };

/** Checks, rate-limits and sends one payment reminder. The email carries no status link. */
export async function sendPaymentReminder(
  supabase: UserClient,
  input: { clubId: string; clubName: string; signup: SignupListRow; reminderId: string },
): Promise<PaymentReminderOutcome> {
  const { signup } = input;
  if (!paymentReminderApplies(signup)) return { ok: false, code: "REMINDER_NOT_APPLICABLE" };
  const claimedAt = Date.now();
  if (!claimPaymentReminderSlot(input.clubId, signup.signup_id, claimedAt)) {
    return { ok: false, code: "REMINDER_COOLDOWN_ACTIVE" };
  }
  try {
    const { methods, paysOnline } = await loadReminderPaymentOptions(supabase, input.clubId, signup.form_id);
    const emailStatus = await sendSignupPaymentReminderEmail({
      signupId: signup.signup_id,
      reminderId: input.reminderId,
      recipientEmail: signup.contact_email,
      clubName: input.clubName,
      formTitle: signup.form_title,
      priceLabel: signup.price_label,
      amountCents: signup.amount_cents,
      methods,
      paysOnline,
    });
    // Only a sent reminder keeps the cooldown; a failed or skipped send can be retried at once.
    if (emailStatus.status !== "sent") releasePaymentReminderSlot(input.clubId, signup.signup_id, claimedAt);
    return { ok: true, emailStatus };
  } catch (error) {
    releasePaymentReminderSlot(input.clubId, signup.signup_id, claimedAt);
    throw error;
  }
}

/** When the newest waiver link for this sign-up and waiver was sent, or null. */
export async function latestWaiverRequestSentAt(
  supabase: UserClient,
  clubId: string,
  signupId: string,
  waiverId: string,
): Promise<string | null> {
  const { data, error } = await supabase
    .schema("onzio")
    .from("waiver_requests")
    .select("sent_at")
    .eq("club_id", clubId)
    .eq("signup_id", signupId)
    .eq("waiver_id", waiverId)
    .order("sent_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new SignupsReadError("waiver_requests");
  return data ? strOrNull((data as Record<string, unknown>).sent_at) : null;
}
