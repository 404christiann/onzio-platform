import { describe, expect, it } from "vitest";
import type { CardContext } from "@/lib/assistant/card";
import { parseAssistantChange } from "@/lib/assistant/change-schema";
import { buildChange } from "@/lib/assistant/form-change";
import { formAvailability, formDateInstant } from "@/lib/signups/form-dates";
import type { FormDraft } from "@/lib/signups/forms-schema";
import type { FormDetail } from "@/lib/signups/forms-service";

// The assistant's change objects and the card each one makes: every row of "What the card must say" in
// docs/specs/onzio-assistant.md, and what is refused before anything is stored.

const FORM = "10000000-0000-4000-8000-000000000001";
const [SEASON, SIBLING] = ["20000000-0000-4000-8000-000000000001", "20000000-0000-4000-8000-000000000002"];
const [STRIPE, CASH, OFF] = ["30000000-0000-4000-8000-000000000001", "30000000-0000-4000-8000-000000000002", "30000000-0000-4000-8000-000000000003"];
const [WAIVER, UNPUBLISHED] = ["40000000-0000-4000-8000-000000000001", "40000000-0000-4000-8000-000000000002"];
const ZONE = "America/New_York";
const NOW = new Date("2027-03-01T15:00:00Z");

const question = (field_key: string, label: string, over = {}) =>
  ({ field_key, label, field_type: "short_text", options: [], required: false, is_core: false, participant_scope: "all", ...over }) as FormDraft["fields"][number];

const draft: FormDraft = {
  slug: "spring-camp", title: "Spring camp", description: "Two weeks", kind: "camp", participant_mode: "both",
  capacity: null, collect_payment: true,
  fields: [question("player_name", "Player name", { field_type: "name", required: true, is_core: true }), question("team", "Last team"), question("notes", "Notes")],
  prices: [{ id: SEASON, label: "Season", amount_cents: 5_000, active: true }, { id: SIBLING, label: "Sibling", amount_cents: 4_000, active: true }],
  payment_method_ids: [STRIPE, CASH],
  waiver_ids: [],
};
const context: CardContext = {
  methods: [
    { id: STRIPE, kind: "provider", provider: "stripe", label: "Card", enabled: true },
    { id: CASH, kind: "manual", provider: null, label: "Cash", enabled: true },
    { id: OFF, kind: "manual", provider: null, label: "Cheque", enabled: false },
  ] as unknown as CardContext["methods"],
  waivers: [{ id: WAIVER, title: "Season waiver", published: true, archived: false }, { id: UNPUBLISHED, title: "New waiver", published: false, archived: false }],
  spotsTaken: 14,
  timeZone: ZONE,
};

type Dates = { opensAt?: string | null; closesAt?: string | null };
function form(over: Partial<FormDraft> = {}, state: Partial<FormDetail> & Dates = {}): FormDetail {
  const { status = "open", archived = false, opensAt = null, closesAt = null } = state;
  return {
    id: FORM, revision: 7, closedAt: null, closeDatePassed: false, referencedPriceIds: [SEASON], ...state, status, archived, opensAt, closesAt,
    availability: formAvailability({ status, archived, opensAt, closesAt }, NOW), draft: { ...draft, ...over },
  };
}

type Set = Record<string, unknown>;
const parse = (kind: string, set?: Set[]) => parseAssistantChange({ version: 1, formId: FORM, kind, ...(set ? { set } : {}) })!;
const build = (on: FormDetail, ...set: Set[]) => buildChange(on, parse("settings", set), context, NOW);
function card(on: FormDetail, ...set: Set[]) {
  const built = build(on, ...set);
  if (!built.ok) throw new Error(built.code);
  return built.card;
}
function statusCard(on: FormDetail, kind: "open" | "close" | "archive") {
  const built = buildChange(on, parse(kind), context, NOW);
  if (!built.ok) throw new Error(built.code);
  return built.card;
}
const codes = (notes: { code: string }[]) => notes.map((note) => note.code);

