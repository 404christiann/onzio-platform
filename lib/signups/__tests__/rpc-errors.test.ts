import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  SIGNUPS_ERROR_MESSAGES,
  SIGNUPS_RPC_ERROR_STATUS,
  mapSignupsRpcError,
  signupsErrorMessage,
} from "@/lib/signups/rpc-errors";

// The SQLSTATE each sign-ups function raises its code with (supabase/migrations/20261219120000_*;
// REVISION_CONFLICT since 20261230120000_*).
const RAISED: Array<[code: string, sqlstate: string, status: number]> = [
  ["EXPECTED_REVISION_REQUIRED", "22023", 400],
  ["REVISION_CONFLICT", "PT409", 409],
  ["IDEMPOTENCY_CONFLICT", "23505", 409],
  ["FORM_NOT_FOUND", "P0002", 404],
  ["SNAPSHOT_NOT_FOUND", "P0002", 404],
  ["PAYMENT_METHOD_NOT_FOUND", "P0002", 404],
  ["FORM_ARCHIVED", "55000", 422],
  // Since 20270102120000_signups_open_close_dates.sql.
  ["FORM_CLOSE_DATE_PASSED", "55000", 422],
  ["FORM_MISSING_FIELDS", "55000", 422],
  ["FORM_MISSING_ACTIVE_PRICE", "55000", 422],
  ["FORM_MISSING_PAYMENT_METHOD", "55000", 422],
  ["FORM_WAIVER_UNPUBLISHED", "55000", 422],
  ["CAPPED_FORM_REQUIRES_MANUAL_CAPTURE_METHOD", "22023", 400],
  ["INVALID_FORM_REQUEST", "22023", 400],
  ["INVALID_PAYMENT_METHOD_REQUEST", "22023", 400],
  ["INVALID_PRICE_OPTION", "22023", 400],
  ["INVALID_PAYMENT_METHOD", "22023", 400],
  ["INVALID_WAIVER", "22023", 400],
  ["SIGNUP_NOT_FOUND", "P0002", 404],
  ["PAYMENT_NOT_FOUND", "P0002", 404],
  ["SIGNUP_CANCELLED", "55000", 409],
  ["PAYMENT_NOT_UNPAID", "55000", 409],
  ["PAYMENT_NOT_PAID", "55000", 409],
  ["PAYMENT_HOLD_ACTIVE", "55000", 409],
  ["CANNOT_UNDO_PROVIDER_PAYMENT", "55000", 409],
  ["FORM_FULL", "P0001", 409],
  ["INVALID_REFUND_AMOUNT", "22023", 400],
  // Answered by the sign-ups API itself (waiver reminders and reminder guards), not raised by an RPC.
  ["WAIVER_NOT_PUBLISHED", "", 422],
  ["WAIVER_REQUEST_REPLAYED", "", 409],
  ["REMINDER_NOT_APPLICABLE", "", 422],
  ["REMINDER_COOLDOWN_ACTIVE", "", 429],
  // The assistant's log, since 20270103120000_signups_assistant_log.sql.
  ["INVALID_ASSISTANT_REQUEST", "22023", 400],
  ["ASSISTANT_ACTION_NOT_FOUND", "P0002", 404],
  ["ASSISTANT_OUTCOME_UNPROVEN", "55000", 409],
];

