import { z } from "zod";
import type { PaymentProviderId } from "@/lib/signups/payment-provider";

// Public sign-up contracts: the submit request, the views the public pages render, the per-field
// answer validator, the error taxonomy and the canonical spot status. Shared by the service, the
// submit route and the public form, so the browser and the server validate the same way.

export const SIGNUP_FIELD_TYPES = [
  "name",
  "email",
  "phone",
  "date",
  "number",
  "short_text",
  "dropdown",
  "checkbox",
] as const;

export type SignupFieldType = (typeof SIGNUP_FIELD_TYPES)[number];
export type SignupParticipantType = "minor" | "adult";
export type SignupParticipantMode = "minor_only" | "adult_only" | "both";
export type SignupParticipantScope = "all" | SignupParticipantType;
export type SignupSpotStatus = "confirmed" | "pending_payment" | "hold_in_progress" | "cancelled";
export type SignupPaymentStatus = "unpaid" | "paid" | "refunded" | "waived";

export const SIGNUP_TYPED_NAME_MIN = 2;
export const SIGNUP_TYPED_NAME_MAX = 160;
export const SIGNUP_ANSWER_KEYS_MAX = 100;

export const SIGNUP_PENDING_PAYMENT_NOTICE =
  "Pending payment — your spot is not held until payment is confirmed";

const FIELD_TEXT_MAX: Record<"name" | "short_text", number> = { name: 160, short_text: 500 };
const EMAIL_MAX = 320;
const NUMBER_ABS_MAX = 1_000_000_000_000;

const uuid = z.uuid();
const email = z.string().trim().min(3).max(EMAIL_MAX).email();
const sha256Hex = z.string().regex(/^[0-9a-f]{64}$/);
export const signupFormSlugSchema = z.string().min(1).max(80).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);

const answerValue = z.union([z.string().max(5000), z.number(), z.boolean(), z.null()]);

export const inlineWaiverSignatureSchema = z
  .object({
    waiverId: uuid,
    waiverVersionId: uuid,
    contentSha256: sha256Hex,
    typedName: z.string().trim().min(SIGNUP_TYPED_NAME_MIN).max(SIGNUP_TYPED_NAME_MAX),
    signedForName: z.string().trim().max(SIGNUP_TYPED_NAME_MAX).nullable().optional(),
    consentAccepted: z.literal(true),
  })
  .strict();

/** POST /api/signups/submit. The club comes from the trusted host only, never from the body. */
export const submitSignupRequestSchema = z
  .object({
    formSlug: signupFormSlugSchema,
    submissionId: uuid,
    participantType: z.enum(["minor", "adult"]),
    contactEmail: email,
    answers: z
      .record(z.string().min(1).max(80), answerValue)
      .refine((value) => Object.keys(value).length <= SIGNUP_ANSWER_KEYS_MAX),
    priceOptionId: uuid.nullable(),
    paymentMethodId: uuid.nullable(),
    inlineWaivers: z.array(inlineWaiverSignatureSchema).max(50),
  })
  .strict();

/** POST /api/signups/checkout: "Pay now". The status token is the only credential. */
export const startSignupCheckoutRequestSchema = z.object({ statusToken: z.string().min(1).max(128) }).strict();

export type InlineWaiverSignatureInput = z.infer<typeof inlineWaiverSignatureSchema>;
export type SubmitSignupRequest = z.infer<typeof submitSignupRequestSchema>;
export type SignupAnswerValue = string | number | boolean;

// ---- Public form view -------------------------------------------------------------------------

export type SignupFieldOption = { value: string; label: string };

export type PublicSignupField = {
  id: string;
  key: string;
  label: string;
  type: SignupFieldType;
  options: SignupFieldOption[];
  required: boolean;
  isCore: boolean;
  participantScope: SignupParticipantScope;
  position: number;
};

export type PublicSignupPrice = { id: string; label: string; amountCents: number };

export type PublicSignupPaymentMethod =
  | { id: string; kind: "manual"; provider: null; label: string; instructions: string | null; linkUrl: string | null }
  | { id: string; kind: "provider"; provider: PaymentProviderId; label: string; instructions: string | null; linkUrl: null };

