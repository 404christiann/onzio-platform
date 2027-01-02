import { sendSignupConfirmationEmail } from "@/lib/email/send-signup-confirmation-email";
import {
  createPaymentProviderRegistry,
  isPaymentProviderId,
  type PaymentCaptureMode,
  type PaymentProviderRegistry,
} from "@/lib/signups/payment-provider";
import { createStripeSignupPaymentProvider } from "@/lib/signups/stripe-payment-provider";
import {
  coreEmailField,
  coreNameField,
  deriveSignupSpotStatus,
  failSignup,
  isParticipantTypeAllowed,
  normalizeFieldOptions,
  SIGNUP_FIELD_TYPES,
  SIGNUP_PENDING_PAYMENT_NOTICE,
  signupPublicErrorFromDatabase,
  validateFormAnswers,
  type PublicSignupField,
  type PublicSignupFormState,
  type PublicSignupFormView,
  type PublicSignupPaymentMethod,
  type PublicSignupStatusState,
  type PublicSignupStatusView,
  type PublicSignupStatusWaiver,
  type PublicSignupWaiver,
  type SignupFieldType,
  type SignupParticipantMode,
  type SignupParticipantScope,
  type SignupPaymentAction,
  type SignupPaymentStatus,
  type StartSignupCheckoutResponse,
  type SubmitSignupRequest,
  type SubmitSignupResponse,
} from "@/lib/signups/public-contracts";
import {
  generateSignupStatusToken,
  hashSignupStatusToken,
  isValidSignupStatusTokenFormat,
} from "@/lib/signups/public-tokens";
import { countSpotsTaken, readLinkedSignupForms } from "@/lib/signups/linked-forms";
import { spotsChanged } from "@/lib/signups/spots-changed";
import type { LinkedForm } from "@/lib/sign-up-state";
import { createServiceRoleClient } from "@/lib/supabase-service-role";
import { hashWaiverContent } from "@/lib/waiver-tokens";

// Public sign-ups, on the service-role boundary: every query is scoped by the club resolved from the
// trusted host (never a client-supplied club), reads are limited to what the public form and the
// token-authenticated status page show, and the single write is onzio.submit_signup, which is granted
// to service_role only. "Pay now" on the status page goes through the payment provider's adapter,
// which records its own attempts. The raw status token is returned to the participant once and never
// stored or logged; the database keeps its SHA-256 only.

type DatabaseError = { code?: string; message?: string } | null;
type QueryResult = { data: unknown; error: DatabaseError; count?: number | null };

type FormRow = {
  id: string;
  slug: string;
  title: string;
  description: string;
  participant_mode: SignupParticipantMode;
  status: "draft" | "open" | "closed";
  archived_at: string | null;
  capacity: number | null;
  collect_payment: boolean;
  opens_at: string | null;
  closes_at: string | null;
};

type FieldRow = {
  id: string;
  field_key: string;
  label: string;
  field_type: string;
  options: unknown;
  required: boolean;
  is_core: boolean;
  participant_scope: SignupParticipantScope;
  position: number;
};

type PriceRow = { id: string; label: string; amount_cents: number; position: number };

type MethodRow = {
  id: string;
  kind: "manual" | "provider";
  provider: string | null;
  label: string;
  instructions: string | null;
  link_url: string | null;
  position: number;
};

type WaiverRow = { id: string; title: string; current_version_id: string | null; archived_at: string | null };

type VersionRow = { id: string; waiver_id: string; version_number: number; body: string; content_sha256: string };

type SubmitSignupRpcResult = {
  signup_id: string;
  payment_id: string | null;
  amount_cents: number | null;
  spot_confirmed_at: string | null;
  already_existed: boolean;
};

type SignupListRow = {
  signup_id: string;
  form_id: string;
  form_title: string;
  form_capacity: number | null;
  form_collect_payment: boolean;
  participant_type: "minor" | "adult";
  answers: Record<string, unknown> | null;
  contact_email: string;
  price_label: string | null;
  amount_cents: number | null;
  spot_confirmed_at: string | null;
  cancelled_at: string | null;
  submitted_at: string;
  payment_id: string | null;
  payment_status: SignupPaymentStatus | null;
  payment_method_label: string | null;
  amount_refunded_cents: number | null;
  payment_confirmed_at: string | null;
  has_active_hold: boolean | null;
  waiver_statuses: unknown;
};

type ServiceClient = ReturnType<typeof createServiceRoleClient>;
type Onzio = ReturnType<ServiceClient["schema"]>;

/** Optional injected client (tests); defaults to the service-role client. */
export type SignupPublicServiceClient = Pick<ServiceClient, "schema">;