describe("sign-ups RPC error mapping", () => {
  it.each(RAISED)("maps %s (SQLSTATE %s) to HTTP %i", (code, sqlstate, status) => {
    expect(mapSignupsRpcError({ code: sqlstate, message: code })).toEqual({ status, code });
  });

  it("covers every mapped code with copy", () => {
    expect(Object.keys(SIGNUPS_RPC_ERROR_STATUS).sort()).toEqual(RAISED.map(([code]) => code).sort());
    for (const code of Object.keys(SIGNUPS_RPC_ERROR_STATUS)) expect(SIGNUPS_ERROR_MESSAGES[code]).toBeTruthy();
  });

  it("reads the contract code before the SQLSTATE (IDEMPOTENCY_CONFLICT is raised as 23505)", () => {
    expect(mapSignupsRpcError({ code: "23505", message: "IDEMPOTENCY_CONFLICT", details: "forms_club_id_slug_key" }))
      .toEqual({ status: 409, code: "IDEMPOTENCY_CONFLICT" });
  });

  it("maps the unique violations to their own codes", () => {
    expect(
      mapSignupsRpcError({ code: "23505", message: 'duplicate key value violates unique constraint "forms_club_id_slug_key"' }),
    ).toEqual({ status: 409, code: "FORM_SLUG_TAKEN" });
    expect(
      mapSignupsRpcError({
        code: "23505",
        message: 'duplicate key value violates unique constraint "club_payment_methods_provider_key"',
        details: "Key (club_id, provider)=(..., stripe) already exists.",
      }),
    ).toEqual({ status: 409, code: "PROVIDER_METHOD_EXISTS" });
    expect(mapSignupsRpcError({ code: "23505", message: "duplicate key", details: 'constraint "forms_club_id_slug_key"' }))
      .toEqual({ status: 409, code: "FORM_SLUG_TAKEN" });
    expect(mapSignupsRpcError({ code: "23505", message: "duplicate key value" })).toEqual({ status: 409, code: "CONFLICT" });
  });

  it("maps insufficient privilege to 403 FORBIDDEN", () => {
    expect(mapSignupsRpcError({ code: "42501", message: "NOT_AUTHORIZED" })).toEqual({ status: 403, code: "FORBIDDEN" });
    expect(mapSignupsRpcError({ code: "42501", message: "permission denied for function save_form" })).toEqual({ status: 403, code: "FORBIDDEN" });
  });

  it("maps a refused value without its own code to the endpoint's invalid-request code", () => {
    const check = { code: "23514", message: 'new row violates check constraint "forms_slug_check"' };
    expect(mapSignupsRpcError(check, { invalidCode: "INVALID_FORM_REQUEST" })).toEqual({ status: 400, code: "INVALID_FORM_REQUEST" });
    expect(mapSignupsRpcError({ code: "22P02", message: "invalid input syntax for type uuid" }, { invalidCode: "INVALID_PAYMENT_METHOD_REQUEST" }))
      .toEqual({ status: 400, code: "INVALID_PAYMENT_METHOD_REQUEST" });
    expect(mapSignupsRpcError(check)).toEqual({ status: 400, code: "INVALID_REQUEST" });
  });

  it("fails closed to 500 for anything else", () => {
    expect(mapSignupsRpcError(null)).toEqual({ status: 500, code: "DATABASE_OPERATION_FAILED" });
    expect(mapSignupsRpcError({ code: "XX000", message: "internal" })).toEqual({ status: 500, code: "DATABASE_OPERATION_FAILED" });
    // A real serialization failure is a database error, not someone else's edit.
    expect(mapSignupsRpcError({ code: "40001", message: "could not serialize access due to concurrent update" }))
      .toEqual({ status: 500, code: "DATABASE_OPERATION_FAILED" });
    expect(signupsErrorMessage("SOMETHING_ELSE")).toBe(SIGNUPS_ERROR_MESSAGES.DATABASE_OPERATION_FAILED);
  });

  it("maps a bare P0002 from a sign-up action to SIGNUP_NOT_FOUND", () => {
    expect(mapSignupsRpcError({ code: "P0002", message: "no rows" }, { invalidCode: "INVALID_SIGNUP_ACTION_REQUEST" }))
      .toEqual({ status: 404, code: "SIGNUP_NOT_FOUND" });
    expect(mapSignupsRpcError({ code: "22P02", message: "bad uuid" }, { invalidCode: "INVALID_SIGNUP_ACTION_REQUEST" }))
      .toEqual({ status: 400, code: "INVALID_SIGNUP_ACTION_REQUEST" });
    expect(mapSignupsRpcError({ code: "P0002", message: "no rows" })).toEqual({ status: 404, code: "FORM_NOT_FOUND" });
  });

  it("knows every code the money-button and cancel RPCs raise in the migration", () => {
    const sql = readFileSync(resolve(process.cwd(), "supabase/migrations/20261219120000_signups_rpcs_and_views.sql"), "utf8");
    const start = sql.indexOf("create or replace function onzio_private.mark_signup_payment_paid(");
    const end = sql.indexOf("-- 8. Grants on the security-definer cores");
    expect(start).toBeGreaterThan(-1);
    const raised = new Set(Array.from(sql.slice(start, end).matchAll(/raise exception '([A-Z_]+)'/g), (match) => match[1]));
    expect(raised.size).toBeGreaterThan(0);
    expect([...raised].filter((code) => !Object.hasOwn(SIGNUPS_RPC_ERROR_STATUS, code))).toEqual([]);
  });

  it("knows every code the form and payment-method RPCs raise in the migration", () => {
    const sql = readFileSync(resolve(process.cwd(), "supabase/migrations/20261219120000_signups_rpcs_and_views.sql"), "utf8");
    const start = sql.indexOf("create or replace function onzio_private.lock_form_for_change(");
    const end = sql.indexOf("-- 5. Group C: waivers");
    const raised = new Set(Array.from(sql.slice(start, end).matchAll(/raise exception '([A-Z_]+)'/g), (match) => match[1]));
    const mapped = new Set([...Object.keys(SIGNUPS_RPC_ERROR_STATUS), "NOT_AUTHORIZED"]);
    expect([...raised].filter((code) => !mapped.has(code))).toEqual([]);
  });
});
