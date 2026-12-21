import { describe, expect, it } from "vitest";
import {
  DEFAULT_SIGNUP_LIST_FILTERS,
  cancelBodySchema,
  ilikeContainsPattern,
  markPaidBodySchema,
  markRefundedBodySchema,
  parseActionBody,
  parseSignupListQuery,
  participantNameFromAnswers,
  reasonOnlyBodySchema,
  reminderBodySchema,
  sanitizeSignupSearch,
  signupListFiltersFromSearchParams,
  signupListQueryString,
  signupSearchOrFilter,
} from "@/lib/signups/responses-schema";

const FORM_ID = "33333333-3333-4333-8333-333333333333";
const OPERATION_ID = "44444444-4444-4444-8444-444444444444";
const WAIVER_ID = "55555555-5555-4555-8555-555555555555";

describe("list query", () => {
  it("defaults to active sign-ups, page 1 of 25", () => {
    expect(parseSignupListQuery(new URLSearchParams())).toEqual({ ok: true, filters: DEFAULT_SIGNUP_LIST_FILTERS });
    expect(DEFAULT_SIGNUP_LIST_FILTERS).toMatchObject({ cancelled: "active", page: 1, pageSize: 25 });
  });

  it("parses every filter", () => {
    const result = parseSignupListQuery(new URLSearchParams({
      q: "  sam ",
      formId: FORM_ID.toUpperCase(),
      paymentStatus: "hold_active",
      waiverStatus: "email_matched",
      spotConfirmed: "unconfirmed",
      cancelled: "all",
      page: "3",
      pageSize: "100",
    }));
    expect(result).toEqual({
      ok: true,
      filters: {
        q: "sam",
        formId: FORM_ID,
        paymentStatus: "hold_active",
        waiverStatus: "email_matched",
        spotConfirmed: "unconfirmed",
        cancelled: "all",
        page: 3,
        pageSize: 100,
      },
    });
  });

  it.each([
    ["pageSize", "101"],
    ["pageSize", "0"],
    ["page", "0"],
    ["page", "-1"],
    ["page", "1.5"],
    ["paymentStatus", "pending"],
    ["waiverStatus", "maybe"],
    ["spotConfirmed", "yes"],
    ["cancelled", "deleted"],
    ["formId", "not-a-uuid"],
    ["q", "x".repeat(121)],
    ["club_id", "anything"],
  ])("refuses %s=%s", (key, value) => {
    expect(parseSignupListQuery(new URLSearchParams({ [key]: value }))).toEqual({ ok: false });
  });

  it("falls back per field on the page, ignoring unknown keys", () => {
    expect(signupListFiltersFromSearchParams({ pageSize: "500", paymentStatus: "paid", club_id: "x", page: ["2", "9"] }))
      .toEqual({ ...DEFAULT_SIGNUP_LIST_FILTERS, paymentStatus: "paid", page: 2 });
  });

  it("round-trips through the query string without defaults", () => {
    expect(signupListQueryString(DEFAULT_SIGNUP_LIST_FILTERS)).toBe("");
    const filters = { ...DEFAULT_SIGNUP_LIST_FILTERS, q: "a b", cancelled: "cancelled" as const, page: 2 };
    const query = signupListQueryString(filters);
    expect(parseSignupListQuery(new URLSearchParams(query))).toEqual({ ok: true, filters });
    expect(signupListQueryString(filters, { withPage: false })).not.toContain("page");
  });
});