// Stripe Checkout is the one configured provider; its adapter reads config and clients per call.
const signupPaymentProviders: PaymentProviderRegistry = createPaymentProviderRegistry({
  stripe: createStripeSignupPaymentProvider(),
});

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function serviceSchema(client?: SignupPublicServiceClient): Onzio {
  return (client ?? createServiceRoleClient()).schema("onzio") as Onzio;
}

function readOne<T>(result: QueryResult): T | null {
  if (result.error) throw signupPublicErrorFromDatabase(result.error);
  return (result.data as T | null) ?? null;
}

function readList<T>(result: QueryResult): T[] {
  if (result.error) throw signupPublicErrorFromDatabase(result.error);
  return Array.isArray(result.data) ? (result.data as T[]) : [];
}

function isSignupFieldType(value: string): value is SignupFieldType {
  return (SIGNUP_FIELD_TYPES as readonly string[]).includes(value);
}

function hasIntactDigest(version: VersionRow): boolean {
  return hashWaiverContent(version.body) === version.content_sha256;
}

// ---- Reads ------------------------------------------------------------------------------------

async function loadFormBySlug(onzio: Onzio, clubId: string, formSlug: string) {
  return readOne<FormRow>(
    await onzio
      .from("forms")
      .select("id,slug,title,description,participant_mode,status,archived_at,capacity,collect_payment,opens_at,closes_at")
      .eq("club_id", clubId)
      .eq("slug", formSlug)
      .maybeSingle(),
  );
}

async function loadFields(onzio: Onzio, clubId: string, formId: string): Promise<PublicSignupField[]> {
  const rows = readList<FieldRow>(
    await onzio
      .from("form_fields")
      .select("id,field_key,label,field_type,options,required,is_core,participant_scope,position")
      .eq("club_id", clubId)
      .eq("form_id", formId)
      .order("position", { ascending: true }),
  );
  return rows
    .filter((row) => isSignupFieldType(row.field_type))
    .map((row) => ({
      id: row.id,
      key: row.field_key,
      label: row.label,
      type: row.field_type as SignupFieldType,
      options: row.field_type === "dropdown" ? normalizeFieldOptions(row.options) : [],
      required: row.required,
      isCore: row.is_core,
      participantScope: row.participant_scope,
      position: row.position,
    }))
    .sort((a, b) => a.position - b.position);
}

async function loadActivePrices(onzio: Onzio, clubId: string, formId: string) {
  const rows = readList<PriceRow>(
    await onzio
      .from("form_prices")
      .select("id,label,amount_cents,position")
      .eq("club_id", clubId)
      .eq("form_id", formId)
      .eq("active", true)
      .order("position", { ascending: true }),
  );
  return rows
    .sort((a, b) => a.position - b.position)
    .map((row) => ({ id: row.id, label: row.label, amountCents: row.amount_cents }));
}

async function loadEnabledPaymentMethods(
  onzio: Onzio,
  clubId: string,
  formId: string,
): Promise<PublicSignupPaymentMethod[]> {
  const links = readList<{ method_id: string }>(
    await onzio.from("form_payment_methods").select("method_id").eq("club_id", clubId).eq("form_id", formId),
  );
  if (links.length === 0) return [];
  const rows = readList<MethodRow>(
    await onzio
      .from("club_payment_methods")
      .select("id,kind,provider,label,instructions,link_url,position")
      .eq("club_id", clubId)
      .eq("enabled", true)
      .in("id", links.map((link) => link.method_id))
      .order("position", { ascending: true }),
  );
  const methods: PublicSignupPaymentMethod[] = [];
  for (const row of rows.sort((a, b) => a.position - b.position)) {
    if (row.kind === "provider") {
      if (!isPaymentProviderId(row.provider)) continue;
      methods.push({ id: row.id, kind: "provider", provider: row.provider, label: row.label, instructions: row.instructions, linkUrl: null });
    } else {
      const linkUrl = row.link_url && row.link_url.startsWith("https://") ? row.link_url : null;
      methods.push({ id: row.id, kind: "manual", provider: null, label: row.label, instructions: row.instructions, linkUrl });
    }
  }
  return methods;
}

