import { z } from "zod";

import { isFormDate } from "@/lib/signups/form-dates";
import { FIELD_KEY_PATTERN, FIELD_TYPES, FORM_LIMITS, PARTICIPANT_SCOPES } from "@/lib/signups/forms-schema";

// The change objects of the Onzio assistant (docs/specs/onzio-assistant.md). The picker sends these in v1, and the AI
// of Plan 3 must send the same ones. Strict at every level: an unknown key or field is refused. The club is never
// part of a change; it comes from the request host. Whether a change fits the form is checked in form-change.ts.

const uuid = z.uuid().transform((value) => value.toLowerCase());
const text = (max: number) => z.string().trim().min(1).max(max);
const label = text(FORM_LIMITS.label);
const amountCents = z.number().int().min(FORM_LIMITS.minAmountCents).max(FORM_LIMITS.maxAmountCents);
const options = z.array(text(FORM_LIMITS.option)).min(1).max(FORM_LIMITS.options);
const questionKey = z.string().max(FORM_LIMITS.fieldKey).regex(FIELD_KEY_PATTERN);
const date = z.string().refine(isFormDate).nullable();
const ids = z.array(uuid).max(FORM_LIMITS.ids).refine((values) => new Set(values).size === values.length);

/** An update has to update something. */
const hasChange = (item: object) => Object.values(item).filter((value) => value !== undefined).length > 2;

const settingsChange = z.discriminatedUnion("field", [
  z.strictObject({ field: z.literal("title"), value: text(FORM_LIMITS.title) }),
  z.strictObject({ field: z.literal("slug"), value: text(FORM_LIMITS.slug) }),
  z.strictObject({ field: z.literal("capacity"), value: z.number().int().min(1).max(FORM_LIMITS.maxCapacity).nullable() }),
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
    label: label.optional(),
    options: options.optional(),
    required: z.boolean().optional(),
    scope: z.enum(PARTICIPANT_SCOPES).optional(),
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
