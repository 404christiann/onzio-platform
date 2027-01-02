import { describe, expect, it } from "vitest";
import {
  applicableFields,
  coreEmailField,
  deriveSignupSpotStatus,
  fixedParticipantType,
  formatUsdCents,
  isParticipantTypeAllowed,
  normalizeFieldOptions,
  SignupPublicError,
  signupPublicErrorFromDatabase,
  signupPublicErrorResponseBody,
  submitSignupRequestSchema,
  validateFormAnswers,
  type PublicSignupField,
} from "@/lib/signups/public-contracts";

let position = 0;
function field(overrides: Partial<PublicSignupField> & Pick<PublicSignupField, "key" | "type">): PublicSignupField {
  position += 1;
  return {
    id: `field-${overrides.key}`,
    label: overrides.key,
    options: [],
    required: false,
    isCore: false,
    participantScope: "all",
    position,
    ...overrides,
  };
}

const ALL_TYPES: PublicSignupField[] = [
  field({ key: "full_name", type: "name", required: true, isCore: true }),
  field({ key: "email", type: "email", required: true, isCore: true }),
  field({ key: "phone", type: "phone" }),
  field({ key: "birth_date", type: "date" }),
  field({ key: "jersey_number", type: "number" }),
  field({ key: "notes", type: "short_text" }),
  field({ key: "shirt_size", type: "dropdown", options: [{ value: "S", label: "Small" }, { value: "M", label: "Medium" }] }),
  field({ key: "photo_consent", type: "checkbox" }),
];

const VALID = {
  full_name: "  Pat Example ",
  email: "parent@example.com",
  phone: "+1 (555) 010-0000",
  birth_date: "2014-02-28",
  jersey_number: "7",
  notes: "Left footed",
  shirt_size: "M",
  photo_consent: true,
};

describe("validateFormAnswers: field types", () => {
  it("accepts and normalizes every field type, dropping undeclared keys", () => {
    const result = validateFormAnswers(ALL_TYPES, "adult", { ...VALID, injected: "x", club_id: "other" });
    expect(result).toEqual({
      ok: true,
      answers: {
        full_name: "Pat Example",
        email: "parent@example.com",
        phone: "+1 (555) 010-0000",
        birth_date: "2014-02-28",
        jersey_number: 7,
        notes: "Left footed",
        shirt_size: "M",
        photo_consent: true,
      },
    });
  });

  it.each([
    ["name", "full_name", 42],
    ["name too long", "full_name", "x".repeat(161)],
    ["email", "email", "not-an-email"],
    ["phone letters", "phone", "call me"],
    ["phone too short", "phone", "12-34"],
    ["date format", "birth_date", "02/28/2014"],
    ["date calendar", "birth_date", "2014-02-30"],
    ["number", "jersey_number", "seven"],
    ["number infinite", "jersey_number", "Infinity"],
    ["short_text too long", "notes", "x".repeat(501)],
    ["dropdown option", "shirt_size", "XL"],
    ["dropdown label is not a value", "shirt_size", "Medium"],
    ["checkbox", "photo_consent", "yes"],
  ])("rejects an invalid %s", (_label, key, value) => {
    const result = validateFormAnswers(ALL_TYPES, "adult", { ...VALID, [key]: value });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(Object.keys(result.fieldErrors)).toEqual([key]);
  });

  it("requires required fields and treats blank strings as missing", () => {
    const result = validateFormAnswers(ALL_TYPES, "adult", { ...VALID, full_name: "   ", email: undefined });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(Object.keys(result.fieldErrors).sort()).toEqual(["email", "full_name"]);
  });

  it("omits blank optional fields and stores unchecked optional checkboxes as false", () => {
    const result = validateFormAnswers(ALL_TYPES, "adult", {
      full_name: "Pat Example",
      email: "parent@example.com",
      phone: "",
      notes: null,
    });
    expect(result).toEqual({
      ok: true,
      answers: { full_name: "Pat Example", email: "parent@example.com", photo_consent: false },
    });
  });

  it("requires a required checkbox to be checked", () => {
    const fields = [field({ key: "agree_rules", type: "checkbox", required: true })];
    expect(validateFormAnswers(fields, "adult", {}).ok).toBe(false);
    expect(validateFormAnswers(fields, "adult", { agree_rules: false }).ok).toBe(false);
    expect(validateFormAnswers(fields, "adult", { agree_rules: true })).toEqual({ ok: true, answers: { agree_rules: true } });
  });

  it("accepts numeric answers sent as numbers", () => {
    const fields = [field({ key: "age", type: "number", required: true })];
    expect(validateFormAnswers(fields, "adult", { age: 12.5 })).toEqual({ ok: true, answers: { age: 12.5 } });
  });
});