/** Attached, non-archived, published waivers; null when a published version fails its digest check. */
async function loadSignableWaivers(onzio: Onzio, clubId: string, formId: string): Promise<PublicSignupWaiver[] | null> {
  const links = readList<{ waiver_id: string; position: number }>(
    await onzio
      .from("form_waivers")
      .select("waiver_id,position")
      .eq("club_id", clubId)
      .eq("form_id", formId)
      .order("position", { ascending: true }),
  );
  if (links.length === 0) return [];
  const waivers = readList<WaiverRow>(
    await onzio
      .from("waivers")
      .select("id,title,current_version_id,archived_at")
      .eq("club_id", clubId)
      .in("id", links.map((link) => link.waiver_id)),
  ).filter((waiver) => waiver.archived_at === null && waiver.current_version_id !== null);
  if (waivers.length === 0) return [];
  const versions = readList<VersionRow>(
    await onzio
      .from("waiver_versions")
      .select("id,waiver_id,version_number,body,content_sha256")
      .eq("club_id", clubId)
      .in("id", waivers.map((waiver) => waiver.current_version_id as string)),
  );

  const byId = new Map(waivers.map((waiver) => [waiver.id, waiver]));
  const signable: PublicSignupWaiver[] = [];
  for (const link of [...links].sort((a, b) => a.position - b.position)) {
    const waiver = byId.get(link.waiver_id);
    if (!waiver) continue;
    const version = versions.find((row) => row.id === waiver.current_version_id && row.waiver_id === waiver.id);
    if (!version || !hasIntactDigest(version)) {
      console.error("signup waiver version unavailable", { waiverVersionId: waiver.current_version_id });
      return null;
    }
    signable.push({
      waiverId: waiver.id,
      title: waiver.title,
      versionId: version.id,
      versionNumber: version.version_number,
      body: version.body,
      contentSha256: version.content_sha256,
    });
  }
  return signable;
}

// The database's clock refused the form; this one only picks the words, so allow for the two being a little apart.
const CLOCK_SKEW_MS = 60_000;

/** Whether the open date is the one thing in the way of a form the database just refused. */
async function opensLater(onzio: Onzio, clubId: string, form: FormRow): Promise<boolean> {
  const now = Date.now();
  if (!form.opens_at || Date.parse(form.opens_at) <= now - CLOCK_SKEW_MS) return false;
  if (form.closes_at && Date.parse(form.closes_at) <= now) return false;
  return readOne<boolean>(
    (await onzio.rpc("form_links_accepting", { p_club_id: clubId, p_form_id: form.id })) as QueryResult,
  ) === true;
}

async function loadFormState(onzio: Onzio, clubId: string, formSlug: string): Promise<PublicSignupFormState> {
  const form = await loadFormBySlug(onzio, clubId, formSlug);
  // Draft and archived forms are indistinguishable from a missing one.
  if (!form || form.archived_at !== null || form.status === "draft") return { status: "not_found" };
  if (form.status !== "open") return { status: "closed", form: { title: form.title } };
  // The form's own dates, and the programs or tryouts using it; onzio.submit_signup applies the same rule.
  const accepting = readOne<boolean>(
    (await onzio.rpc("form_accepting", { p_club_id: clubId, p_form_id: form.id })) as QueryResult,
  );
  if (accepting !== true) {
    return form.opens_at && (await opensLater(onzio, clubId, form))
      ? { status: "scheduled", form: { title: form.title, opensAt: form.opens_at } }
      : { status: "closed", form: { title: form.title } };
  }

  const [fields, prices, paymentMethods, waivers, spotsTaken] = await Promise.all([
    loadFields(onzio, clubId, form.id),
    form.collect_payment ? loadActivePrices(onzio, clubId, form.id) : Promise.resolve([]),
    form.collect_payment ? loadEnabledPaymentMethods(onzio, clubId, form.id) : Promise.resolve([]),
    loadSignableWaivers(onzio, clubId, form.id),
    form.capacity === null ? Promise.resolve(0) : countSpotsTaken(onzio, clubId, form.id),
  ]);
  if (waivers === null) return { status: "unavailable", form: { title: form.title } };

  const spotsLeft = form.capacity === null ? null : Math.max(form.capacity - spotsTaken, 0);
  const view: PublicSignupFormView = {
    id: form.id,
    slug: form.slug,
    title: form.title,
    description: form.description,
    participantMode: form.participant_mode,
    capacity: form.capacity,
    spotsLeft,
    isFull: spotsLeft !== null && spotsLeft <= 0,
    collectPayment: form.collect_payment,
    fields,
    prices,
    paymentMethods,
    waivers,
  };
  return { status: "open", form: view };
}

/** The public form for a slug within the verified club. Never reveals draft or archived forms. */
export async function loadPublicSignupForm(input: {
  clubId: string;
  formSlug: string;
  client?: SignupPublicServiceClient;
}): Promise<PublicSignupFormState> {
  return loadFormState(serviceSchema(input.client), input.clubId, input.formSlug);
}

/**
 * The sign-up forms that a club's programs or tryouts link to, by id: slug, prices and whether an open one is
 * full, and only "closed" or the open date for the others. A draft is left out. onzio.forms has no public read
 * policy, so the public pages get this summary from here instead. It holds nothing about a person and is the
 * same for every visitor.
 */
