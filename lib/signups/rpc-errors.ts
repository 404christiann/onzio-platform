// Maps errors from the sign-ups RPCs (supabase/migrations/20261219120000_signups_rpcs_and_views.sql on)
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

/**
 * Every contract code the sign-ups RPCs raise for forms, ways to pay, the money buttons and cancel,
 * plus the waiver-request and reminder codes the sign-ups API answers with, and its HTTP status.
 */
export const SIGNUPS_RPC_ERROR_STATUS = {
  EXPECTED_REVISION_REQUIRED: 400,
  REVISION_CONFLICT: 409,
  IDEMPOTENCY_CONFLICT: 409,
  FORM_NOT_FOUND: 404,
  SNAPSHOT_NOT_FOUND: 404,
  PAYMENT_METHOD_NOT_FOUND: 404,
  FORM_ARCHIVED: 422,
  FORM_CLOSE_DATE_PASSED: 422,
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
  SIGNUP_NOT_FOUND: 404,
  PAYMENT_NOT_FOUND: 404,
  SIGNUP_CANCELLED: 409,
  PAYMENT_NOT_UNPAID: 409,
  PAYMENT_NOT_PAID: 409,
  PAYMENT_HOLD_ACTIVE: 409,
  CANNOT_UNDO_PROVIDER_PAYMENT: 409,
  FORM_FULL: 409,
  INVALID_REFUND_AMOUNT: 400,
  WAIVER_NOT_PUBLISHED: 422,
  WAIVER_REQUEST_REPLAYED: 409,
  REMINDER_NOT_APPLICABLE: 422,
  REMINDER_COOLDOWN_ACTIVE: 429,
  INVALID_ASSISTANT_REQUEST: 400,
  ASSISTANT_ACTION_NOT_FOUND: 404,
  ASSISTANT_OUTCOME_UNPROVEN: 409,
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
  EXPECTED_REVISION_REQUIRED: "Reload the latest version before saving again.",
  REVISION_CONFLICT: "Someone else changed this form. Reload the latest version before saving again.",
  IDEMPOTENCY_CONFLICT: "This action could not be confirmed. Reload the page and try again.",
  FORM_NOT_FOUND: "This form no longer exists.",
  SNAPSHOT_NOT_FOUND: "That version is no longer available.",
  PAYMENT_METHOD_NOT_FOUND: "This way to pay no longer exists.",
  FORM_ARCHIVED: "This form is archived and can no longer be changed.",
  FORM_CLOSE_DATE_PASSED:
    "That close date has already passed. Pick a later day or clear it. To stop sign-ups now, close the form.",
  FORM_DATES_OUT_OF_ORDER: "The close date must be on or after the open date.",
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
  SIGNUP_NOT_FOUND: "This sign-up no longer exists.",
  PAYMENT_NOT_FOUND: "This sign-up has no payment to change.",
  SIGNUP_CANCELLED: "This sign-up is canceled, so its payment can no longer be marked paid or waived.",
  PAYMENT_NOT_UNPAID: "This payment is no longer unpaid. Reload the sign-up to see where it stands.",
  PAYMENT_NOT_PAID: "This payment is not marked paid. Reload the sign-up to see where it stands.",
  PAYMENT_HOLD_ACTIVE:
    "A card payment is already on hold for this sign-up. Wait for it to finish, then try again.",
  CANNOT_UNDO_PROVIDER_PAYMENT: "This payment came through a payment provider, so it can only be refunded, not undone.",
  FORM_FULL: "This form is full. Cancel another sign-up or raise the cap before confirming this spot.",
  INVALID_REFUND_AMOUNT:
    "Enter the total refunded so far: at least what was already refunded and no more than the amount paid.",
  WAIVER_NOT_PUBLISHED: "This waiver is not published, so no reminder can be sent.",
  WAIVER_REQUEST_REPLAYED: "That reminder was already sent. Send a new one to get a fresh link.",
  REMINDER_NOT_APPLICABLE: "A reminder does not apply to this sign-up right now.",
  REMINDER_COOLDOWN_ACTIVE: "A reminder was just sent. Wait a few minutes before sending another.",
  INVALID_SIGNUP_ACTION_REQUEST: "Check the details and try again.",
  SIGNUPS_ASSISTANT_DISABLED: "The Onzio assistant is not turned on for this club.",
  INVALID_ASSISTANT_REQUEST: "Check the change and try again.",
  ASSISTANT_ACTION_NOT_FOUND: "This change is no longer available. Start a new one.",
  ASSISTANT_ACTION_NOT_YOURS: "Only the person who previewed this change can apply it.",
  ASSISTANT_ACTION_NOT_APPLIED: "This change was not applied, so there is nothing to undo.",
  ASSISTANT_OUTCOME_UNPROVEN: "This change could not be confirmed. Check again.",
  ASSISTANT_NOTHING_TO_CHANGE: "Nothing to change. The form is already like that.",
  ASSISTANT_CONFLICT: "This form changed since the preview.",
  ASSISTANT_UNDO_CONFLICT: "This form changed after that, so it can't be undone here. Preview a new change instead.",
  ASSISTANT_UNCONFIRMED: "We couldn't confirm this. Check again.",
  ASSISTANT_CARD_NUMBER: "That has a card number in it, so I didn't read it. Leave it out and try again.",
  ASSISTANT_MESSAGE_TOO_LONG: "That's too long for one message. Say it in fewer words.",
  ASSISTANT_CONVERSATION_TOO_LONG: "This conversation got too long for me. Start over and tell me what to change.",
  ASSISTANT_OPTION_GONE: "That one is gone now. Say it another way.",
  ASSISTANT_STILL_THINKING: "I'm still working on that one. Give me a moment, then send it again.",
  ASSISTANT_DOWN: "I can't think right now. You can still change this in the form builder.",
  ASSISTANT_OUT_OF_CREDIT: "The assistant isn't available right now. You can still change this in the form builder.",
  ASSISTANT_CLUB_LIMIT: "Your club has used all of this month's assistant. It starts again on the 1st. You can still change this in the form builder.",
  ASSISTANT_TOTAL_LIMIT: "The assistant has reached its limit for this month. It starts again on the 1st. You can still change this in the form builder.",
  REOPEN_CONFIRMATION_REQUIRED: "Undoing this can let families sign up again, now or later. Confirm to continue.",
  FORM_TAKES_NO_PAYMENT: "Turn on payment in the form builder first.",
  QUESTION_NOT_FOUND: "That question is no longer on the form.",
  QUESTION_IS_CORE: "Every form needs this question, from everyone who signs up. It can be reworded but not removed.",
  FORM_SLUG_TAKEN:"Another form already uses this web address. Choose a different one.",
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

export type SignupsInvalidCode = "INVALID_FORM_REQUEST" | "INVALID_PAYMENT_METHOD_REQUEST" | "INVALID_SIGNUP_ACTION_REQUEST" | "INVALID_ASSISTANT_REQUEST";

// A P0002 (no data found) raised without its own contract code, per endpoint family.
const NOT_FOUND_CODE: Record<SignupsInvalidCode, string> = {
  INVALID_FORM_REQUEST: "FORM_NOT_FOUND",
  INVALID_PAYMENT_METHOD_REQUEST: "PAYMENT_METHOD_NOT_FOUND",
  INVALID_SIGNUP_ACTION_REQUEST: "SIGNUP_NOT_FOUND",
  INVALID_ASSISTANT_REQUEST: "ASSISTANT_ACTION_NOT_FOUND",
};

/**
 * Deterministic mapping for one RPC error. `invalidCode` is the contract code for a value the
 * database refused without its own code (a check constraint), per endpoint.
 */
export function mapSignupsRpcError(
  error: SignupsDatabaseError | null | undefined,
  options: { invalidCode?: SignupsInvalidCode } = {},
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
  if (sqlstate === "P0002") return { status: 404, code: NOT_FOUND_CODE[options.invalidCode ?? "INVALID_FORM_REQUEST"] };
  if (sqlstate === "23514" && message.includes("forms_opens_before_closes_check")) {
    return { status: 400, code: "FORM_DATES_OUT_OF_ORDER" };
  }
  if (INVALID_VALUE_SQLSTATES.has(sqlstate)) {
    return { status: 400, code: options.invalidCode ?? "INVALID_REQUEST" };
  }
  return { status: 500, code: "DATABASE_OPERATION_FAILED" };
}