describe("participant scope and mode", () => {
  const scoped = [
    field({ key: "guardian_name", type: "name", required: true, participantScope: "minor" }),
    field({ key: "employer", type: "short_text", required: true, participantScope: "adult" }),
    field({ key: "shared", type: "short_text", participantScope: "all" }),
  ];

  it("validates only the fields that apply to the participant type", () => {
    expect(validateFormAnswers(scoped, "minor", { guardian_name: "Sam Guardian", employer: "Ignored Co" })).toEqual({
      ok: true,
      answers: { guardian_name: "Sam Guardian" },
    });
    const adult = validateFormAnswers(scoped, "adult", { guardian_name: "Sam Guardian" });
    expect(adult.ok).toBe(false);
    if (!adult.ok) expect(Object.keys(adult.fieldErrors)).toEqual(["employer"]);
  });

  it("filters and orders applicable fields by position", () => {
    const shuffled = [{ ...scoped[2], position: 0 }, { ...scoped[0], position: 5 }, { ...scoped[1], position: 1 }];
    expect(applicableFields(shuffled, "minor").map((item) => item.key)).toEqual(["shared", "guardian_name"]);
    expect(applicableFields(shuffled, "adult").map((item) => item.key)).toEqual(["shared", "employer"]);
  });

  it("finds the applicable core email field", () => {
    expect(coreEmailField(ALL_TYPES, "adult")?.key).toBe("email");
    expect(coreEmailField([field({ key: "alt", type: "email" })], "adult")).toBeNull();
    expect(coreEmailField([field({ key: "minor_email", type: "email", isCore: true, participantScope: "minor" })], "adult")).toBeNull();
  });

  it("enforces participant_mode", () => {
    expect(isParticipantTypeAllowed("minor_only", "minor")).toBe(true);
    expect(isParticipantTypeAllowed("minor_only", "adult")).toBe(false);
    expect(isParticipantTypeAllowed("adult_only", "adult")).toBe(true);
    expect(isParticipantTypeAllowed("adult_only", "minor")).toBe(false);
    expect(isParticipantTypeAllowed("both", "minor")).toBe(true);
    expect(isParticipantTypeAllowed("both", "adult")).toBe(true);
    expect(fixedParticipantType("minor_only")).toBe("minor");
    expect(fixedParticipantType("adult_only")).toBe("adult");
    expect(fixedParticipantType("both")).toBeNull();
  });
});

describe("helpers", () => {
  it("formats USD cents", () => {
    expect(formatUsdCents(5)).toBe("$0.05");
    expect(formatUsdCents(12_500)).toBe("$125.00");
    expect(formatUsdCents(123_456_789)).toBe("$1,234,567.89");
  });

  it("normalizes dropdown options from strings and objects", () => {
    expect(normalizeFieldOptions(["S", { value: "M", label: "Medium" }, { label: "Large" }, "", 3, null])).toEqual([
      { value: "S", label: "S" },
      { value: "M", label: "Medium" },
      { value: "Large", label: "Large" },
    ]);
    expect(normalizeFieldOptions("nope")).toEqual([]);
  });

  it("derives the four canonical spot states", () => {
    const at = "2026-12-19T12:00:00.000Z";
    expect(deriveSignupSpotStatus({ cancelledAt: at, spotConfirmedAt: at, hasActiveHold: true })).toBe("cancelled");
    expect(deriveSignupSpotStatus({ cancelledAt: null, spotConfirmedAt: at, hasActiveHold: false })).toBe("confirmed");
    expect(deriveSignupSpotStatus({ cancelledAt: null, spotConfirmedAt: null, hasActiveHold: true })).toBe("hold_in_progress");
    expect(deriveSignupSpotStatus({ cancelledAt: null, spotConfirmedAt: null, hasActiveHold: false })).toBe("pending_payment");
  });
});