export async function loadLinkedSignupForms(
  clubId: string,
  formIds: readonly string[],
  client?: SignupPublicServiceClient,
): Promise<ReadonlyMap<string, LinkedForm>> {
  if (formIds.length === 0) return new Map();
  return readLinkedSignupForms(serviceSchema(client), clubId, formIds);
}

// ---- Submit -----------------------------------------------------------------------------------

function normalizedEmail(value: string): string {
  return value.trim().toLowerCase();
}

function validateSubmission(form: PublicSignupFormView, request: SubmitSignupRequest) {
  if (!isParticipantTypeAllowed(form.participantMode, request.participantType)) {
    failSignup("INVALID_PARTICIPANT_TYPE");
  }

  const answers = validateAnswersOrFail(form, request);

  let price: PublicSignupFormView["prices"][number] | null = null;
  let method: PublicSignupPaymentMethod | null = null;
  if (form.collectPayment) {
    price = form.prices.find((option) => option.id === request.priceOptionId) ?? null;
    if (!price) failSignup("INVALID_PRICE_OPTION");
    if (form.paymentMethods.length === 0) failSignup("PAYMENT_METHODS_UNAVAILABLE");
    method = form.paymentMethods.find((option) => option.id === request.paymentMethodId) ?? null;
    if (!method) failSignup("INVALID_PAYMENT_METHOD");
  } else {
    if (request.priceOptionId !== null) failSignup("UNEXPECTED_PRICE_OPTION");
    if (request.paymentMethodId !== null) failSignup("UNEXPECTED_PAYMENT_METHOD");
  }

  const inlineWaivers = validateInlineWaiversOrFail(form, request, answers);
  return { answers, price, method, inlineWaivers };
}

function validateAnswersOrFail(form: PublicSignupFormView, request: SubmitSignupRequest) {
  const result = validateFormAnswersFor(form, request);
  if (!result.ok) failSignup("INVALID_SIGNUP_ANSWERS", { fieldErrors: result.fieldErrors });
  return result.answers;
}

function validateFormAnswersFor(form: PublicSignupFormView, request: SubmitSignupRequest) {
  const result = validateFormAnswers(form.fields, request.participantType, request.answers);
  if (!result.ok) return result;
  // The contact email is bound to the core email field when the form has one.
  const core = coreEmailField(form.fields, request.participantType);
  const coreValue = core ? result.answers[core.key] : undefined;
  if (core && typeof coreValue === "string" && normalizedEmail(coreValue) !== normalizedEmail(request.contactEmail)) {
    return { ok: false as const, fieldErrors: { [core.key]: "Must match the contact email." } };
  }
  return result;
}

function validateInlineWaiversOrFail(
  form: PublicSignupFormView,
  request: SubmitSignupRequest,
  answers: Readonly<Record<string, unknown>>,
) {
  // A minor's waiver covers the participant on this sign-up. The name comes from the answers, so it
  // can't differ from the sign-up; the typed name is used only when the form never asks for one.
  const nameField = request.participantType === "minor" ? coreNameField(form.fields, "minor") : null;
  const nameAnswer = nameField ? answers[nameField.key] : null;
  const participantName = typeof nameAnswer === "string" ? nameAnswer.trim() : "";
  const byWaiver = new Map<string, SubmitSignupRequest["inlineWaivers"][number]>();
  for (const signature of request.inlineWaivers) {
    if (byWaiver.has(signature.waiverId)) failSignup("INVALID_INLINE_WAIVER");
    byWaiver.set(signature.waiverId, signature);
  }
  for (const waiverId of byWaiver.keys()) {
    if (!form.waivers.some((waiver) => waiver.waiverId === waiverId)) failSignup("INLINE_WAIVER_NOT_ATTACHED");
  }

  return form.waivers.map((waiver) => {
    const signature = byWaiver.get(waiver.waiverId);
    if (!signature) failSignup("WAIVER_SIGNATURE_REQUIRED");
    // The participant must have signed the exact version that is published right now.
    if (signature.waiverVersionId !== waiver.versionId || signature.contentSha256 !== waiver.contentSha256) {
      failSignup("WAIVER_VERSION_CHANGED");
    }
    const signedForName = participantName || signature.signedForName?.trim() || null;
    if (request.participantType === "minor" && !signedForName) failSignup("INVALID_INLINE_WAIVER");
    return {
      waiver_id: waiver.waiverId,
      waiver_version_id: waiver.versionId,
      typed_name: signature.typedName.trim(),
      signed_for_name: signedForName,
    };
  });
}

