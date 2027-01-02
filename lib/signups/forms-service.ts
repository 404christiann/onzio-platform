import { createClient } from "@/lib/supabase-server";
import { formAvailability, type FormAvailability } from "@/lib/signups/form-dates";
import { countSpotsTaken } from "@/lib/signups/linked-forms";
import {
  FIELD_TYPES,
  FORM_KINDS,
  FORM_STATUSES,
  PARTICIPANT_MODES,
  PARTICIPANT_SCOPES,
  type FormDraft,
  type FormFieldDraft,
  type FormKind,
  type FormPriceDraft,
  type FormStatus,
  type SaveFormRequest,
  type WaiverOption,
} from "@/lib/signups/forms-schema";
import { SignupsReadError, type RpcResult } from "@/lib/signups/payment-methods-service";
import type { SignupsDatabaseError } from "@/lib/signups/rpc-errors";

// Sign-ups v2 form reads and the form RPCs. Every read and every write goes through the signed-in
// person's own client (staff RLS; onzio.save_form, publish_form, close_form, archive_form and
// restore_form_snapshot for changes, list_form_versions and read_form_version for earlier revisions).

type UserClient = Awaited<ReturnType<typeof createClient>>;

export type FormSummary = {
  id: string;
  slug: string;
  title: string;
  kind: FormKind;
  status: FormStatus;
  opensAt: string | null;
  closesAt: string | null;
  /** Status and dates read together, as of the load. */
  availability: FormAvailability;
  capacity: number | null;
  collectPayment: boolean;
  archived: boolean;
  revision: number;
  updatedAt: string | null;
};

export type FormDetail = {
  id: string;
  revision: number;
  status: FormStatus;
  archived: boolean;
  closedAt: string | null;
  opensAt: string | null;
  closesAt: string | null;
  /** Status and dates read together, as of the load. */
  availability: FormAvailability;
  /** The stored close date is behind us, as of the load: publishing is refused until it is moved or cleared. */
  closeDatePassed: boolean;
  draft: FormDraft;
  /** Price ids at least one sign-up points at; removing one deactivates it instead. */
  referencedPriceIds: string[];
};

export type FormSnapshotSummary = {
  revision: number;
  reason: string;
  createdAt: string;
  title: string;
  status: string;
  archived: boolean;
  fieldCount: number;
  priceCount: number;
};

const FORM_COLUMNS = "id, slug, title, description, kind, participant_mode, status, closed_at, archived_at, opens_at, closes_at, capacity, collect_payment, revision, updated_at";

function oneOf<T extends string>(values: readonly T[], value: unknown, fallback: T): T {
  return values.includes(value as T) ? (value as T) : fallback;
}

function revisionOf(value: unknown): number {
  const revision = typeof value === "string" ? Number(value) : value;
  return typeof revision === "number" && Number.isSafeInteger(revision) && revision >= 1 ? revision : 1;
}