describe("submitSignupRequestSchema", () => {
  const base = {
    formSlug: "spring-camp",
    submissionId: "99999999-9999-4999-8999-999999999999",
    participantType: "adult",
    contactEmail: "parent@example.com",
    answers: { full_name: "Pat Example" },
    priceOptionId: null,
    paymentMethodId: null,
    inlineWaivers: [],
  };

  it("accepts a well-formed body", () => {
    expect(submitSignupRequestSchema.safeParse(base).success).toBe(true);
  });

  it.each([
    ["client clubId", { clubId: "11111111-1111-4111-8111-111111111111" }],
    ["client clubSlug", { clubSlug: "alpha" }],
    ["bad slug", { formSlug: "../admin" }],
    ["bad submissionId", { submissionId: "abc" }],
    ["bad participant", { participantType: "senior" }],
    ["bad email", { contactEmail: "nope" }],
    ["nested answer", { answers: { full_name: { nested: true } } }],
    ["waiver without consent", {
      inlineWaivers: [{
        waiverId: "33333333-3333-4333-8333-333333333333",
        waiverVersionId: "44444444-4444-4444-8444-444444444444",
        contentSha256: "a".repeat(64),
        typedName: "Pat Example",
      }],
    }],
    ["waiver with short name", {
      inlineWaivers: [{
        waiverId: "33333333-3333-4333-8333-333333333333",
        waiverVersionId: "44444444-4444-4444-8444-444444444444",
        contentSha256: "a".repeat(64),
        typedName: " P ",
        consentAccepted: true,
      }],
    }],
  ])("rejects %s", (_label, overrides) => {
    expect(submitSignupRequestSchema.safeParse({ ...base, ...overrides }).success).toBe(false);
  });
});

describe("error mapping", () => {
  it.each([
    ["FORM_FULL", "P0001", 409],
    ["FORM_NOT_OPEN", "P0001", 409],
    ["SUBMISSION_CONFLICT", "23505", 409],
    ["INVALID_PARTICIPANT_TYPE", "22023", 400],
    ["INVALID_PRICE_OPTION", "22023", 400],
    ["UNEXPECTED_PRICE_OPTION", "22023", 400],
    ["INVALID_INLINE_WAIVER", "22023", 400],
    ["INLINE_WAIVER_NOT_ATTACHED", "22023", 400],
    ["WAIVER_VERSION_NOT_FOUND", "P0002", 409],
    ["INVALID_SIGNUP_REQUEST", "22023", 400],
  ] as const)("maps %s to %i", (code, sqlState, status) => {
    const error = signupPublicErrorFromDatabase({ code: sqlState, message: code });
    expect(error.code).toBe(code);
    expect(error.status).toBe(status);
  });

  it("does not confuse codes that contain one another", () => {
    expect(signupPublicErrorFromDatabase({ message: "UNEXPECTED_PRICE_OPTION" }).code).toBe("UNEXPECTED_PRICE_OPTION");
    expect(signupPublicErrorFromDatabase({ message: "INVALID_PRICE_OPTION" }).code).toBe("INVALID_PRICE_OPTION");
  });

  it("falls back by SQLSTATE and then to a generic failure", () => {
    expect(signupPublicErrorFromDatabase({ code: "23514", message: "check violation" }).code).toBe("INVALID_SIGNUP_REQUEST");
    expect(signupPublicErrorFromDatabase({ code: "08006", message: "connection lost" }).code).toBe("SIGNUP_OPERATION_FAILED");
    expect(signupPublicErrorFromDatabase(null).code).toBe("SIGNUP_OPERATION_FAILED");
  });

  it("builds response bodies with field errors, and hides unknown failures", () => {
    expect(
      signupPublicErrorResponseBody(new SignupPublicError("INVALID_SIGNUP_ANSWERS", { fieldErrors: { email: "Bad" } })),
    ).toEqual({
      status: 400,
      body: { error: { code: "INVALID_SIGNUP_ANSWERS", message: expect.any(String), fieldErrors: { email: "Bad" } } },
    });
    expect(signupPublicErrorResponseBody(new SignupPublicError("FORM_FULL"))).toEqual({
      status: 409,
      body: { error: { code: "FORM_FULL", message: expect.any(String) } },
    });
    expect(signupPublicErrorResponseBody(new Error("secret detail"))).toEqual({
      status: 500,
      body: { error: { code: "SIGNUP_OPERATION_FAILED", message: expect.any(String) } },
    });
  });
});
