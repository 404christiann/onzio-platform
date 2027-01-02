import { describe, expect, it } from "vitest";
import {
  EMPTY_FORM_DRAFT,
  SAVE_FORM_FIELD_KEYS,
  SAVE_FORM_PRICE_KEYS,
  SAVE_FORM_REQUEST_KEYS,
  buildSaveFormRequest,
  defaultPaymentMethodIds,
  effectivePaymentMethodIds,
  enforceCappedFormMethods,
  fieldKeyFromLabel,
  isMethodAllowedOnForm,
  isPriceReferenced,
  isPublishReady,
  moveItem,
  parseDollarsToCents,
  parseLifecycleBody,
  partitionPrices,
  publishChecklist,
  removePriceFromDraft,
  requiresStripeOnly,
  slugifyTitle,
  validateFormDraft,
  type FormDraft,
  type PaymentMethodOption,
} from "@/lib/signups/forms-schema";

const PRICE_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const PRICE_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const STRIPE = "11111111-1111-4111-8111-111111111111";
const ZELLE = "22222222-2222-4222-8222-222222222222";
const PAYPAL = "33333333-3333-4333-8333-333333333333";
const WAIVER = "44444444-4444-4444-8444-444444444444";
const FORM_ID = "55555555-5555-4555-8555-555555555555";

const METHODS: PaymentMethodOption[] = [
  { id: STRIPE, kind: "provider", provider: "stripe", label: "Card", enabled: true },
  { id: ZELLE, kind: "manual", provider: null, label: "Zelle", enabled: true },
  { id: PAYPAL, kind: "provider", provider: "paypal", label: "PayPal", enabled: true },
];

function draft(overrides: Partial<FormDraft> = {}): FormDraft {
  return {
    ...EMPTY_FORM_DRAFT,
    slug: "fall-registration",
    title: "Fall registration",
    ...overrides,
  };
}

function valid(input: unknown): FormDraft {
  const result = validateFormDraft(input);
  if (!result.ok) throw new Error(JSON.stringify(result.issues));
  return result.draft;
}

function issuePaths(input: unknown): string[] {
  const result = validateFormDraft(input);
  return result.ok ? [] : result.issues.map((issue) => issue.path);
}

