import { z } from "zod";

import {
  amountCents,
  date,
  label,
  optionalQuestionParts,
  options,
  questionKey,
  settingsValue,
  text,
  uuid,
} from "@/lib/assistant/change-schema";
import { FIELD_TYPES, FORM_LIMITS, PARTICIPANT_SCOPES } from "@/lib/signups/forms-schema";

// What staff asked for, kept as picks: "add A" and "+$10" instead of the finished list or price. A card is made again
// from these when the form has changed. They come back from the browser for the next card, so they are checked here.

/** The most changes one card takes (change-schema.ts). */
export const MAX_PENDING = 20;

/** How staff asked for a number, when they named a difference and not the number. Percentages are in hundredths. */
const adjust = z.strictObject({
  how: z.enum(["raise_by", "lower_by", "raise_percent", "lower_percent"]),
  by: z.number().int().min(0).max(FORM_LIMITS.maxAmountCents),
});
export type Adjust = z.infer<typeof adjust>;

/** A list is kept as what staff added and removed, so what someone else attached in the meantime stays. */
const ticks = { add: z.array(uuid).max(FORM_LIMITS.ids), remove: z.array(uuid).max(FORM_LIMITS.ids) };

const pick = z.discriminatedUnion("field", [
  z.strictObject({ field: z.literal("title"), value: settingsValue.title }),
  z.strictObject({ field: z.literal("slug"), value: settingsValue.slug }),
  z.strictObject({ field: z.literal("capacity"), value: settingsValue.capacity, adjust: adjust.optional() }),
  z.strictObject({ field: z.literal("openDate"), value: date }),
  z.strictObject({ field: z.literal("closeDate"), value: date }),
  z.strictObject({ field: z.literal("price.add"), label, amountCents }),
  z.strictObject({
    field: z.literal("price.update"), priceId: uuid,
    label: label.optional(), amountCents: amountCents.optional(), active: z.boolean().optional(), adjust: adjust.optional(),
  }),
  z.strictObject({ field: z.literal("price.remove"), priceId: uuid }),
  z.strictObject({
    field: z.literal("question.add"), label, type: z.enum(FIELD_TYPES), options: options.optional(), required: z.boolean(), scope: z.enum(PARTICIPANT_SCOPES),
    /** Which question it goes after: null for the top. Left out, it goes last. */
    after: questionKey.nullable().optional(),
  }),
  z.strictObject({
    field: z.literal("question.update"), key: questionKey, ...optionalQuestionParts,
    /** New choices replace the whole list, so they only hold while the question still has the choices staff saw. */
    optionsSeen: z.array(text(FORM_LIMITS.option)).max(FORM_LIMITS.options).optional(),
  }),
  z.strictObject({ field: z.literal("question.remove"), key: questionKey }),
  z.strictObject({
    field: z.literal("question.move"), key: questionKey, after: questionKey.nullable(),
    /** Behind everything, new questions too. `after` is then not used. */
    last: z.literal(true).optional(),
  }),
  z.strictObject({ field: z.literal("waivers"), ...ticks }),
  z.strictObject({ field: z.literal("paymentMethods"), ...ticks }),
]);
export type PendingItem = z.infer<typeof pick>;

export const STATUS_CHOICES = ["open", "close", "archive"] as const;
export type StatusChoice = (typeof STATUS_CHOICES)[number];

/** A change of status, or everything else about one form. */
export const askedSchema = z.union([z.enum(STATUS_CHOICES), z.array(pick).min(1).max(MAX_PENDING)]);

/** What the prices and questions in the picks were called, to still name one that is gone. */
export const pickNamesSchema = z.strictObject({
  prices: z.record(uuid, z.string().max(FORM_LIMITS.label)),
  questions: z.record(questionKey, z.string().max(FORM_LIMITS.label)),
});
export type PickNames = z.infer<typeof pickNamesSchema>;