function stringOrNull(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

/** The parts of a form row that say whether families can sign up. */
function availabilityFromRow(row: Record<string, unknown>) {
  const state = {
    status: oneOf(FORM_STATUSES, row.status, "draft"),
    archived: row.archived_at !== null && row.archived_at !== undefined,
    opensAt: stringOrNull(row.opens_at),
    closesAt: stringOrNull(row.closes_at),
  };
  return { ...state, availability: formAvailability(state) };
}

function summaryFromRow(row: Record<string, unknown>): FormSummary {
  return {
    id: String(row.id),
    slug: String(row.slug ?? ""),
    title: String(row.title ?? ""),
    kind: oneOf(FORM_KINDS, row.kind, "registration"),
    ...availabilityFromRow(row),
    capacity: typeof row.capacity === "number" ? row.capacity : null,
    collectPayment: row.collect_payment === true,
    revision: revisionOf(row.revision),
    updatedAt: stringOrNull(row.updated_at),
  };
}

function fieldFromRow(row: Record<string, unknown>): FormFieldDraft {
  return {
    field_key: String(row.field_key ?? ""),
    label: String(row.label ?? ""),
    field_type: oneOf(FIELD_TYPES, row.field_type, "short_text"),
    options: Array.isArray(row.options) ? row.options.filter((option): option is string => typeof option === "string") : [],
    required: row.required === true,
    is_core: row.is_core === true,
    participant_scope: oneOf(PARTICIPANT_SCOPES, row.participant_scope, "all"),
  };
}

function priceFromRow(row: Record<string, unknown>): FormPriceDraft {
  return {
    id: String(row.id),
    label: String(row.label ?? ""),
    amount_cents: typeof row.amount_cents === "number" ? row.amount_cents : 0,
    active: row.active === true,
  };
}

export async function listForms(supabase: UserClient, clubId: string): Promise<FormSummary[]> {
  const { data, error } = await supabase
    .schema("onzio")
    .from("forms")
    .select("id, slug, title, kind, status, capacity, collect_payment, archived_at, opens_at, closes_at, revision, updated_at")
    .eq("club_id", clubId)
    .order("updated_at", { ascending: false });
  if (error) throw new SignupsReadError("forms");
  return ((data ?? []) as Record<string, unknown>[]).map(summaryFromRow);
}

/** The price ids of this form that at least one sign-up points at, deduplicated. */
export async function listReferencedPriceIds(supabase: UserClient, clubId: string, formId: string): Promise<string[]> {
  const { data, error } = await supabase
    .schema("onzio")
    .from("signups")
    .select("price_option_id")
    .eq("club_id", clubId)
    .eq("form_id", formId)
    .not("price_option_id", "is", null);
  if (error) throw new SignupsReadError("signups");
  const ids = ((data ?? []) as Record<string, unknown>[])
    .map((row) => row.price_option_id)
    .filter((id): id is string => typeof id === "string");
  return [...new Set(ids)];
}

/** One form with its questions, prices, ways to pay and waivers, or null when it is not this club's. */
export async function loadFormDetail(supabase: UserClient, clubId: string, formId: string): Promise<FormDetail | null> {
  const onzio = supabase.schema("onzio");
  const formResult = await onzio.from("forms").select(FORM_COLUMNS).eq("club_id", clubId).eq("id", formId).maybeSingle();
  if (formResult.error) throw new SignupsReadError("forms");
  if (!formResult.data) return null;
  const form = formResult.data as Record<string, unknown>;

  const [fields, prices, methods, waivers, referencedPriceIds] = await Promise.all([
    onzio.from("form_fields").select("field_key, label, field_type, options, required, is_core, participant_scope, position")
      .eq("club_id", clubId).eq("form_id", formId).order("position", { ascending: true }),
    onzio.from("form_prices").select("id, label, amount_cents, active, position")
      .eq("club_id", clubId).eq("form_id", formId).order("position", { ascending: true }),
    onzio.from("form_payment_methods").select("method_id").eq("club_id", clubId).eq("form_id", formId),
    onzio.from("form_waivers").select("waiver_id, position")
      .eq("club_id", clubId).eq("form_id", formId).order("position", { ascending: true }),
    listReferencedPriceIds(supabase, clubId, formId),
  ]);
  for (const [name, result] of [["form_fields", fields], ["form_prices", prices], ["form_payment_methods", methods], ["form_waivers", waivers]] as const) {
    if (result.error) throw new SignupsReadError(name);
  }
  const rows = (result: { data: unknown }) => (result.data ?? []) as Row[];
  return detailFromRows(form, { fields: rows(fields), prices: rows(prices), methods: rows(methods), waivers: rows(waivers) }, referencedPriceIds);
}

type Row = Record<string, unknown>;

function detailFromRows(form: Row, parts: Record<"fields" | "prices" | "methods" | "waivers", Row[]>, referencedPriceIds: string[]): FormDetail {
  return {
    id: String(form.id),
    revision: revisionOf(form.revision),
    ...availabilityFromRow(form),
    closedAt: stringOrNull(form.closed_at),
    closeDatePassed: typeof form.closes_at === "string" && Date.parse(form.closes_at) <= Date.now(),
    draft: {
      slug: String(form.slug ?? ""),
      title: String(form.title ?? ""),
      description: String(form.description ?? ""),
      kind: oneOf(FORM_KINDS, form.kind, "registration"),
      participant_mode: oneOf(PARTICIPANT_MODES, form.participant_mode, "both"),
      capacity: typeof form.capacity === "number" ? form.capacity : null,
      collect_payment: form.collect_payment === true,
      fields: parts.fields.map(fieldFromRow),
      prices: parts.prices.map(priceFromRow),
      payment_method_ids: parts.methods.map((row) => String(row.method_id)).sort(),
      waiver_ids: parts.waivers.map((row) => String(row.waiver_id)),
    },
    referencedPriceIds,
  };
}

/**
 * Every form of the club that is not archived, newest change first, with all its parts. One query, so each form's parts
 * and its revision are from the same moment, and it takes one trip however many forms there are. Which prices sign-ups
 * use is left out: listReferencedPriceIds knows, for one form.
 */
export async function loadFormDetails(supabase: UserClient, clubId: string): Promise<FormDetail[]> {
  const { data, error } = await supabase
    .schema("onzio")
    .from("forms")
    .select(
      `${FORM_COLUMNS}, form_fields(field_key, label, field_type, options, required, is_core, participant_scope, position), ` +
      "form_prices(id, label, amount_cents, active, position), form_payment_methods(method_id), form_waivers(waiver_id, position)",
    )
    .eq("club_id", clubId)
    .is("archived_at", null)
    .order("updated_at", { ascending: false })
    .order("id", { ascending: true })
    .order("position", { referencedTable: "form_fields", ascending: true })
    .order("position", { referencedTable: "form_prices", ascending: true })
    .order("position", { referencedTable: "form_waivers", ascending: true });
  if (error) throw new SignupsReadError("forms");
  return ((data ?? []) as unknown as (Row & Record<"form_fields" | "form_prices" | "form_payment_methods" | "form_waivers", Row[]>)[]).map((row) =>
    detailFromRows(row, { fields: row.form_fields, prices: row.form_prices, methods: row.form_payment_methods, waivers: row.form_waivers }, []));
}

/** What decides whether families can sign up, at one revision of a form. */
export type FormVersionState = {
  revision: number;
  slug: string;
  status: FormStatus;
  archived: boolean;
  opensAt: string | null;
  closesAt: string | null;
  /** Null for no limit. */
  capacity: number | null;
};

function versionStateFromRow(row: Record<string, unknown>, revision: unknown): FormVersionState {
  const { status, archived, opensAt, closesAt } = availabilityFromRow(row);
  return { revision: revisionOf(revision), slug: String(row.slug ?? ""), status, archived, opensAt, closesAt, capacity: typeof row.capacity === "number" ? row.capacity : null };
}

/** The form as it is now, from one row, so the revision and the rest belong together. Null when it is not this club's. */
export async function loadFormState(supabase: UserClient, clubId: string, formId: string): Promise<FormVersionState | null> {
  const { data, error } = await supabase
    .schema("onzio")
    .from("forms")
    .select(FORM_COLUMNS)
    .eq("club_id", clubId)
    .eq("id", formId)
    .maybeSingle();
  if (error) throw new SignupsReadError("forms");
  const row = data as Record<string, unknown> | null;
  return row && versionStateFromRow(row, row.revision);
}

/** Spots taken on a form right now: confirmed ones and card holds. */
export async function loadSpotsTaken(supabase: UserClient, clubId: string, formId: string): Promise<number> {
  return countSpotsTaken(supabase.schema("onzio"), clubId, formId);
}

/** The club's waivers for the form builder's picker. Read only: waivers are edited elsewhere. */
export async function listWaiverOptions(supabase: UserClient, clubId: string): Promise<WaiverOption[]> {
  const { data, error } = await supabase
    .schema("onzio")
    .from("waivers")
    .select("id, title, current_version_id, archived_at")
    .eq("club_id", clubId)
    .order("title", { ascending: true });
  if (error) throw new SignupsReadError("waivers");
  return ((data ?? []) as Record<string, unknown>[]).map((row) => ({
    id: String(row.id),
    title: String(row.title ?? ""),
    published: typeof row.current_version_id === "string",
    archived: row.archived_at !== null && row.archived_at !== undefined,
  }));
}

// ---------------------------------------------------------------------------------------------
// RPC wrappers. Each runs on the signed-in person's own client, created here from the request
// cookies (never the service role), and passes the club, the operation id (idempotent retries)
// and, for changes to an existing form, the revision the editor loaded (optimistic locking).
// Call only from a route handler, after requireSignupsAdminAuthorization.

export type SaveFormResult = { form_id: string; revision: number; status: FormStatus };
export type LifecycleResult = { form_id: string; revision: number; status: FormStatus };

async function callRpc<T>(name: string, args: Record<string, unknown>): Promise<RpcResult<T>> {
  const rpcClient = await createClient();
  const { data, error } = await rpcClient.schema("onzio").rpc(name, args);
  return { data: (data ?? null) as T | null, error: (error ?? null) as SignupsDatabaseError | null };
}

function summarizeVersion(row: Record<string, unknown>): FormSnapshotSummary {
  return {
    revision: revisionOf(row.revision),
    // Only the daily cron closes a form with nobody behind it.
    reason: row.reason === "close" && row.actor_id === null ? "close_by_date" : String(row.reason ?? "save"),
    createdAt: String(row.created_at ?? ""),
    title: String(row.title ?? ""),
    status: String(row.status ?? ""),
    archived: row.archived_at !== null && row.archived_at !== undefined,
    fieldCount: Number(row.field_count ?? 0),
    priceCount: Number(row.price_count ?? 0),
  };
}

/** The form's newest 50 revisions, newest first, or null when the form is not this club's. */
export async function listFormSnapshots(clubId: string, formId: string): Promise<FormSnapshotSummary[] | null> {
  const { data, error } = await callRpc<Record<string, unknown>[]>("list_form_versions", { p_club_id: clubId, p_form_id: formId });
  if (error) throw new SignupsReadError("form_snapshots");
  return data && data.map(summarizeVersion);
}

/**
 * The form as it was at one earlier revision, or null. Snapshots are outside the schemas the API serves, so this
 * goes through onzio.read_form_version.
 */
export async function loadFormVersionState(clubId: string, formId: string, revision: number): Promise<FormVersionState | null> {
  const { data, error } = await callRpc<Record<string, unknown>>("read_form_version", {
    p_club_id: clubId, p_form_id: formId, p_revision: revision,
  });
  if (error) throw new SignupsReadError("form_snapshots");
  return data && versionStateFromRow(data, revision);
}

export function saveForm(clubId: string, request: SaveFormRequest, operationId: string) {
  return callRpc<SaveFormResult>("save_form", { p_club_id: clubId, p_request: request, p_operation_id: operationId });
}

export type FormLifecycleAction = "publish_form" | "close_form" | "archive_form";

export function changeFormLifecycle(
  action: FormLifecycleAction,
  input: { clubId: string; formId: string; expectedRevision: number; operationId: string },
) {
  return callRpc<LifecycleResult>(action, {
    p_club_id: input.clubId,
    p_form_id: input.formId,
    p_expected_revision: input.expectedRevision,
    p_operation_id: input.operationId,
  });
}

export function restoreFormSnapshot(
  input: { clubId: string; formId: string; targetRevision: number; expectedRevision: number; operationId: string },
) {
  return callRpc<LifecycleResult & { restored_revision: number }>("restore_form_snapshot", {
    p_club_id: input.clubId,
    p_form_id: input.formId,
    p_target_revision: input.targetRevision,
    p_expected_revision: input.expectedRevision,
    p_operation_id: input.operationId,
  });
}

export type { SignupsDatabaseError };