describe("save_form request serialization", () => {
  it("sends only the allowlisted keys at every level, even when the input carries extra keys", () => {
    const input = {
      ...draft({
        collect_payment: true,
        prices: [{ id: PRICE_A, label: "Season", amount_cents: 5000, active: true }],
        payment_method_ids: [STRIPE],
        waiver_ids: [WAIVER],
      }),
      club_id: "attacker-club",
      status: "open",
      revision: 99,
      fields: [{ ...EMPTY_FORM_DRAFT.fields[0], position: 7, club_id: "x", id: "y" }],
    };
    const request = buildSaveFormRequest(valid(input), { formId: FORM_ID, expectedRevision: 3 });

    expect(Object.keys(request).every((key) => (SAVE_FORM_REQUEST_KEYS as readonly string[]).includes(key))).toBe(true);
    expect(request).not.toHaveProperty("club_id");
    expect(request).not.toHaveProperty("status");
    expect(request).not.toHaveProperty("revision");
    for (const field of request.fields) {
      expect(Object.keys(field).sort()).toEqual([...SAVE_FORM_FIELD_KEYS].sort());
    }
    for (const price of request.prices) {
      expect(Object.keys(price).every((key) => (SAVE_FORM_PRICE_KEYS as readonly string[]).includes(key))).toBe(true);
    }
    expect(request).toMatchObject({ form_id: FORM_ID, expected_revision: 3, payment_method_ids: [STRIPE], waiver_ids: [WAIVER] });
  });

  it("turns picked days into the club's own moments, and leaves an untouched date out of the request", () => {
    const target = { formId: FORM_ID, expectedRevision: 1 };
    const build = (dates: Partial<FormDraft>, timeZone?: string) =>
      buildSaveFormRequest(valid(draft({ payment_method_ids: [], ...dates })), target, { timeZone });

    const untouched = build({});
    expect(untouched).not.toHaveProperty("opens_at");
    expect(untouched).not.toHaveProperty("closes_at");
    expect(build({ open_date: "2027-03-14", close_date: "2027-03-14" }, "America/New_York")).toMatchObject({
      opens_at: "2027-03-14T05:00:00.000Z",
      closes_at: "2027-03-15T04:00:00.000Z",
    });
    const cleared = build({ close_date: null });
    expect(cleared.closes_at).toBeNull();
    expect(cleared).not.toHaveProperty("opens_at");
    expect(() => build({ open_date: "2027-03-14" })).toThrow("time zone");
  });

  it("refuses a day that does not exist, a moment instead of a day, and dates in the wrong order", () => {
    expect(issuePaths(draft({ open_date: "2027-02-30" }))).toEqual(["open_date"]);
    expect(issuePaths(draft({ close_date: "2027-03-14T00:00:00Z" }))).toEqual(["close_date"]);
    expect(issuePaths(draft({ open_date: "2027-03-15", close_date: "2027-03-14" }))).toEqual(["close_date"]);
    expect(issuePaths(draft({ open_date: "2027-03-14", close_date: "2027-03-14" }))).toEqual([]);
  });

  it("omits form_id and expected_revision on create and leaves default ways to pay to the database", () => {
    const request = buildSaveFormRequest(valid(draft()), null);
    expect(request).not.toHaveProperty("form_id");
    expect(request).not.toHaveProperty("expected_revision");
    expect(request).not.toHaveProperty("payment_method_ids");
  });

  it("sends explicit ways to pay on create once they were customized", () => {
    expect(buildSaveFormRequest(valid(draft({ payment_method_ids: [] })), null).payment_method_ids).toEqual([]);
  });

  it("refuses an update that does not list its ways to pay", () => {
    expect(() => buildSaveFormRequest(valid(draft()), { formId: FORM_ID, expectedRevision: 1 })).toThrow();
  });

  it("sends no prices for a free form", () => {
    const request = buildSaveFormRequest(
      valid(draft({ collect_payment: false, prices: [{ id: PRICE_A, label: "Old", amount_cents: 100, active: true }] })),
      null,
    );
    expect(request.collect_payment).toBe(false);
    expect(request.prices).toEqual([]);
  });

  it("never emits an id for a new price and refuses ids the form does not own", () => {
    const withNew = valid(
      draft({
        collect_payment: true,
        prices: [
          { id: PRICE_A, label: "Existing", amount_cents: 100, active: true },
          { id: null, label: "New", amount_cents: 200, active: true },
        ],
      }),
    );
    const request = buildSaveFormRequest(withNew, null, { knownPriceIds: [PRICE_A] });
    expect(request.prices[0]).toEqual({ id: PRICE_A, label: "Existing", amount_cents: 100, active: true });
    expect(request.prices[1]).toEqual({ label: "New", amount_cents: 200, active: true });
    expect(request.prices[1]).not.toHaveProperty("id");

    expect(() => buildSaveFormRequest(withNew, null, { knownPriceIds: [PRICE_B] })).toThrow();
  });

  it("sends [] options for every non-dropdown question and the choices for a dropdown", () => {
    const request = buildSaveFormRequest(
      valid(
        draft({
          fields: [
            { field_key: "shirt", label: "Shirt size", field_type: "dropdown", options: ["S", " M ", "", "L"], required: true, is_core: false, participant_scope: "all" },
            { field_key: "notes", label: "Notes", field_type: "short_text", options: ["left over"], required: false, is_core: false, participant_scope: "adult" },
          ],
        }),
      ),
      null,
    );
    expect(request.fields[0].options).toEqual(["S", "M", "L"]);
    expect(request.fields[1].options).toEqual([]);
  });
});