function parseSubmitResult(data: unknown): SubmitSignupRpcResult {
  const result = data as Partial<SubmitSignupRpcResult> | null;
  if (!result || typeof result.signup_id !== "string") failSignup("SIGNUP_OPERATION_FAILED");
  return {
    signup_id: result.signup_id,
    payment_id: typeof result.payment_id === "string" ? result.payment_id : null,
    amount_cents: typeof result.amount_cents === "number" ? result.amount_cents : null,
    spot_confirmed_at: typeof result.spot_confirmed_at === "string" ? result.spot_confirmed_at : null,
    already_existed: result.already_existed === true,
  };
}

/** A capped form authorizes first, so the spot is held before money moves. */
function captureModeFor(capacity: number | null): PaymentCaptureMode {
  return capacity !== null ? "manual" : "automatic";
}

function checkoutReturnUrls(publicBaseUrl: string, rawToken: string) {
  const statusUrl = `${publicBaseUrl.replace(/\/+$/, "")}/signup/status/${rawToken}`;
  return { successUrl: `${statusUrl}?checkout=success`, cancelUrl: `${statusUrl}?checkout=cancelled`, statusUrl };
}

type EmailPaymentMethod = { label: string; instructions: string | null; linkUrl: string | null };

export type SubmitPublicSignupResult ={ httpStatus: 200 | 201; body: SubmitSignupResponse };

/**
 * The answer to a submission that is already saved, or null when it is new. Nothing about the form is checked
 * first: it may have closed, or changed its questions, price or waiver, since the family signed up.
 */
async function findSavedSubmission(
  onzio: Onzio,
  clubId: string,
  request: SubmitSignupRequest,
): Promise<SubmitPublicSignupResult | null> {
  const saved = readOne<{ id: string; form_id: string; spot_confirmed_at: string | null }>(
    await onzio
      .from("signups")
      .select("id,form_id,spot_confirmed_at")
      .eq("club_id", clubId)
      .eq("submission_id", request.submissionId)
      .maybeSingle(),
  );
  if (!saved) return null;
  // onzio.submit_signup refuses a submission id used on another form. A link that changed since is fine.
  const form = await loadFormBySlug(onzio, clubId, request.formSlug);
  if (form && form.id !== saved.form_id) failSignup("SUBMISSION_CONFLICT");
  return alreadySignedUp(saved.id, saved.spot_confirmed_at);
}

function alreadySignedUp(signupId: string, spotConfirmedAt: string | null): SubmitPublicSignupResult {
  const spotStatus = spotConfirmedAt !== null ? "confirmed" : "pending_payment";
  // Only the hash of the first token is stored, so no status link can be shown again.
  return {
    httpStatus: 200,
    body: { signupId, alreadyExisted: true, spotStatus, statusUrl: null, paymentAction: { kind: "none" } },
  };
}

/**
 * Validates a public submission against the open form and records it through onzio.submit_signup.
 * A replayed submissionId returns the stored signup (200) without a status link or a second email,
 * even after the form has closed.
 */