export type PublicSignupWaiver = {
  waiverId: string;
  title: string;
  versionId: string;
  versionNumber: number;
  body: string;
  contentSha256: string;
};

export type PublicSignupFormView = {
  id: string;
  slug: string;
  title: string;
  description: string;
  participantMode: SignupParticipantMode;
  capacity: number | null;
  spotsLeft: number | null;
  isFull: boolean;
  collectPayment: boolean;
  fields: PublicSignupField[];
  prices: PublicSignupPrice[];
  paymentMethods: PublicSignupPaymentMethod[];
  waivers: PublicSignupWaiver[];
};

export type PublicSignupFormState =
  | { status: "not_found" }
  | { status: "unavailable"; form: { title: string } }
  | { status: "closed"; form: { title: string } }
  | { status: "open"; form: PublicSignupFormView };

// ---- Submit result ----------------------------------------------------------------------------

export type SignupPaymentAction =
  | { kind: "none" }
  | { kind: "manual"; methodId: string; label: string; instructions: string | null; linkUrl: string | null }
  | { kind: "redirect"; provider: PaymentProviderId; checkoutUrl: string }
  | { kind: "provider_pending"; provider: PaymentProviderId; statusUrl: string };

export type SubmitSignupResponse = {
  signupId: string;
  alreadyExisted: boolean;
  spotStatus: Extract<SignupSpotStatus, "confirmed" | "pending_payment">;
  /** Relative path carrying the raw status token. Null on a replay: only the hash is stored. */
  statusUrl: string | null;
  paymentAction: SignupPaymentAction;
};

/** What the browser does after "Pay now". */
export type StartSignupCheckoutResponse = { kind: "redirect"; checkoutUrl: string } | { kind: "processing" };

// ---- Status view ------------------------------------------------------------------------------

export type PublicSignupStatusWaiver = {
  waiverId: string;
  title: string;
  signed: boolean;
  matchKind: "direct" | "email" | null;
  versionNumber: number | null;
  typedName: string | null;
  signedForName: string | null;
  signedAt: string | null;
};

export type PublicSignupStatusView = {
  signupId: string;
  formTitle: string;
  collectPayment: boolean;
  participantType: SignupParticipantType;
  submittedAt: string;
  contactEmail: string;
  priceLabel: string | null;
  amountCents: number | null;
  answers: Array<{ key: string; label: string; value: string }>;
  spotStatus: SignupSpotStatus;
  payment: {
    status: SignupPaymentStatus;
    amountCents: number | null;
    amountRefundedCents: number;
    confirmedAt: string | null;
    methodLabel: string | null;
  } | null;
  manualMethods: Array<{ id: string; label: string; instructions: string | null; linkUrl: string | null }>;
  highlightedMethodId: string | null;
  /** The spots ran out before this sign-up was paid. */
  isFull: boolean;
  /**
   * Paying online for an unpaid sign-up: "available" offers Pay now, "confirming" means the family
   * just came back from checkout and the provider has not confirmed yet, null means not offered.
   */
  onlinePayment: "available" | "confirming" | null;
  waivers: PublicSignupStatusWaiver[];
};

export type PublicSignupStatusState = { status: "not_found" } | { status: "found"; view: PublicSignupStatusView };

// ---- Pure helpers -----------------------------------------------------------------------------

export function formatUsdCents(amountCents: number): string {
  return `$${(amountCents / 100).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ",")}`;
}

export function isParticipantTypeAllowed(mode: SignupParticipantMode, type: SignupParticipantType): boolean {
  if (mode === "minor_only") return type === "minor";
  if (mode === "adult_only") return type === "adult";
  return true;
}

/** The participant type a single-mode form fixes, or null when the participant chooses. */
export function fixedParticipantType(mode: SignupParticipantMode): SignupParticipantType | null {
  if (mode === "minor_only") return "minor";
  if (mode === "adult_only") return "adult";
  return null;
}

export function applicableFields<T extends Pick<PublicSignupField, "participantScope" | "position">>(
  fields: readonly T[],
  participantType: SignupParticipantType,
): T[] {
  return fields
    .filter((field) => field.participantScope === "all" || field.participantScope === participantType)
    .sort((a, b) => a.position - b.position);
}