describe("form draft validation", () => {
  it("accepts a minimal draft and fills defaults", () => {
    const parsed = valid({ slug: "camp", title: "Camp" });
    expect(parsed).toMatchObject({ description: "", kind: "registration", participant_mode: "both", capacity: null, collect_payment: false, fields: [], prices: [], payment_method_ids: null, waiver_ids: [] });
  });

  it.each(["", "Upper", "two--hyphens", "-lead", "trail-", "under_score", "space here", "a".repeat(81)])("rejects slug %j", (slug) => {
    expect(issuePaths(draft({ slug }))).toContain("slug");
  });

  it.each(["a", "fall-2027", "u12-boys-tryout", "a".repeat(80)])("accepts slug %j", (slug) => {
    expect(validateFormDraft(draft({ slug })).ok).toBe(true);
  });

  it("checks title and description length", () => {
    expect(issuePaths(draft({ title: "" }))).toContain("title");
    expect(issuePaths(draft({ title: "   " }))).toContain("title");
    expect(issuePaths(draft({ title: "t".repeat(161) }))).toContain("title");
    expect(validateFormDraft(draft({ title: "t".repeat(160) })).ok).toBe(true);
    expect(issuePaths(draft({ description: "d".repeat(5001) }))).toContain("description");
    expect(validateFormDraft(draft({ description: "d".repeat(5000) })).ok).toBe(true);
  });

  it.each([0, -1, 1.5])("rejects capacity %j", (capacity) => {
    expect(issuePaths(draft({ capacity }))).toContain("capacity");
  });

  it("accepts an unlimited or positive whole capacity", () => {
    expect(validateFormDraft(draft({ capacity: null })).ok).toBe(true);
    expect(validateFormDraft(draft({ capacity: 1 })).ok).toBe(true);
  });

  it.each(["", "1abc", "Upper", "has-hyphen", "_lead", "a".repeat(81)])("rejects field_key %j", (fieldKey) => {
    const field = { ...EMPTY_FORM_DRAFT.fields[0], field_key: fieldKey };
    expect(issuePaths(draft({ fields: [field] })).some((path) => path.startsWith("fields.0"))).toBe(true);
  });

  it("rejects duplicate field keys", () => {
    const field = EMPTY_FORM_DRAFT.fields[0];
    expect(issuePaths(draft({ fields: [field, { ...field, label: "Again" }] }))).toContain("fields");
  });

  it("requires choices on a dropdown and distinct ones", () => {
    const dropdown = { field_key: "size", label: "Size", field_type: "dropdown" as const, options: [] as string[], required: false, is_core: false, participant_scope: "all" as const };
    expect(issuePaths(draft({ fields: [dropdown] }))).toContain("fields.0.options");
    expect(issuePaths(draft({ fields: [{ ...dropdown, options: ["", "  "] }] }))).toContain("fields.0.options");
    expect(issuePaths(draft({ fields: [{ ...dropdown, options: ["S", "S"] }] }))).toContain("fields.0.options");
    expect(validateFormDraft(draft({ fields: [{ ...dropdown, options: ["S"] }] })).ok).toBe(true);
  });

  it.each([0, -100, 1.5, 100_000_001])("rejects price amount_cents %j (no $0 prices)", (amount) => {
    expect(
      issuePaths(draft({ collect_payment: true, prices: [{ id: null, label: "Price", amount_cents: amount, active: true }] })),
    ).toContain("prices.0.amount_cents");
  });

  it("accepts the smallest and largest price", () => {
    for (const amount of [1, 100_000_000]) {
      expect(validateFormDraft(draft({ collect_payment: true, prices: [{ id: null, label: "Price", amount_cents: amount, active: true }] })).ok).toBe(true);
    }
  });

  it("rejects malformed and duplicate ids", () => {
    expect(issuePaths(draft({ payment_method_ids: ["not-a-uuid"] }))).toContain("payment_method_ids.0");
    expect(issuePaths(draft({ payment_method_ids: [STRIPE, STRIPE] }))).toContain("payment_method_ids");
    expect(issuePaths(draft({ waiver_ids: [WAIVER, WAIVER] }))).toContain("waiver_ids");
    expect(
      issuePaths(draft({ collect_payment: true, prices: [{ id: PRICE_A, label: "A", amount_cents: 1, active: true }, { id: PRICE_A, label: "B", amount_cents: 1, active: true }] })),
    ).toContain("prices");
  });

  it.each([["kind", "league"], ["participant_mode", "kids"]] as const)("rejects an unknown %s", (key, value) => {
    expect(issuePaths({ ...draft(), [key]: value })).toContain(key);
  });
});