describe("search sanitization", () => {
  it("drops PostgREST filter syntax and control characters", () => {
    expect(sanitizeSignupSearch("a,b(c)d")).toBe("a b c d");
    expect(sanitizeSignupSearch('x"y\\z{w}*')).toBe("x y z w");
    expect(sanitizeSignupSearch("tab\there\u0000nul")).toBe("tab here nul");
    expect(sanitizeSignupSearch(" ,() ")).toBe("");
  });

  it("escapes LIKE wildcards so they match themselves", () => {
    expect(ilikeContainsPattern("a_b%c")).toBe("%a\\_b\\%c%");
  });

  it("cannot inject another filter clause", () => {
    const filter = signupSearchOrFilter("x),club_id.neq.0,or(email.ilike.*");
    expect(filter).not.toBeNull();
    // Four clauses, separated by the three commas the builder adds.
    expect(filter!.split(",")).toHaveLength(4);
    expect(filter).not.toMatch(/[()*]/);
    expect(filter).toContain("contact_email.ilike.%x club\\_id.neq.0 or email.ilike.%");
  });

  it("searches email, the participant name answer and email-matched waiver names", () => {
    expect(signupSearchOrFilter("Sam")).toBe(
      'contact_email.ilike.%Sam%,contact_email_normalized.ilike.%Sam%,answers->>participant_name.ilike.%Sam%,email_matched_signed_for_names.cs.{"Sam"}',
    );
    expect(signupSearchOrFilter("   ")).toBeNull();
  });
});

describe("participant name", () => {
  it("reads the core participant_name answer first", () => {
    expect(participantNameFromAnswers({ participant_name: " Sam ", name: "Other" })).toBe("Sam");
    expect(participantNameFromAnswers({ first_name: "Sam", last_name: "Rivera" })).toBe("Sam Rivera");
    expect(participantNameFromAnswers({})).toBe("");
    expect(participantNameFromAnswers(null)).toBe("");
  });
});

describe("action bodies", () => {
  it("accepts an empty body where every field is optional", () => {
    expect(parseActionBody(cancelBodySchema, undefined)).toEqual({});
    expect(parseActionBody(reasonOnlyBodySchema, {})).toEqual({ reason: null });
    expect(parseActionBody(markPaidBodySchema, {})).toEqual({ methodId: null, reason: null });
  });

  it("validates mark paid", () => {
    expect(parseActionBody(markPaidBodySchema, { methodId: FORM_ID.toUpperCase(), reason: " cash ", operationId: OPERATION_ID }))
      .toEqual({ methodId: FORM_ID, reason: "cash", operationId: OPERATION_ID });
    expect(parseActionBody(markPaidBodySchema, { methodId: "zelle" })).toBeNull();
    expect(parseActionBody(markPaidBodySchema, { reason: "x".repeat(501) })).toBeNull();
    expect(parseActionBody(markPaidBodySchema, { clubId: FORM_ID })).toBeNull();
    expect(parseActionBody(markPaidBodySchema, { operationId: "nope" })).toBeNull();
  });

  it("validates mark refunded (cumulative cents, release spot by default)", () => {
    expect(parseActionBody(markRefundedBodySchema, { amountRefundedCents: 500 }))
      .toEqual({ amountRefundedCents: 500, releaseSpot: true, reason: null });
    expect(parseActionBody(markRefundedBodySchema, { amountRefundedCents: 500, releaseSpot: false })?.releaseSpot).toBe(false);
    for (const amount of [0, -1, 1.5, "500", null, 100_000_001]) {
      expect(parseActionBody(markRefundedBodySchema, { amountRefundedCents: amount })).toBeNull();
    }
    expect(parseActionBody(markRefundedBodySchema, {})).toBeNull();
  });

  it("validates reminders", () => {
    expect(parseActionBody(reminderBodySchema, { kind: "payment" })).toEqual({ kind: "payment" });
    expect(parseActionBody(reminderBodySchema, { kind: "waiver", waiverId: WAIVER_ID, operationId: OPERATION_ID }))
      .toEqual({ kind: "waiver", waiverId: WAIVER_ID, operationId: OPERATION_ID });
    expect(parseActionBody(reminderBodySchema, { kind: "waiver" })).toBeNull();
    expect(parseActionBody(reminderBodySchema, { kind: "payment", waiverId: WAIVER_ID })).toBeNull();
    expect(parseActionBody(reminderBodySchema, { kind: "sms" })).toBeNull();
    expect(parseActionBody(reminderBodySchema, undefined)).toBeNull();
  });
});
