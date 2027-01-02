import { z } from "zod";

import { isFormDate } from "@/lib/signups/form-dates";
import { FIELD_KEY_PATTERN, FIELD_TYPES, FORM_LIMITS, PARTICIPANT_SCOPES } from "@/lib/signups/forms-schema";

// The change objects of the Onzio assistant (docs/specs/onzio-assistant.md). Made on the server from
// what staff asked for (picker.ts). Strict at every level: an unknown key or field is refused. The club is never
// part of a change; it comes from the request host. Whether a change fits the form is checked in form-change.ts.

export const uuid = z.uuid().transform((value) => value.toLowerCase());
export const text = (max: number) => z.string().trim().min(1).max(max);
export const label = text(FORM_LIMITS.label);
export const amountCents = z.number().int().min(FORM_LIMITS.minAmountCents).max(FORM_LIMITS.maxAmountCents);
export const options = z.array(text(FORM_LIMITS.option)).min(1).max(FORM_LIMITS.options);
export const questionKey = z.string().max(FORM_LIMITS.fieldKey).regex(FIELD_KEY_PATTERN);
export const date = z.string().refine(isFormDate).nullable();
const ids = z.array(uuid).max(FORM_LIMITS.ids).refine((values) => new Set(values).size === values.length);

/** The settings with one plain value, and the parts of a question that can change. Shared with pick-schema.ts. */
export const settingsValue = {
  title: text(FORM_LIMITS.title),
  slug: text(FORM_LIMITS.slug),
  capacity: z.number().int().min(1).max(FORM_LIMITS.maxCapacity).nullable(),
};
export const optionalQuestionParts = {
  label: label.optional(),
  options: options.optional(),
  required: z.boolean().optional(),
  scope: z.enum(PARTICIPANT_SCOPES).optional(),
};

/** An update has to update something. */
const hasChange = (item: object) => Object.values(item).filter((value) => value !== undefined).length > 2;

const settingsChange = z.discriminatedUnion("field", [
  z.strictObject({ field: z.literal("title"), value: settingsValue.title }),
  z.strictObject({ field: z.literal("slug"), value: settingsValue.slug }),
  z.strictObject({ field: z.literal("capacity"), value: settingsValue.capacity }),
  z.strictObject({ field: z.literal("price.add"), label, amountCents }),
  z.strictObject({
    field: z.literal("price.update"),
    priceId: uuid,
    label: label.optional(),
    amountCents: amountCents.optional(),
    active: z.boolean().optional(),
  }).refine(hasChange),
  z.strictObject({ field: z.literal("price.remove"), priceId: uuid }),
  z.strictObject({
    field: z.literal("question.add"),
    label,
    type: z.enum(FIELD_TYPES),
    options: options.optional(),
    required: z.boolean(),
    scope: z.enum(PARTICIPANT_SCOPES),
    /** Its place among the questions. Left out, it goes last; changes logged before there was a choice have none. */
    toIndex: z.number().int().min(0).max(FORM_LIMITS.fields - 1).optional(),
  }),
  z.strictObject({
    field: z.literal("question.update"),
    key: questionKey,
    ...optionalQuestionParts,
  }).refine(hasChange),
  z.strictObject({ field: z.literal("question.remove"), key: questionKey }),
  z.strictObject({ field: z.literal("question.move"), key: questionKey, toIndex: z.number().int().min(0).max(FORM_LIMITS.fields - 1) }),
  z.strictObject({ field: z.literal("waivers"), waiverIds: ids }),
  z.strictObject({ field: z.literal("paymentMethods"), methodIds: ids }),
  z.strictObject({ field: z.literal("openDate"), value: date }),
  z.strictObject({ field: z.literal("closeDate"), value: date }),
]);

export type SettingsChange = z.infer<typeof settingsChange>;

/** Settings with one value: naming one twice on a card would hide the first. */
const SINGLE_VALUE: readonly SettingsChange["field"][] = [
  "title", "slug", "capacity", "waivers", "paymentMethods", "openDate", "closeDate",
];

const head = { version: z.literal(1), formId: uuid };
const changeSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    ...head,
    kind: z.literal("settings"),
    set: z.array(settingsChange).min(1).max(20).refine((items) =>
      SINGLE_VALUE.every((field) => items.filter((item) => item.field === field).length <= 1)),
  }),
  z.strictObject({ ...head, kind: z.literal("open") }),
  z.strictObject({ ...head, kind: z.literal("close") }),
  z.strictObject({ ...head, kind: z.literal("archive") }),
]);

export type AssistantChange = z.infer<typeof changeSchema>;

/** The change in a request body, or null when it is not one. */
export function parseAssistantChange(input: unknown): AssistantChange | null {
  const parsed = changeSchema.safeParse(input);
  return parsed.success ? parsed.data : null;
}
