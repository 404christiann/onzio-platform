import { describe, expect, it } from "vitest";

import { parseAssistantChange } from "@/lib/assistant/change-schema";
import { buildChange } from "@/lib/assistant/form-change";
import {
  addPending,
  choicesFor,
  recheckPending,
  searchOptions,
  settingsChangeFor,
  statusChangeFor,
  type PendingItem,
  type PickerForm,
} from "@/lib/assistant/picker";
import { EMPTY_FORM_DRAFT, type FormDraft, type FormFieldDraft } from "@/lib/signups/forms-schema";

const FORM = "11111111-1111-4111-8111-111111111111";
const PRICE = "22222222-2222-4222-8222-222222222222";
const question = (key: string, label: string): FormFieldDraft => ({
  field_key: key, label, field_type: "short_text", options: [], required: false, is_core: false, participant_scope: "all",
});

function data(draft: Partial<FormDraft> = {}, form: Partial<PickerForm["form"]> = {}): PickerForm {
  return {
    form: {
      id: FORM, revision: 3, status: "draft", archived: false, closedAt: null, opensAt: null, closesAt: null,
      availability: "draft", closeDatePassed: false, referencedPriceIds: [],
      draft: {
        ...EMPTY_FORM_DRAFT, title: "Spring", slug: "spring", payment_method_ids: [],
        fields: [...EMPTY_FORM_DRAFT.fields, question("size", "Shirt size"), question("school", "School")],
        ...draft,
      },
      ...form,
    },
    paymentMethods: [],
    waivers: [],
    timeZone: "America/New_York",
  };
}

const build = (input: PickerForm, pending: PendingItem[]) => {
  const change = parseAssistantChange(settingsChangeFor(input, pending));
  if (!change) throw new Error("the picker made a change the server refuses to read");
  const built = buildChange(input.form, change, { methods: [], waivers: [], spotsTaken: 0, timeZone: input.timeZone });
  if (!built.ok || !("fields" in built.rpcRequest)) throw new Error("not built");
  return built.rpcRequest;
};
const unavailable = (input: PickerForm, id: string, pending: PendingItem[] = []) =>
  choicesFor(input, pending).find((choice) => choice.id === id)?.unavailable;

describe("choices", () => {
  it("offers Open or Close to fit the form", () => {
    const ids = (input: PickerForm) => choicesFor(input, []).map((choice) => choice.id);
    expect(ids(data())).toContain("open");
    expect(ids(data())).not.toContain("close");
    for (const availability of ["open", "scheduled"] as const) {
      expect(ids(data({}, { availability }))).toContain("close");
      expect(ids(data({}, { availability }))).not.toContain("open");
    }
    expect(unavailable(data({}, { closeDatePassed: true }), "open")).toMatch(/last day/);
  });

  it("keeps price changes off a free form, and says where to turn payment on", () => {
    for (const id of ["price.add", "price.update", "price.remove", "paymentMethods"]) expect(unavailable(data(), id)).toMatch(/form builder/);
    expect(unavailable(data({ collect_payment: true }), "price.add")).toBeUndefined();
  });

  it("does not mix opening, closing or archiving with other changes", () => {
    const pending: PendingItem[] = [{ field: "title", value: "New" }];
    for (const id of ["open", "archive"]) {
      expect(unavailable(data(), id)).toBeUndefined();
      expect(unavailable(data(), id, pending)).toBeTruthy();
    }
  });

  it("will not remove the questions every form needs", () => {
    expect(unavailable(data({ fields: EMPTY_FORM_DRAFT.fields }), "question.remove")).toBeTruthy();
    expect(unavailable(data(), "question.remove")).toBeUndefined();
  });
});

describe("search", () => {
  it("matches the start of any word, in any order", () => {
    const find = (text: string) => searchOptions(choicesFor(data(), []), text).map((choice) => choice.id);
    expect(find("deadline")).toEqual(["closeDate"]);
    expect(find("quest mov")).toEqual(["question.move"]);
    expect(find("")).toHaveLength(choicesFor(data(), []).length);
    expect(find("zzz")).toEqual([]);
  });
});