describe("capped paid forms take Stripe only", () => {
  const capped = { capacity: 10, collect_payment: true };

  it("blocks manual and non-Stripe provider methods only when the form is paid and capped", () => {
    expect(requiresStripeOnly(capped)).toBe(true);
    expect(isMethodAllowedOnForm(METHODS[0], capped)).toBe(true);
    expect(isMethodAllowedOnForm(METHODS[1], capped)).toBe(false);
    expect(isMethodAllowedOnForm(METHODS[2], capped)).toBe(false);
    for (const form of [{ capacity: null, collect_payment: true }, { capacity: 10, collect_payment: false }, { capacity: null, collect_payment: false }]) {
      expect(requiresStripeOnly(form)).toBe(false);
      expect(METHODS.every((method) => isMethodAllowedOnForm(method, form))).toBe(true);
    }
  });

  it("mirrors the database default for a new form", () => {
    const disabled = { ...METHODS[1], enabled: false };
    expect(defaultPaymentMethodIds([METHODS[0], disabled, METHODS[2]], { capacity: null, collect_payment: true })).toEqual([STRIPE, PAYPAL]);
    expect(defaultPaymentMethodIds(METHODS, capped)).toEqual([STRIPE]);
    expect(effectivePaymentMethodIds({ ...capped, payment_method_ids: null }, METHODS)).toEqual([STRIPE]);
    expect(effectivePaymentMethodIds({ ...capped, payment_method_ids: [ZELLE] }, METHODS)).toEqual([ZELLE]);
  });

  it("drops ineligible methods when a spot cap goes on a paid form, and reports them", () => {
    const before = { capacity: 10, collect_payment: true, payment_method_ids: [STRIPE, ZELLE, PAYPAL] };
    const { draft: after, removed } = enforceCappedFormMethods(before, METHODS);
    expect(after.payment_method_ids).toEqual([STRIPE]);
    expect(removed.map((method) => method.id)).toEqual([ZELLE, PAYPAL]);
  });

  it("leaves uncapped, free and default-method drafts alone", () => {
    for (const before of [
      { capacity: null, collect_payment: true, payment_method_ids: [ZELLE] },
      { capacity: 10, collect_payment: false, payment_method_ids: [ZELLE] },
      { capacity: 10, collect_payment: true, payment_method_ids: null },
    ]) {
      const result = enforceCappedFormMethods(before, METHODS);
      expect(result.draft).toBe(before);
      expect(result.removed).toEqual([]);
    }
  });
});

describe("prices in use by sign-ups", () => {
  const prices = [
    { id: PRICE_A, label: "In use", amount_cents: 100, active: true },
    { id: PRICE_B, label: "Unused", amount_cents: 200, active: true },
    { id: null, label: "New", amount_cents: 300, active: true },
  ];

  it("tells referenced prices from deletable ones", () => {
    expect(isPriceReferenced(prices[0], [PRICE_A])).toBe(true);
    expect(isPriceReferenced(prices[1], [PRICE_A])).toBe(false);
    expect(isPriceReferenced(prices[2], [PRICE_A])).toBe(false);
  });

  it("deactivates a referenced price instead of removing it", () => {
    const next = removePriceFromDraft(prices, 0, [PRICE_A]);
    expect(next).toHaveLength(3);
    expect(next[0]).toEqual({ ...prices[0], active: false });
    expect(partitionPrices(next).inactive.map(({ price }) => price.id)).toEqual([PRICE_A]);
  });

  it("removes an unreferenced or new price outright", () => {
    expect(removePriceFromDraft(prices, 1, [PRICE_A]).map((price) => price.label)).toEqual(["In use", "New"]);
    expect(removePriceFromDraft(prices, 2, [PRICE_A]).map((price) => price.label)).toEqual(["In use", "Unused"]);
    expect(removePriceFromDraft(prices, 9, [PRICE_A])).toEqual(prices);
  });

  it("keeps the draft index of every partitioned price", () => {
    const { active, inactive } = partitionPrices([{ ...prices[0], active: false }, prices[1]]);
    expect(active.map(({ index }) => index)).toEqual([1]);
    expect(inactive.map(({ index }) => index)).toEqual([0]);
  });
});

