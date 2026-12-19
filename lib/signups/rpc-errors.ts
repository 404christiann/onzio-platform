// Maps errors from the sign-ups RPCs (supabase/migrations/20261219120000_signups_rpcs_and_views.sql)
// to an HTTP status and a stable contract code. The RPCs raise their contract code as the
// Postgres message, so the message is read first; the SQLSTATE is only the fallback (for example
// IDEMPOTENCY_CONFLICT is raised with 23505, the same SQLSTATE as a unique violation).
// Pure module: the browser imports SIGNUPS_ERROR_MESSAGES for the same copy the server sends.

export type SignupsDatabaseError = {
  code?: string | null;
  message?: string | null;
  details?: string | null;
  hint?: string | null;
};

export type SignupsMappedError = { status: number; code: string };

/** Every contract code the sign-ups RPCs raise for forms and ways to pay, with its HTTP status. */
export const SIGNUPS_RPC_ERROR_STATUS = {
  REVISION_CONFLICT: 409,
  IDEMPOTENCY_CONFLICT: 409,
  FORM_NOT_FOUND: 404,
  SNAPSHOT_NOT_FOUND: 404,
  PAYMENT_METHOD_NOT_FOUND: 404,
  FORM_ARCHIVED: 422,
  FORM_MISSING_FIELDS: 422,
  FORM_MISSING_ACTIVE_PRICE: 422,
  FORM_MISSING_PAYMENT_METHOD: 422,
  FORM_WAIVER_UNPUBLISHED: 422,
  CAPPED_FORM_REQUIRES_MANUAL_CAPTURE_METHOD: 400,
  INVALID_FORM_REQUEST: 400,
  INVALID_PAYMENT_METHOD_REQUEST: 400,
  INVALID_PRICE_OPTION: 400,
  INVALID_PAYMENT_METHOD: 400,
  INVALID_WAIVER: 400,
} as const satisfies Record<string, number>;

export type SignupsRpcErrorCode = keyof typeof SIGNUPS_RPC_ERROR_STATUS;

/** Plain-language copy for every code the sign-ups admin API can return. */
export const SIGNUPS_ERROR_MESSAGES: Readonly<Record<string, string>> = {
  AUTHENTICATION_REQUIRED: "Sign in again to keep working on sign-ups.",
  SESSION_EXPIRED: "Your session expired. Sign in again to keep working on sign-ups.",
  CLUB_UNAVAILABLE: "This club admin is not available.",
  FORBIDDEN: "Only club owners and admins can change sign-ups.",
  CONTENT_MUTATION_FORBIDDEN: "Editing is paused for this club right now.",
  SIGNUPS_V2_DISABLED: "Sign-ups are not turned on for this club.",
  INVALID_REQUEST: "Check the details and try again.",
  REVISION_CONFLICT: "Someone else changed this form. Reload the latest version before saving again.",
  IDEMPOTENCY_CONFLICT: "This action could not be confirmed. Reload the page and try again.",
  FORM_NOT_FOUND: "This form no longer exists.",
  SNAPSHOT_NOT_FOUND: "That version is no longer available.",
  PAYMENT_METHOD_NOT_FOUND: "This way to pay no longer exists.",
  FORM_ARCHIVED: "This form is archived and can no longer be changed.",
  FORM_MISSING_FIELDS: "Add at least one question before publishing.",
  FORM_MISSING_ACTIVE_PRICE: "Add an active price before publishing a paid form.",
  FORM_MISSING_PAYMENT_METHOD: "Choose at least one enabled way to pay before publishing a paid form.",
  FORM_WAIVER_UNPUBLISHED: "Publish every linked waiver before publishing this form.",
  CAPPED_FORM_REQUIRES_MANUAL_CAPTURE_METHOD:
    "A paid form with a spot cap can only take card payments through Stripe. Remove the other ways to pay or remove the spot cap.",
  INVALID_FORM_REQUEST: "Check the form details and try again.",
  INVALID_PAYMENT_METHOD_REQUEST: "Check the way to pay details and try again.",
  INVALID_PRICE_OPTION: "A price option is no longer available. Reload the form and try again.",
  INVALID_PAYMENT_METHOD: "A way to pay is no longer available. Reload the form and try again.",
  INVALID_WAIVER: "A waiver is no longer available. Reload the form and try again.",
  FORM_SLUG_TAKEN: "Another form already uses this web address. Choose a different one.",
  PROVIDER_METHOD_EXISTS: "This club already has that payment provider set up.",
  CONFLICT: "This change conflicts with existing data. Reload the page and try again.",
  DATABASE_OPERATION_FAILED: "We could not complete that. Your changes are still here; try again.",
};

export function signupsErrorMessage(code: string): string {
  return SIGNUPS_ERROR_MESSAGES[code] ?? SIGNUPS_ERROR_MESSAGES.DATABASE_OPERATION_FAILED;
}

function isRpcCode(value: string): value is SignupsRpcErrorCode {
  return Object.hasOwn(SIGNUPS_RPC_ERROR_STATUS, value);
}

const UNIQUE_CONSTRAINT_CODES: ReadonlyArray<readonly [constraint: string, code: string]> = [
  ["forms_club_id_slug_key", "FORM_SLUG_TAKEN"],
  ["club_payment_methods_provider_key", "PROVIDER_METHOD_EXISTS"],
];

// SQLSTATEs for a value the database refused: check, not-null, invalid text, invalid parameter.
const INVALID_VALUE_SQLSTATES = new Set(["23514", "23502", "22P02", "22023", "22001", "22003"]);

/**
 * Deterministic mapping for one RPC error. `invalidCode` is the contract code for a value the
 * database refused without its own code (a check constraint), per endpoint.
 */
export function mapSignupsRpcError(
  error: SignupsDatabaseError | null | undefined,
  options: { invalidCode?: "INVALID_FORM_REQUEST" | "INVALID_PAYMENT_METHOD_REQUEST" } = {},
): SignupsMappedError {
  const message = (error?.message ?? "").trim();
  const sqlstate = (error?.code ?? "").trim();

  if (isRpcCode(message)) return { status: SIGNUPS_RPC_ERROR_STATUS[message], code: message };
  if (message === "NOT_AUTHORIZED" || sqlstate === "42501") return { status: 403, code: "FORBIDDEN" };

  if (sqlstate === "23505") {
    const text = `${message} ${error?.details ?? ""}`;
    for (const [constraint, code] of UNIQUE_CONSTRAINT_CODES) {
      if (text.includes(constraint)) return { status: 409, code };
    }
    return { status: 409, code: "CONFLICT" };
  }
  if (sqlstate === "40001") return { status: 409, code: "REVISION_CONFLICT" };
  if (sqlstate === "P0002") return { status: 404, code: options.invalidCode === "INVALID_PAYMENT_METHOD_REQUEST" ? "PAYMENT_METHOD_NOT_FOUND" : "FORM_NOT_FOUND" };
  if (INVALID_VALUE_SQLSTATES.has(sqlstate)) {
    return { status: 400, code: options.invalidCode ?? "INVALID_REQUEST" };
  }
  return { status: 500, code: "DATABASE_OPERATION_FAILED" };
}