describe("the change object", () => {
  it("replaces an earlier pick about the same thing, and keeps every new one", () => {
    let pending: PendingItem[] = [];
    for (const item of [
      { field: "title", value: "One" },
      { field: "title", value: "Two" },
      { field: "price.update", priceId: PRICE, amountCents: 100 },
      { field: "price.remove", priceId: PRICE },
      { field: "question.add", label: "A", type: "short_text", required: false, scope: "all" },
      { field: "question.add", label: "B", type: "short_text", required: false, scope: "all" },
      { field: "question.move", key: "size", after: null },
      { field: "question.remove", key: "size" },
    ] satisfies PendingItem[]) pending = addPending(pending, item);
    expect(pending.map((item) => item.field)).toEqual(["title", "price.remove", "question.add", "question.add", "question.remove"]);
    expect(pending[0]).toMatchObject({ value: "Two" });
  });

  it("puts a moved question where staff asked, whatever order they picked things in", () => {
    const keys = build(data(), [
      { field: "question.remove", key: "size" },
      { field: "question.move", key: "school", after: "participant_name" },
      { field: "question.add", label: "Allergies", type: "short_text", required: false, scope: "all" },
    ]).fields.map((field) => field.field_key);
    expect(keys).toEqual(["participant_name", "school", "contact_email", "allergies"]);
  });

  it("puts new questions where they belong, two after the same one in the order they were picked", () => {
    const add = (label: string, after?: string | null): PendingItem =>
      ({ field: "question.add", label, type: "short_text", required: false, scope: "all", ...(after === undefined ? {} : { after }) });
    const keys = (...pending: PendingItem[]) => build(data(), pending).fields.map((field) => field.field_key);
    expect(keys(add("One", "size"), add("Two", "size"), add("Last"), add("Top", null)))
      .toEqual(["top", "participant_name", "contact_email", "size", "one", "two", "school", "last"]);
    expect(keys(add("One", "size"), { field: "question.remove", key: "size" }, { field: "question.move", key: "school", after: null }))
      .toEqual(["school", "participant_name", "contact_email", "one"]);
    const gone = data({ fields: data().form.draft.fields.filter((field) => field.field_key !== "size") });
    expect(recheckPending(data(), gone, [add("One", "size"), add("Top", null), add("Last")]))
      .toMatchObject({ kept: [{ label: "Top" }, { label: "Last" }], dropped: ["New question after Shirt size: One: the question it was going after is gone."] });
  });

  it("keeps what someone else attached since, for waivers and ways to pay", () => {
    const now = data({ waiver_ids: ["theirs", "old"], payment_method_ids: ["theirs"], collect_payment: true });
    expect(settingsChangeFor(now, [
      { field: "waivers", add: ["mine"], remove: ["old"] },
      { field: "paymentMethods", add: ["mine", "theirs"], remove: [] },
    ])).toMatchObject({ set: [{ waiverIds: ["theirs", "mine"] }, { methodIds: ["theirs", "mine"] }] });
  });

  it("works a move out on the order the form has now", () => {
    const now = data({ fields: [question("new", "New"), ...data().form.draft.fields] });
    expect(build(now, [{ field: "question.move", key: "school", after: "participant_name" }]).fields.map((field) => field.field_key))
      .toEqual(["new", "participant_name", "school", "contact_email", "size"]);
  });

  it("moves to the top, and after the last question", () => {
    const order = (item: PendingItem) => build(data(), [item]).fields.map((field) => field.field_key);
    expect(order({ field: "question.move", key: "school", after: null })[0]).toBe("school");
    expect(order({ field: "question.move", key: "participant_name", after: "school" }).at(-1)).toBe("participant_name");
  });

  it("opens, closes and archives on a card of its own", () => {
    for (const kind of ["open", "close", "archive"] as const) {
      expect(parseAssistantChange(statusChangeFor(data(), kind))).toEqual({ version: 1, formId: FORM, kind });
    }
  });
});

describe("picks on a form that changed since", () => {
  const dropdown = (options: string[]): FormFieldDraft => ({ ...question("size", "Shirt size"), field_type: "dropdown", options });
  const check = (now: PickerForm, item: PendingItem) => recheckPending(data(), now, [{ field: "title", value: "New" }, item]);

  it("drops a pick whose question or price is gone, says so, and keeps the rest", () => {
    const now = data({ fields: EMPTY_FORM_DRAFT.fields });
    for (const item of [
      { field: "question.remove", key: "size" },
      { field: "question.update", key: "size", required: true },
      { field: "question.move", key: "contact_email", after: "size" },
      { field: "price.update", priceId: PRICE, amountCents: 5 },
    ] satisfies PendingItem[]) {
      const { kept, dropped } = check(now, item);
      expect(kept).toEqual([{ field: "title", value: "New" }]);
      expect(dropped).toHaveLength(1);
    }
  });

  it("drops new choices when the question's choices changed after staff saw them", () => {
    const item: PendingItem = { field: "question.update", key: "size", options: ["S", "M", "L"], optionsSeen: ["S", "M"] };
    expect(check(data({ fields: [dropdown(["S", "M"])] }), item).dropped).toEqual([]);
    expect(check(data({ fields: [dropdown(["S", "M", "XL"])] }), item).dropped).toEqual(["Change question: Shirt size: its choices are different now."]);
  });

  it("never sends what staff saw, only what they want", () => {
    const now = data({ fields: [dropdown(["S", "M"])] });
    const change = settingsChangeFor(now, [{ field: "question.update", key: "size", options: ["S"], optionsSeen: ["S", "M"] }]);
    expect(parseAssistantChange(change)).toEqual(change);
  });
});