export async function submitPublicSignup(input: {
  clubId: string;
  clubName: string;
  /** Verified public origin of the club site, for absolute links in email and checkout. */
  publicBaseUrl: string;
  request: SubmitSignupRequest;
  client?: SignupPublicServiceClient;
  paymentProviders?: PaymentProviderRegistry;
  sendConfirmationEmail?: typeof sendSignupConfirmationEmail;
}): Promise<SubmitPublicSignupResult> {
  const { clubId, request } = input;
  const onzio = serviceSchema(input.client);
  const providers = input.paymentProviders ?? signupPaymentProviders;
  const sendEmail = input.sendConfirmationEmail ?? sendSignupConfirmationEmail;

  const saved = await findSavedSubmission(onzio, clubId, request);
  if (saved) return saved;

  const state = await loadFormState(onzio, clubId, request.formSlug);
  if (state.status === "not_found") failSignup("FORM_NOT_FOUND");
  if (state.status !== "open") failSignup("FORM_NOT_OPEN");
  const form = state.form;
  const { answers, price, method, inlineWaivers } = validateSubmission(form, request);

  const rawStatusToken = generateSignupStatusToken();
  const contactEmail = request.contactEmail.trim();
  const rpc = await onzio.rpc("submit_signup", {
    p_club_id: clubId,
    p_form_id: form.id,
    p_submission_id: request.submissionId,
    p_participant_type: request.participantType,
    p_answers: answers,
    p_contact_email: contactEmail,
    // NULL for a free form; the database rejects a price option there.
    p_price_option_id: price?.id ?? null,
    p_status_token_hash: hashSignupStatusToken(rawStatusToken),
    p_inline_waivers: inlineWaivers,
  });
  if (rpc.error) throw signupPublicErrorFromDatabase(rpc.error);
  const result = parseSubmitResult(rpc.data);
  // Two copies of the same request at once: the database found the first one.
  if (result.already_existed) return alreadySignedUp(result.signup_id, result.spot_confirmed_at);
  const spotStatus = result.spot_confirmed_at !== null ? "confirmed" : "pending_payment";

  if (spotStatus === "confirmed" && form.capacity !== null) spotsChanged(clubId);

  const baseUrl = input.publicBaseUrl.replace(/\/+$/, "");
  const baseStatusPath = `/signup/status/${rawStatusToken}`;
  const emailBase = {
    signupId: result.signup_id,
    recipientEmail: contactEmail,
    clubName: input.clubName,
    formTitle: form.title,
  };

  // Best-effort: an email outage never fails a committed signup.
  async function confirm(statusPath: string, statusLabel: string, paymentMethod: EmailPaymentMethod | null) {
    try {
      const status = await sendEmail({ ...emailBase, statusLabel, statusUrl: `${baseUrl}${statusPath}`, paymentMethod });
      if (status.status === "failed") console.warn("signup confirmation email failed", { signupId: result.signup_id });
    } catch {
      console.warn("signup confirmation email failed", { signupId: result.signup_id });
    }
  }

  const created = (statusUrl: string, paymentAction: SignupPaymentAction): SubmitPublicSignupResult => ({
    httpStatus: 201,
    body: { signupId: result.signup_id, alreadyExisted: false, spotStatus, statusUrl, paymentAction },
  });

  if (!form.collectPayment || !method) {
    await confirm(baseStatusPath, "Confirmed", null);
    return created(baseStatusPath, { kind: "none" });
  }

  if (method.kind === "manual") {
    const statusPath = `${baseStatusPath}?method=${encodeURIComponent(method.id)}`;
    const { label, instructions, linkUrl } = method;
    await confirm(statusPath, SIGNUP_PENDING_PAYMENT_NOTICE, { label, instructions, linkUrl });
    return created(statusPath, { kind: "manual", methodId: method.id, label, instructions, linkUrl });
  }

  const pending: SignupPaymentAction = { kind: "provider_pending", provider: method.provider, statusUrl: baseStatusPath };
  let action: SignupPaymentAction = pending;
  const amountCents = result.amount_cents ?? price?.amountCents ?? null;
  if (result.payment_id && amountCents !== null) {
    try {
      const checkout = await providers.get(method.provider).createCheckout({
        clubId,
        signupId: result.signup_id,
        paymentId: result.payment_id,
        formId: form.id,
        formTitle: form.title,
        methodId: method.id,
        amountCents,
        currency: "usd",
        captureMode: captureModeFor(form.capacity),
        contactEmail,
        ...checkoutReturnUrls(input.publicBaseUrl, rawStatusToken),
      });
      if (checkout.kind === "redirect" && checkout.checkoutUrl.startsWith("https://")) {
        action = { kind: "redirect", provider: method.provider, checkoutUrl: checkout.checkoutUrl };
      }
    } catch {
      // The signup is already recorded; the participant can pay from the status page.
      console.error("signup provider checkout failed", { provider: method.provider, signupId: result.signup_id });
    }
  }
  await confirm(baseStatusPath, SIGNUP_PENDING_PAYMENT_NOTICE, { label: method.label, instructions: null, linkUrl: null });
  return created(baseStatusPath, action);
}

// ---- Status -----------------------------------------------------------------------------------

function formatAnswer(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "number") return String(value);
  if (typeof value === "string") return value;
  return null;
}

type WaiverStatusJson = {
  waiver_id?: unknown;
  waiver_title?: unknown;
  signed?: unknown;
  match_kind?: unknown;
  waiver_version_id?: unknown;
  signed_at?: unknown;
  typed_name?: unknown;
  signed_for_name?: unknown;
};

const stringOrNull = (value: unknown) => (typeof value === "string" ? value : null);

const STATUS_ROW_COLUMNS =
  "signup_id,form_id,form_title,form_capacity,form_collect_payment,participant_type,answers,contact_email,price_label," +
  "amount_cents,spot_confirmed_at,cancelled_at,submitted_at,payment_id,payment_status,payment_method_label," +
  "amount_refunded_cents,payment_confirmed_at,has_active_hold,waiver_statuses";

/** The sign-up a raw status token opens within the verified club, or null. */
async function loadSignupByToken(onzio: Onzio, clubId: string, rawToken: string): Promise<SignupListRow | null> {
  const signup = readOne<{ id: string }>(
    await onzio
      .from("signups")
      .select("id")
      .eq("club_id", clubId)
      .eq("status_token_hash", hashSignupStatusToken(rawToken))
      .maybeSingle(),
  );
  if (!signup) return null;
  return readOne<SignupListRow>(
    await onzio
      .from("signup_list")
      .select(STATUS_ROW_COLUMNS)
      .eq("club_id", clubId)
      .eq("signup_id", signup.id)
      .maybeSingle(),
  );
}