describe("what the card says", () => {
  it("names the form and every changed setting with its old and new value, and nothing else", () => {
    const made = card(form(), { field: "title", value: "Summer camp" }, { field: "waivers", waiverIds: [WAIVER] });
    expect(made).toMatchObject({ formId: FORM, formTitle: "Spring camp", notes: [], blockers: [] });
    expect(made.rows).toEqual([
      { setting: "title", label: "Title", before: "Spring camp", after: "Summer camp" },
      { setting: "waivers", label: "Waivers", before: "None", after: "Season waiver" },
    ]);
  });

  it("price changed: people who signed up keep theirs", () => {
    const made = card(form(), { field: "price.update", priceId: SEASON, amountCents: 6_000 });
    expect(made.rows).toEqual([{ setting: "price", label: "Price: Season", before: "Season, $50.00", after: "Season, $60.00" }]);
    expect(made.notes).toEqual([{ code: "PRICE_KEPT", text: "People who already signed up keep the price they signed up with." }]);
  });

  it("price removed: turned off while sign-ups use it, deleted when none do", () => {
    const used = card(form(), { field: "price.remove", priceId: SEASON });
    expect(used.rows[0].after).toBe("Season, $50.00 (turned off)");
    expect(codes(used.notes)).toEqual(["PRICE_TURNED_OFF"]);
    const unused = card(form(), { field: "price.remove", priceId: SIBLING });
    expect(unused.rows[0].after).toBe("Removed");
    expect(unused.notes).toEqual([]);
  });

  it("link changed: the old one stops working", () => {
    const made = card(form(), { field: "slug", value: "summer-camp" });
    expect(made.rows).toEqual([{ setting: "slug", label: "Link", before: "/signup/spring-camp", after: "/signup/summer-camp" }]);
    expect(made.notes[0].text).toBe("The old link stops working straight away, printed links and emails included.");
  });

  it("capacity below the spots taken: nobody is removed", () => {
    const free = form({ collect_payment: false, prices: [], payment_method_ids: [] });
    expect(card(free, { field: "capacity", value: 10 }).notes[0].text)
      .toBe("14 of 10 spots are taken. No one is removed; no one new can sign up.");
    expect(card(free, { field: "capacity", value: 15 }).notes).toEqual([]);
  });

  it("capacity added to a paid form: says which ways to pay are dropped", () => {
    const made = card(form(), { field: "capacity", value: 30 });
    expect(made.rows.map((row) => [row.setting, row.before, row.after])).toEqual([
      ["capacity", "No limit", "30 spots"], ["paymentMethods", "Card, Cash", "Card"],
    ]);
    expect(made.notes).toEqual([expect.objectContaining({ code: "WAYS_TO_PAY_DROPPED", text: expect.stringContaining("Cash") })]);
  });

  it("question removed: existing answers are kept", () => {
    const made = card(form(), { field: "question.remove", key: "team" });
    expect(made.rows).toEqual([{ setting: "question", label: "Question: Last team", before: "Last team · Short answer · Optional · Everyone", after: "Removed" }]);
    expect(codes(made.notes)).toEqual(["ANSWERS_KEPT"]);
  });

  it("question moved, added or edited", () => {
    expect(card(form(), { field: "question.move", key: "notes", toIndex: 1 }).rows).toEqual([
      { setting: "questionOrder", label: "Question order", before: "Player name, Last team, Notes", after: "Player name, Notes, Last team" },
    ]);
    const made = card(form(),
      { field: "question.add", label: "Shirt size", type: "dropdown", options: ["S", "M"], required: true, scope: "minor" },
      { field: "question.update", key: "team", label: "Current team" });
    expect(made.rows.map((row) => row.label)).toEqual(["Question: Last team", "New question"]);
    expect(made.rows[1].after).toContain("S, M");
  });

  it("question added in the middle, and a change from the log without a place still goes last", () => {
    const add = (toIndex?: number) => card(form(), { field: "question.add", label: "Shirt size", type: "short_text", required: false, scope: "all", ...(toIndex === undefined ? {} : { toIndex }) });
    expect(add(1).rows.at(-1)).toMatchObject({ setting: "questionOrder", after: "Player name, Shirt size, Last team, Notes" });
    expect(add().rows.map((row) => row.setting)).toEqual(["question"]);
    expect(add(3).rows.map((row) => row.setting)).toEqual(["question"]);
  });

  it("dropdown options that read alike but differ are still a change, and the card tells them apart", () => {
    const on = form({ fields: [draft.fields[0], question("size", "Size", { field_type: "dropdown", options: ["A, B", "C"] })] });
    const made = card(on, { field: "question.update", key: "size", options: ["A", "B, C"] });
    expect(made.rows).toHaveLength(1);
    expect(made.rows[0].before).toContain('"A, B", C');
    expect(made.rows[0].after).toContain('A, "B, C"');
  });

  it("open: shows the checklist, and a failed check blocks Apply and says what to fix", () => {
    const ready = statusCard(form({}, { status: "draft" }), "open");
    expect(ready.rows).toEqual([{ setting: "status", label: "Status", before: "Draft", after: "Open for sign-ups" }]);
    expect(ready.checklist.length).toBeGreaterThan(0);
    expect(ready.checklist.every((check) => check.passed)).toBe(true);
    expect(ready.blockers).toEqual([]);

    const unready = statusCard(form({ prices: [], waiver_ids: [UNPUBLISHED] }, { status: "draft" }), "open");
    expect(codes(unready.blockers)).toEqual(["FORM_MISSING_ACTIVE_PRICE", "FORM_WAIVER_UNPUBLISHED"]);
    expect(unready.blockers[0].text).toBe("Add a price, or turn one on.");
  });

  it("open before the open date: says it waits", () => {
    const opensAt = formDateInstant("2027-03-15", "open", ZONE);
    const made = statusCard(form({}, { status: "closed", opensAt }), "open");
    expect(made.rows[0]).toMatchObject({ before: "Closed", after: "Open, waiting for its open date" });
    expect(made.notes[0].text).toContain("March 15, 2027");
  });

  it("dates changed: the first and last day, with the time zone named", () => {
    const made = card(form(), { field: "openDate", value: "2027-03-10" }, { field: "closeDate", value: "2027-04-02" });
    expect(made.rows.map((row) => [row.label, row.before])).toEqual([["Opens", "No date"], ["Last day to sign up", "No date"]]);
    expect(made.notes).toHaveLength(1);
    expect(made.notes[0].text).toMatch(/^While the form is open, families can sign up from .*March 10, 2027.* through .*April 2, 2027.* \(Eastern Time\)\.$/);
  });

  it.each([
    ["not marked closed yet", "open"],
    ["marked closed", "closed"],
  ] as const)("dates changed after the close date has passed, form %s: it stays closed", (_name, status) => {
    const made = card(form({}, { status, closesAt: "2027-02-01T05:00:00.000Z" }), { field: "closeDate", value: "2027-04-02" });
    expect(made.notes.at(-1)).toEqual({ code: "STAYS_CLOSED", text: "The form stays closed. Opening it again is a separate change." });
  });

  it.each(["close", "archive"] as const)("%s: no new sign-ups, and unpaid ones can still pay", (kind) => {
    const made = statusCard(form(), kind);
    expect(made.rows).toEqual([{ setting: "status", label: "Status", before: "Open for sign-ups", after: kind === "close" ? "Closed" : "Archived" }]);
    expect(made.notes[0].text).toBe("Families can no longer sign up. Unpaid sign-ups can still pay.");
  });
});