/** The applicable core email field the contact email is bound to, if the form has one. */
export function coreEmailField<T extends Pick<PublicSignupField, "type" | "isCore" | "participantScope" | "position">>(
  fields: readonly T[],
  participantType: SignupParticipantType,
): T | null {
  return applicableFields(fields, participantType).find((field) => field.type === "email" && field.isCore) ?? null;
}

/** Normalizes form_fields.options (strings, or { value, label } objects) for a dropdown. */
export function normalizeFieldOptions(raw: unknown): SignupFieldOption[] {
  if (!Array.isArray(raw)) return [];
  const options: SignupFieldOption[] = [];
  for (const item of raw) {
    if (typeof item === "string" && item.trim()) {
      options.push({ value: item, label: item });
    } else if (item && typeof item === "object") {
      const { value, label } = item as { value?: unknown; label?: unknown };
      const resolvedValue = typeof value === "string" ? value : typeof label === "string" ? label : null;
      if (resolvedValue && resolvedValue.trim()) {
        options.push({ value: resolvedValue, label: typeof label === "string" && label.trim() ? label : resolvedValue });
      }
    }
  }
  return options;
}

export function deriveSignupSpotStatus(input: {
  cancelledAt: string | null;
  spotConfirmedAt: string | null;
  hasActiveHold: boolean;
}): SignupSpotStatus {
  if (input.cancelledAt !== null) return "cancelled";
  if (input.spotConfirmedAt !== null) return "confirmed";
  if (input.hasActiveHold) return "hold_in_progress";
  return "pending_payment";
}

// ---- Participant name -------------------------------------------------------------------------

const NAME_ANSWER_KEYS = ["participant_name", "name", "full_name", "player_name", "child_name"] as const;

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

// ---- Answer validation ------------------------------------------------------------------------

export type SignupFieldErrors = Record<string, string>;

export type ValidateFormAnswersResult =
  | { ok: true; answers: Record<string, SignupAnswerValue> }
  | { ok: false; fieldErrors: SignupFieldErrors };

const PHONE_PATTERN = /^[0-9+().\s-]{7,32}$/;
const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

function isBlank(value: unknown): boolean {
  return value === undefined || value === null || (typeof value === "string" && value.trim() === "");
}