type PaymentDueRow = SignupListRow & { payment_id: string; amount_cents: number };

/** Whether the sign-up still owes a payment that has not started: the one rule for showing and taking it. */
function isPaymentDue(row: SignupListRow): row is PaymentDueRow {
  return row.form_collect_payment
    && row.cancelled_at === null
    && row.spot_confirmed_at === null
    && row.payment_id !== null
    && row.payment_status === "unpaid"
    && row.amount_cents !== null;
}

async function isFormFull(onzio: Onzio, clubId: string, row: Pick<SignupListRow, "form_id" | "form_capacity">) {
  return row.form_capacity !== null && (await countSpotsTaken(onzio, clubId, row.form_id)) >= row.form_capacity;
}

/** Whether the newest checkout is unsettled and still within its lifetime. */
async function isCheckoutConfirming(onzio: Onzio, clubId: string, paymentId: string): Promise<boolean> {
  const latest = readOne<{ outcome: string; expires_at: string }>(
    await onzio
      .from("signup_payment_attempts")
      .select("outcome,expires_at")
      .eq("club_id", clubId)
      .eq("payment_id", paymentId)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle(),
  );
  return latest?.outcome === "open" && Date.parse(latest.expires_at) > Date.now();
}

/** The status page for a raw token within the verified club. Never throws for a bad token. */
export async function loadPublicSignupStatus(input: {
  clubId: string;
  rawToken: string;
  preferredMethodId?: string | null;
  /** The family just came back from a completed provider checkout. */
  checkoutReturned?: boolean;
  client?: SignupPublicServiceClient;
}): Promise<PublicSignupStatusState> {
  if (!isValidSignupStatusTokenFormat(input.rawToken)) return { status: "not_found" };
  const { clubId } = input;
  const onzio = serviceSchema(input.client);

  const row = await loadSignupByToken(onzio, clubId, input.rawToken);
  if (!row) return { status: "not_found" };

  const waiverStatuses = (Array.isArray(row.waiver_statuses) ? row.waiver_statuses : []) as WaiverStatusJson[];
  const signedVersionIds = waiverStatuses
    .map((status) => stringOrNull(status.waiver_version_id))
    .filter((id): id is string => id !== null);

  const [fields, methods, versions] = await Promise.all([
    loadFields(onzio, clubId, row.form_id),
    row.form_collect_payment ? loadEnabledPaymentMethods(onzio, clubId, row.form_id) : Promise.resolve([]),
    signedVersionIds.length === 0
      ? Promise.resolve([] as Array<{ id: string; version_number: number }>)
      : onzio
          .from("waiver_versions")
          .select("id,version_number")
          .eq("club_id", clubId)
          .in("id", signedVersionIds)
          .then((result) => readList<{ id: string; version_number: number }>(result as QueryResult)),
  ]);

  const answers = row.answers && typeof row.answers === "object" ? row.answers : {};
  const labelled: PublicSignupStatusView["answers"] = [];
  const seen = new Set<string>();
  for (const field of fields) {
    if (!Object.hasOwn(answers, field.key)) continue;
    seen.add(field.key);
    const value = formatAnswer(answers[field.key]);
    if (value !== null) labelled.push({ key: field.key, label: field.label, value });
  }
  for (const [key, raw] of Object.entries(answers)) {
    if (seen.has(key)) continue;
    const value = formatAnswer(raw);
    if (value !== null) labelled.push({ key, label: key, value });
  }

  const hasActiveHold = row.has_active_hold === true;
  const spotStatus = deriveSignupSpotStatus({
    cancelledAt: row.cancelled_at,
    spotConfirmedAt: row.spot_confirmed_at,
    hasActiveHold,
  });
  const awaitingPayment = isPaymentDue(row) && !hasActiveHold;
  // Just back from checkout: until the provider confirms, neither "Pay now" nor "Full" is known to be true.
  const confirming = awaitingPayment
    && input.checkoutReturned === true
    && (await isCheckoutConfirming(onzio, clubId, row.payment_id));
  const isFull = awaitingPayment && !confirming && (await isFormFull(onzio, clubId, row));
  const paysOnline = awaitingPayment && !isFull && methods.some((method) => method.kind === "provider");
  const onlinePayment = confirming ? "confirming" : paysOnline ? "available" : null;
  const manualMethods = methods
    .filter((method) => method.kind === "manual")
    .map((method) => ({ id: method.id, label: method.label, instructions: method.instructions, linkUrl: method.linkUrl }));
  const preferred = input.preferredMethodId && UUID_PATTERN.test(input.preferredMethodId)
    ? input.preferredMethodId.toLowerCase()
    : null;
  const highlightedMethodId = manualMethods.find((method) => method.id.toLowerCase() === preferred)?.id ?? null;

  const versionNumbers = new Map(versions.map((version) => [version.id, version.version_number]));
  const waivers: PublicSignupStatusWaiver[] = waiverStatuses.map((status) => {
    const versionId = stringOrNull(status.waiver_version_id);
    const matchKind = status.match_kind === "direct" || status.match_kind === "email" ? status.match_kind : null;
    return {
      waiverId: stringOrNull(status.waiver_id) ?? "",
      title: stringOrNull(status.waiver_title) ?? "Waiver",
      signed: status.signed === true,
      matchKind,
      versionNumber: versionId ? versionNumbers.get(versionId) ?? null : null,
      typedName: stringOrNull(status.typed_name),
      signedForName: stringOrNull(status.signed_for_name),
      signedAt: stringOrNull(status.signed_at),
    };
  });

  const view: PublicSignupStatusView = {
    signupId: row.signup_id,
    formTitle: row.form_title,
    collectPayment: row.form_collect_payment,
    participantType: row.participant_type,
    submittedAt: row.submitted_at,
    contactEmail: row.contact_email,
    priceLabel: row.price_label,
    amountCents: row.amount_cents,
    answers: labelled,
    spotStatus,
    payment: row.payment_id && row.payment_status
      ? {
          status: row.payment_status,
          amountCents: row.amount_cents,
          amountRefundedCents: row.amount_refunded_cents ?? 0,
          confirmedAt: row.payment_confirmed_at,
          methodLabel: row.payment_method_label,
        }
      : null,
    manualMethods,
    highlightedMethodId,
    isFull,
    onlinePayment,
    waivers,
  };
  return { status: "found", view };
}