describe("the request Apply will send", () => {
  it("is for this form at this revision, and leaves every other setting as it is", () => {
    const built = build(form(), { field: "title", value: "Summer camp" });
    expect(built).toMatchObject({ ok: true, rpcRequest: {
      form_id: FORM, expected_revision: 7, title: "Summer camp", slug: draft.slug, description: draft.description, capacity: null, collect_payment: true,
      fields: draft.fields, prices: draft.prices, payment_method_ids: draft.payment_method_ids, waiver_ids: [],
    } });
    // Dates nobody named are not sent, so they cannot move.
    expect(Object.keys((built as { rpcRequest: object }).rpcRequest)).not.toEqual(expect.arrayContaining(["opens_at"]));
    expect(buildChange(form(), parse("close"), context, NOW)).toMatchObject({ ok: true, rpcRequest: { form_id: FORM, expected_revision: 7 } });
  });

  it("stores a picked day as the club's own start and end of day", () => {
    expect(build(form(), { field: "openDate", value: "2027-03-10" }, { field: "closeDate", value: "2027-04-02" })).toMatchObject({
      rpcRequest: { opens_at: "2027-03-10T05:00:00.000Z", closes_at: "2027-04-03T04:00:00.000Z" },
    });
  });

  it("never reuses the key of a question removed on the same card", () => {
    const built = build(form(), { field: "question.remove", key: "team" }, { field: "question.add", label: "Team", type: "short_text", required: false, scope: "all" });
    const fields = (built as { rpcRequest: { fields: { field_key: string }[] } }).rpcRequest.fields.map((field) => field.field_key);
    expect(fields).toHaveLength(3);
    expect(fields).not.toContain("team");
  });
});