describe("pre-publish checklist", () => {
  const waivers = [
    { id: WAIVER, title: "Liability", published: false, archived: false },
  ];

  it("mirrors each database publish check", () => {
    const failing = publishChecklist(
      { fields: [], prices: [], capacity: 10, collect_payment: true, payment_method_ids: [ZELLE], waiver_ids: [WAIVER] },
      METHODS,
      waivers,
    );
    expect(Object.fromEntries(failing.map((check) => [check.id, check.passed]))).toEqual({
      FORM_MISSING_FIELDS: false,
      FORM_MISSING_ACTIVE_PRICE: false,
      FORM_MISSING_PAYMENT_METHOD: true,
      CAPPED_FORM_REQUIRES_MANUAL_CAPTURE_METHOD: false,
      FORM_WAIVER_UNPUBLISHED: false,
    });
    expect(isPublishReady(failing)).toBe(false);

    const ready = publishChecklist(
      {
        fields: EMPTY_FORM_DRAFT.fields,
        prices: [{ id: null, label: "Season", amount_cents: 100, active: true }],
        capacity: 10,
        collect_payment: true,
        payment_method_ids: [STRIPE],
        waiver_ids: [WAIVER],
      },
      METHODS,
      [{ ...waivers[0], published: true }],
    );
    expect(isPublishReady(ready)).toBe(true);
  });

  it("skips the payment checks for a free form", () => {
    const checks = publishChecklist(
      { fields: EMPTY_FORM_DRAFT.fields, prices: [], capacity: null, collect_payment: false, payment_method_ids: [], waiver_ids: [] },
      METHODS,
      [],
    );
    expect(isPublishReady(checks)).toBe(true);
    expect(checks.filter((check) => check.applies).map((check) => check.id)).toEqual(["FORM_MISSING_FIELDS"]);
  });

  it("needs an enabled method attached to a paid form", () => {
    const disabled = METHODS.map((method) => ({ ...method, enabled: false }));
    const checks = publishChecklist(
      { fields: EMPTY_FORM_DRAFT.fields, prices: [{ id: null, label: "A", amount_cents: 1, active: true }], capacity: null, collect_payment: true, payment_method_ids: [ZELLE], waiver_ids: [] },
      disabled,
      [],
    );
    expect(checks.find((check) => check.id === "FORM_MISSING_PAYMENT_METHOD")?.passed).toBe(false);
  });

  it("treats an archived or missing linked waiver as not publishable", () => {
    const checks = publishChecklist(
      { fields: EMPTY_FORM_DRAFT.fields, prices: [], capacity: null, collect_payment: false, payment_method_ids: [], waiver_ids: [WAIVER] },
      [],
      [{ ...waivers[0], published: true, archived: true }],
    );
    expect(isPublishReady(checks)).toBe(false);
    expect(isPublishReady(publishChecklist({ ...EMPTY_FORM_DRAFT, waiver_ids: [WAIVER] }, [], []))).toBe(false);
  });
});

describe("builder helpers", () => {
  it("suggests a valid slug from a title", () => {
    expect(slugifyTitle("Fall 2027 Registration!")).toBe("fall-2027-registration");
    expect(slugifyTitle("  Été Camp -- U12  ")).toBe("ete-camp-u12");
    expect(slugifyTitle("x".repeat(100))).toHaveLength(80);
    expect(validateFormDraft(draft({ slug: slugifyTitle("Spring Tryouts (U10–U14)") })).ok).toBe(true);
  });

  it("derives unique valid question keys", () => {
    expect(fieldKeyFromLabel("Date of birth", [])).toBe("date_of_birth");
    expect(fieldKeyFromLabel("Date of birth", ["date_of_birth"])).toBe("date_of_birth_2");
    expect(fieldKeyFromLabel("2nd guardian", [])).toMatch(/^[a-z][a-z0-9_]*$/);
    expect(fieldKeyFromLabel("!!!", [])).toMatch(/^[a-z][a-z0-9_]*$/);
  });

  it("parses dollar amounts to cents", () => {
    expect(parseDollarsToCents("25")).toBe(2500);
    expect(parseDollarsToCents("25.5")).toBe(2550);
    expect(parseDollarsToCents("$1,250.05")).toBe(125005);
    for (const bad of ["", "abc", "1.234", "-5", "1e3"]) expect(parseDollarsToCents(bad)).toBeNull();
  });

  it("moves items within bounds only", () => {
    expect(moveItem(["a", "b", "c"], 1, -1)).toEqual(["b", "a", "c"]);
    expect(moveItem(["a", "b", "c"], 2, 1)).toEqual(["a", "b", "c"]);
  });

  it("parses lifecycle bodies", () => {
    expect(parseLifecycleBody({ expectedRevision: 4 })).toEqual({ operationId: undefined, expectedRevision: 4, targetRevision: null });
    expect(parseLifecycleBody({ expectedRevision: "4" })).toBeNull();
    expect(parseLifecycleBody({ expectedRevision: 0 })).toBeNull();
    expect(parseLifecycleBody({ expectedRevision: 4 }, { requireTargetRevision: true })).toBeNull();
    expect(parseLifecycleBody({ expectedRevision: 4, targetRevision: 2 }, { requireTargetRevision: true })?.targetRevision).toBe(2);
    expect(parseLifecycleBody([])).toBeNull();
  });
});