function isCalendarDate(value: string): boolean {
  const match = DATE_PATTERN.exec(value);
  if (!match) return false;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

type FieldCheck = { ok: true; value: SignupAnswerValue } | { ok: false; message: string };

function checkFieldValue(field: Pick<PublicSignupField, "type" | "options" | "label">, value: unknown): FieldCheck {
  switch (field.type) {
    case "name":
    case "short_text": {
      if (typeof value !== "string") return { ok: false, message: `${field.label} must be text.` };
      const text = value.trim();
      const max = FIELD_TEXT_MAX[field.type];
      if (text.length > max) return { ok: false, message: `${field.label} must be ${max} characters or fewer.` };
      return { ok: true, value: text };
    }
    case "email": {
      const parsed = email.safeParse(value);
      return parsed.success ? { ok: true, value: parsed.data } : { ok: false, message: "Enter a valid email address." };
    }
    case "phone": {
      if (typeof value !== "string") return { ok: false, message: "Enter a valid phone number." };
      const phone = value.trim();
      const digits = phone.replace(/\D/g, "").length;
      if (!PHONE_PATTERN.test(phone) || digits < 7 || digits > 20) {
        return { ok: false, message: "Enter a valid phone number." };
      }
      return { ok: true, value: phone };
    }
    case "date": {
      if (typeof value !== "string" || !isCalendarDate(value.trim())) {
        return { ok: false, message: "Enter a valid date." };
      }
      return { ok: true, value: value.trim() };
    }
    case "number": {
      const number = typeof value === "number" ? value : typeof value === "string" ? Number(value.trim()) : Number.NaN;
      if (!Number.isFinite(number) || Math.abs(number) > NUMBER_ABS_MAX) {
        return { ok: false, message: `${field.label} must be a number.` };
      }
      return { ok: true, value: number };
    }
    case "dropdown": {
      if (typeof value !== "string" || !field.options.some((option) => option.value === value)) {
        return { ok: false, message: `Choose an option for ${field.label}.` };
      }
      return { ok: true, value };
    }
  }
  // checkbox
  if (typeof value !== "boolean") return { ok: false, message: `${field.label} must be checked or unchecked.` };
  return { ok: true, value };
}

/**
 * Validates answers against the fields that apply to the participant type and returns a clean
 * object holding only those declared keys (unknown and out-of-scope keys are dropped).
 */
export function validateFormAnswers(
  fields: readonly PublicSignupField[],
  participantType: SignupParticipantType,
  answers: Readonly<Record<string, unknown>>,
): ValidateFormAnswersResult {
  const sanitized: Record<string, SignupAnswerValue> = {};
  const fieldErrors: SignupFieldErrors = {};

  for (const field of applicableFields(fields, participantType)) {
    const raw = Object.hasOwn(answers, field.key) ? answers[field.key] : undefined;
    if (field.type === "checkbox") {
      const checked = raw === undefined || raw === null ? false : raw;
      const result = checkFieldValue(field, checked);
      if (!result.ok) fieldErrors[field.key] = result.message;
      else if (field.required && result.value !== true) fieldErrors[field.key] = `${field.label} is required.`;
      else sanitized[field.key] = result.value;
      continue;
    }
    if (isBlank(raw)) {
      if (field.required) fieldErrors[field.key] = `${field.label} is required.`;
      continue;
    }
    const result = checkFieldValue(field, raw);
    if (result.ok) sanitized[field.key] = result.value;
    else fieldErrors[field.key] = result.message;
  }

  return Object.keys(fieldErrors).length > 0 ? { ok: false, fieldErrors } : { ok: true, answers: sanitized };
}

// ---- Errors -----------------------------------------------------------------------------------

export const SIGNUP_PUBLIC_ERROR_STATUS = {
  INVALID_SIGNUP_REQUEST: 400,
  INVALID_SIGNUP_ANSWERS: 400,
  INVALID_PARTICIPANT_TYPE: 400,
  INVALID_PRICE_OPTION: 400,
  UNEXPECTED_PRICE_OPTION: 400,
  INVALID_PAYMENT_METHOD: 400,
  UNEXPECTED_PAYMENT_METHOD: 400,
  INVALID_INLINE_WAIVER: 400,
  INLINE_WAIVER_NOT_ATTACHED: 400,
  WAIVER_SIGNATURE_REQUIRED: 400,
  SIGNUP_SITE_NOT_FOUND: 404,
  FORM_NOT_FOUND: 404,
  SIGNUP_NOT_FOUND: 404,
  FORM_NOT_OPEN: 409,
  FORM_FULL: 409,
  SUBMISSION_CONFLICT: 409,
  WAIVER_VERSION_CHANGED: 409,
  WAIVER_VERSION_NOT_FOUND: 409,
  PAYMENT_METHODS_UNAVAILABLE: 409,
  PAYMENT_NOT_DUE: 409,
  SIGNUP_OPERATION_FAILED: 500,
  CHECKOUT_UNAVAILABLE: 503,
} as const;

export type SignupPublicErrorCode = keyof typeof SIGNUP_PUBLIC_ERROR_STATUS;

const ERROR_MESSAGES: Record<SignupPublicErrorCode, string> = {
  INVALID_SIGNUP_REQUEST: "The sign-up request is not valid.",
  INVALID_SIGNUP_ANSWERS: "Some answers need attention.",
  INVALID_PARTICIPANT_TYPE: "This form does not accept that participant type.",
  INVALID_PRICE_OPTION: "Choose a valid price option.",
  UNEXPECTED_PRICE_OPTION: "This form does not take a price option.",
  INVALID_PAYMENT_METHOD: "Choose a valid payment method.",
  UNEXPECTED_PAYMENT_METHOD: "This form does not take a payment method.",
  INVALID_INLINE_WAIVER: "A waiver signature is not valid.",
  INLINE_WAIVER_NOT_ATTACHED: "A signed waiver does not belong to this form.",
  WAIVER_SIGNATURE_REQUIRED: "Sign every required waiver to continue.",
  SIGNUP_SITE_NOT_FOUND: "This club site was not found.",
  FORM_NOT_FOUND: "This sign-up form was not found.",
  SIGNUP_NOT_FOUND: "This sign-up was not found.",
  FORM_NOT_OPEN: "This form is not accepting sign-ups.",
  FORM_FULL: "This form is full.",
  SUBMISSION_CONFLICT: "This submission was already used for a different form. Reload the page and try again.",
  WAIVER_VERSION_CHANGED: "A waiver was updated after this page loaded. Reload the page and review it again.",
  WAIVER_VERSION_NOT_FOUND: "A waiver was updated after this page loaded. Reload the page and review it again.",
  PAYMENT_METHODS_UNAVAILABLE: "Payment is not available for this form right now. Contact the club for help.",
  PAYMENT_NOT_DUE: "No payment is due for this sign-up. Reload the page to see its status.",
  CHECKOUT_UNAVAILABLE: "Online payment could not open. You have not been charged. Try again in a minute, or contact the club.",
  SIGNUP_OPERATION_FAILED: "The sign-up could not be completed. Please try again.",
};

export class SignupPublicError extends Error {
  readonly code: SignupPublicErrorCode;
  readonly status: number;
  readonly fieldErrors: SignupFieldErrors | undefined;

  constructor(code: SignupPublicErrorCode, options: { fieldErrors?: SignupFieldErrors } = {}) {
    super(ERROR_MESSAGES[code]);
    this.name = "SignupPublicError";
    this.code = code;
    this.status = SIGNUP_PUBLIC_ERROR_STATUS[code];
    this.fieldErrors = options.fieldErrors;
  }
}

export function failSignup(code: SignupPublicErrorCode, options?: { fieldErrors?: SignupFieldErrors }): never {
  throw new SignupPublicError(code, options);
}

// Codes onzio.submit_signup raises, checked as whole words so one code never matches another.
const RPC_CODES: SignupPublicErrorCode[] = [
  "FORM_FULL",
  "FORM_NOT_OPEN",
  "SUBMISSION_CONFLICT",
  "INVALID_PARTICIPANT_TYPE",
  "INVALID_PRICE_OPTION",
  "UNEXPECTED_PRICE_OPTION",
  "INVALID_INLINE_WAIVER",
  "INLINE_WAIVER_NOT_ATTACHED",
  "WAIVER_VERSION_NOT_FOUND",
  "INVALID_SIGNUP_REQUEST",
];

type DatabaseErrorLike = { code?: unknown; message?: unknown } | null | undefined;

/** Maps a Postgres/PostgREST error from onzio.submit_signup or a read to a SignupPublicError. */
export function signupPublicErrorFromDatabase(error: DatabaseErrorLike): SignupPublicError {
  const message = typeof error?.message === "string" ? error.message : "";
  const known = RPC_CODES.find((code) => new RegExp(`(?:^|[^A-Z_])${code}(?:$|[^A-Z_])`).test(message));
  if (known) return new SignupPublicError(known);
  if (error?.code === "22023" || error?.code === "23514" || error?.code === "22P02") {
    return new SignupPublicError("INVALID_SIGNUP_REQUEST");
  }
  return new SignupPublicError("SIGNUP_OPERATION_FAILED");
}

export type SignupPublicErrorBody = {
  error: { code: string; message: string; fieldErrors?: SignupFieldErrors };
};

/** Any thrown value as an HTTP status + error body. Unknown failures are a generic 500. */
export function signupPublicErrorResponseBody(error: unknown): { status: number; body: SignupPublicErrorBody } {
  if (error instanceof SignupPublicError) {
    return {
      status: error.status,
      body: {
        error: {
          code: error.code,
          message: error.message,
          ...(error.fieldErrors ? { fieldErrors: error.fieldErrors } : {}),
        },
      },
    };
  }
  return {
    status: 500,
    body: { error: { code: "SIGNUP_OPERATION_FAILED", message: ERROR_MESSAGES.SIGNUP_OPERATION_FAILED } },
  };
}