describe("refused at preview", () => {
  const refusal = (on: FormDetail, ...set: Set[]) => {
    const built = build(on, ...set);
    return built.ok ? "ok" : built.code;
  };

  it.each<[string, string, FormDetail, Set]>([
    ["a change that changes nothing", "ASSISTANT_NOTHING_TO_CHANGE", form(), { field: "title", value: "Spring camp" }],
    ["an archived form", "FORM_ARCHIVED", form({}, { archived: true }), { field: "title", value: "X" }],
    ["a price on a free form", "FORM_TAKES_NO_PAYMENT", form({ collect_payment: false }), { field: "price.add", label: "New", amountCents: 1_000 }],
    ["a way to pay on a free form", "FORM_TAKES_NO_PAYMENT", form({ collect_payment: false }), { field: "paymentMethods", methodIds: [CASH] }],
    ["a price of another form", "INVALID_PRICE_OPTION", form(), { field: "price.remove", priceId: WAIVER }],
    ["a question that is gone", "QUESTION_NOT_FOUND", form(), { field: "question.remove", key: "gone" }],
    ["removing a question every form needs", "QUESTION_IS_CORE", form(), { field: "question.remove", key: "player_name" }],
    ["making that question optional", "QUESTION_IS_CORE", form(), { field: "question.update", key: "player_name", required: false }],
    ["an unpublished waiver", "INVALID_WAIVER", form(), { field: "waivers", waiverIds: [UNPUBLISHED] }],
    ["a way to pay that is turned off", "INVALID_PAYMENT_METHOD", form(), { field: "paymentMethods", methodIds: [STRIPE, OFF] }],
    ["cash on a paid form with a limit", "CAPPED_FORM_REQUIRES_MANUAL_CAPTURE_METHOD", form({ capacity: 20, payment_method_ids: [STRIPE] }), { field: "paymentMethods", methodIds: [STRIPE, CASH] }],
    ["a link that is not one", "INVALID_FORM_REQUEST", form(), { field: "slug", value: "Not a link!" }],
    ["a close date in the past", "FORM_CLOSE_DATE_PASSED", form(), { field: "closeDate", value: "2027-02-01" }],
    ["an open date after the close date", "FORM_DATES_OUT_OF_ORDER", form({}, { closesAt: "2027-04-03T04:00:00.000Z" }), { field: "openDate", value: "2027-05-01" }],
  ])("%s", (_name, code, on, set) => expect(refusal(on, set)).toBe(code));

  it("opening an open form, or one whose close date has passed; closing one that is not open", () => {
    const code = (on: FormDetail, kind: string) => {
      const built = buildChange(on, parse(kind), context, NOW);
      return built.ok ? "ok" : built.code;
    };
    expect(code(form(), "open")).toBe("ASSISTANT_NOTHING_TO_CHANGE");
    expect(code(form({}, { status: "closed", closesAt: "2027-02-01T05:00:00.000Z" }), "open")).toBe("FORM_CLOSE_DATE_PASSED");
    expect(code(form({}, { status: "draft" }), "close")).toBe("ASSISTANT_NOTHING_TO_CHANGE");
  });
});

describe("the change object", () => {
  const settings = (...set: unknown[]) => ({ version: 1, formId: FORM, kind: "settings", set });

  it.each<[string, unknown]>([
    ["another version", { version: 2, formId: FORM, kind: "open" }],
    ["an unknown key", { version: 1, formId: FORM, kind: "open", clubId: FORM }],
    ["an unknown kind", { version: 1, formId: FORM, kind: "refund" }],
    ["no form", { version: 1, kind: "open" }],
    ["settings with nothing set", settings()],
    ["a setting outside v1", settings({ field: "collect_payment", value: false })],
    ["an unknown key on a setting", settings({ field: "title", value: "A", note: "hi" })],
    ["the same single setting twice", settings({ field: "title", value: "A" }, { field: "title", value: "B" })],
    ["an update that updates nothing", settings({ field: "price.update", priceId: SEASON })],
    ["the same waiver twice", settings({ field: "waivers", waiverIds: [WAIVER, WAIVER] })],
    ["a day that does not exist", settings({ field: "closeDate", value: "2027-02-30" })],
    ["a moment instead of a day", settings({ field: "closeDate", value: "2027-02-20T00:00:00Z" })],
    ["a negative price", settings({ field: "price.add", label: "A", amountCents: -1 })],
    ["text", "open the form"],
    ["nothing", null],
  ])("refuses %s", (_name, input) => expect(parseAssistantChange(input)).toBeNull());

  it("accepts two prices on one card", () => {
    expect(parseAssistantChange(settings({ field: "price.remove", priceId: SEASON }, { field: "price.remove", priceId: SIBLING }))).not.toBeNull();
  });
});