// ---- Pay now ----------------------------------------------------------------------------------

/**
 * Opens checkout again for an unpaid sign-up, from its status page. The token is the credential; the
 * amount is the one recorded at sign-up. Nothing is written here: the provider adapter records the
 * attempt, and create_payment_attempt re-checks the payment and the spots under the form lock.
 */
export async function startPublicSignupCheckout(input: {
  clubId: string;
  publicBaseUrl: string;
  rawToken: string;
  client?: SignupPublicServiceClient;
  paymentProviders?: PaymentProviderRegistry;
}): Promise<StartSignupCheckoutResponse> {
  const { clubId, rawToken } = input;
  if (!isValidSignupStatusTokenFormat(rawToken)) failSignup("SIGNUP_NOT_FOUND");
  const onzio = serviceSchema(input.client);
  const row = await loadSignupByToken(onzio, clubId, rawToken);
  if (!row) failSignup("SIGNUP_NOT_FOUND");
  if (!isPaymentDue(row)) failSignup("PAYMENT_NOT_DUE");
  if (row.has_active_hold === true) return { kind: "processing" };

  const [methods, isFull] = await Promise.all([
    loadEnabledPaymentMethods(onzio, clubId, row.form_id),
    isFormFull(onzio, clubId, row),
  ]);
  if (isFull) failSignup("FORM_FULL");
  const method = methods.find((candidate) => candidate.kind === "provider");
  if (!method || method.kind !== "provider") failSignup("PAYMENT_METHODS_UNAVAILABLE");

  const checkout = await (input.paymentProviders ?? signupPaymentProviders)
    .get(method.provider)
    .resumeCheckout({
      clubId,
      signupId: row.signup_id,
      paymentId: row.payment_id,
      formId: row.form_id,
      formTitle: row.form_title,
      methodId: method.id,
      amountCents: row.amount_cents,
      currency: "usd",
      captureMode: captureModeFor(row.form_capacity),
      contactEmail: row.contact_email,
      ...checkoutReturnUrls(input.publicBaseUrl, rawToken),
    })
    .catch(() => {
      console.error("signup pay now failed", { provider: method.provider, signupId: row.signup_id });
      return failSignup("CHECKOUT_UNAVAILABLE");
    });
  if (checkout.kind === "processing") return { kind: "processing" };
  if (checkout.kind === "full") failSignup("FORM_FULL");
  if (checkout.kind === "not_due") failSignup("PAYMENT_NOT_DUE");
  if (checkout.kind !== "redirect" || !checkout.checkoutUrl.startsWith("https://")) failSignup("CHECKOUT_UNAVAILABLE");
  return { kind: "redirect", checkoutUrl: checkout.checkoutUrl };
}
