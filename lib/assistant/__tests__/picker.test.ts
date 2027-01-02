import { describe, expect, it } from "vitest";

import { parseAssistantChange } from "@/lib/assistant/change-schema";
import { buildChange } from "@/lib/assistant/form-change";
import {
  addPending,
  choicesFor,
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
