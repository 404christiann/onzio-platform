import { z } from "zod";

import { FIELD_TYPES, PARTICIPANT_SCOPES } from "@/lib/signups/forms-schema";

// The fixed shape the AI answers in (docs/specs/onzio-assistant-chat.md). It is the same for every club, because
// Anthropic compiles it before the model runs, and every property is required: optional ones and unions are what make
// compiling slow or refused. Actions with the same properties share one branch: with a branch for each action, Claude
// Haiku 5.5 refused the shape as too large. The model names things by the short names of this one request and never works anything
// out itself: amounts, positions and whole lists are made in translate.ts.

const item = z.string().describe("A short name, such as f2.p1, f2.q3, w1 or m1");

const action = z.union([
  z.strictObject({ do: z.enum(["open", "close", "archive"]) }),
  z.strictObject({
    do: z.enum(["title", "link", "first_day", "last_day"]),
    to: z.string().describe("The text. A link: lowercase words joined by hyphens. A day: YYYY-MM-DD, or none to have no such day"),
  }),
  z.strictObject({ do: z.literal("spots"), how: z.enum(["set", "raise_by", "lower_by", "no_limit"]), number: z.int().describe("0 for no_limit") }),
  z.strictObject({
    do: z.enum([
      "price_on", "price_off", "price_remove", "question_required", "question_optional", "question_remove",
      "waiver_add", "waiver_remove", "pay_way_add", "pay_way_remove",
    ]),
    item,
  }),
  z.strictObject({
    do: z.enum(["price_name", "question_label", "question_who", "question_move", "choice_add", "choice_remove"]),
    item,
    to: z.string().describe("The new name or label, the choice, who: all, minor or adult, or the place: start, end, or the question it goes right after"),
  }),
  z.strictObject({
    do: z.literal("price_amount"),
    item,
    how: z.enum(["set", "raise_by", "lower_by", "raise_percent", "lower_percent"]),
    number: z.string().describe("Dollars such as 45.00, or a percentage such as 10"),
  }),
  z.strictObject({ do: z.literal("price_add"), name: z.string(), dollars: z.string().describe("Such as 45.00") }),
  z.strictObject({
    do: z.literal("question_add"),
    label: z.string(),
    type: z.enum(FIELD_TYPES),
    choices: z.array(z.string()).describe("Only for a dropdown, otherwise empty"),
    required: z.boolean(),
    who: z.enum(PARTICIPANT_SCOPES),
    place: z.string().describe("start, end, or the short name of the question it goes right after"),
  }),
  z.strictObject({ do: z.literal("choice_rename"), item, choice: z.string(), to: z.string() }),
  z.strictObject({ do: z.literal("choices_replace"), item, choices: z.array(z.string()) }),
]);

/** What the assistant can't do. The screen has a sentence and a link for each, written by us (C2). */
export const CANNOT_TOPICS = [
  "refund", "families", "waiver_text", "payment_on_off", "club_payment_setup", "new_form", "site_text", "undo", "report",
  "time_of_day", "other_form_setting", "other",
] as const;
export type CannotTopic = (typeof CANNOT_TOPICS)[number];

export const ASK_ABOUT = ["form", "price", "question", "waiver", "pay_way", "day", "value", "meaning"] as const;
export type AskAbout = (typeof ASK_ABOUT)[number];

const answerSchema = z.strictObject({
  answer: z.union([
    z.strictObject({
      kind: z.literal("changes"),
      forms: z.array(z.strictObject({ form: z.string().describe("Such as f2"), actions: z.array(action) })),
    }),
    z.strictObject({
      kind: z.literal("question"),
      about: z.enum(ASK_ABOUT),
      options: z.array(z.string()).describe("Short names only, such as f2, f2.p1 or w1, never a title or a label. Days as YYYY-MM-DD. Empty for value and meaning"),
      text: z.string().describe("One short question, up to 200 characters"),
    }),
    z.strictObject({ kind: z.literal("cannot") }),
  ]),
  cannot_do: z.array(z.strictObject({
    topic: z.enum(CANNOT_TOPICS),
    part: z.string().describe("The part of the request, in a few words"),
  })),
});

export type ChatAnswer = z.infer<typeof answerSchema>;
export type ChatAction = z.infer<typeof action>;

/** The same shape as JSON Schema, for the request. */
export const ANSWER_JSON_SCHEMA = (() => {
  const { $schema: _dialect, ...schema } = z.toJSONSchema(answerSchema, {
    // Anthropic refuses number limits. translate.ts checks the numbers.
    override: ({ jsonSchema }) => {
      delete jsonSchema.minimum;
      delete jsonSchema.maximum;
    },
  });
  return schema as Record<string, unknown>;
})();

/** The model's answer, or null when it is not one. */
export function parseChatAnswer(text: string): ChatAnswer | null {
  try {
    const parsed = answerSchema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
