import Anthropic from "@anthropic-ai/sdk";

import { ANSWER_JSON_SCHEMA, parseChatAnswer, type ChatAnswer } from "@/lib/assistant/chat/answer-shape";
import { nameEverything, requestText, type ChatRequest, type Names } from "@/lib/assistant/chat/club-data";
import { INSTRUCTIONS } from "@/lib/assistant/chat/instructions";

// The one call to the AI, for the server only. Staff's words are in the request, so nothing here logs, and a failure
// comes back as a code: the SDK's own errors can quote what was sent.

export const CHAT_MODELS = {
  haiku: "claude-haiku-5-5",
  sonnet: "claude-sonnet-5-6",
  opus: "claude-opus-5-6",
} as const;

/** How hard the model thinks before it answers. Only Haiku can leave thinking out. */
export type Thinking = "off" | "low" | "medium" | "high";
export type ChatModelConfig = { model: (typeof CHAT_MODELS)[keyof typeof CHAT_MODELS]; thinking: Thinking };

/** What the test chose (scripts/assistant-test/README.md). Its scores hold for this model at this setting only. */
export const CHAT_CONFIG: ChatModelConfig = { model: CHAT_MODELS.sonnet, thinking: "low" };
/**
 * For a connection that hangs, not for a slow answer. The slowest of 320 answers took 2.6 seconds, and the longest one
 * allowed would take about 17.
 */
export const CUT_OFF_MS = 20_000;

/** The longest answer, thinking included: what stops a runaway answer from costing more. */
export const MAX_ANSWER_TOKENS = 2_000;

export function modelRequest(request: ChatRequest, { model, thinking }: ChatModelConfig): { body: Anthropic.MessageCreateParamsNonStreaming; names: Names } {
  const names = nameEverything(request.club);
  return {
    names,
    body: {
      model,
      max_tokens: MAX_ANSWER_TOKENS,
      system: INSTRUCTIONS,
      messages: [{ role: "user", content: requestText(request, names) }],
      thinking: { type: thinking === "off" ? "disabled" : "adaptive" },
      output_config: {
        ...(thinking === "off" ? {} : { effort: thinking }),
        format: { type: "json_schema", schema: ANSWER_JSON_SCHEMA },
      },
    },
  };
}

export type ModelFailure =
  /** Anthropic turned the request away at once because it is busy. */
  | "busy"
  | "key_refused"
  /** The spend limit or the credits are used up. */
  | "out_of_money"
  | "no_answer"
  | "request_refused";

export type ModelResult =
  | { ok: true; answer: ChatAnswer; names: Names; usage: Anthropic.Usage }
  /** It answered, and the answer can't be used. */
  | { ok: false; reason: "cut_off" | "declined" | "not_the_shape"; usage: Anthropic.Usage }
  | { ok: false; reason: ModelFailure; status: number | null };

const MONEY = /credit balance|spend limit|usage limits/i;

function failure(error: unknown): { ok: false; reason: ModelFailure; status: number | null } {
  if (!(error instanceof Anthropic.APIError) || error.status === undefined) return { ok: false, reason: "no_answer", status: null };
  const { status } = error;
  const reason = ((): ModelFailure => {
    // Anthropic has no code of its own for this, so its sentence decides. The sentence itself goes nowhere.
    if (MONEY.test(error.message)) return "out_of_money";
    if (status === 401 || status === 403) return "key_refused";
    if (status === 429 || status === 529) return "busy";
    return status >= 500 ? "no_answer" : "request_refused";
  })();
  return { ok: false, reason, status };
}

/**
 * The connection to Anthropic, or null when this server has no key. Its own log is off, because at some settings it
 * writes what was sent.
 */
export function chatClient(): Pick<Anthropic, "messages"> | null {
  const apiKey = process.env.ANTHROPIC_API_KEY?.trim();
  return apiKey ? new Anthropic({ apiKey, authToken: null, logLevel: "off" }) : null;
}

/** Asks once. Trying again is for the caller to decide, so that time and cost are counted for each call. */
export async function askModel(
  client: Pick<Anthropic, "messages">,
  request: ChatRequest,
  config: ChatModelConfig,
  options: { timeoutMs: number },
): Promise<ModelResult> {
  const { body, names } = modelRequest(request, config);
  let message: Anthropic.Message;
  try {
    message = await client.messages.create(body, { maxRetries: 0, timeout: options.timeoutMs });
  } catch (error) {
    return failure(error);
  }
  const { usage } = message;
  if (message.stop_reason === "max_tokens") return { ok: false, reason: "cut_off", usage };
  if (message.stop_reason === "refusal") return { ok: false, reason: "declined", usage };
  const text = message.content.findLast((part) => part.type === "text")?.text;
  const answer = message.stop_reason === "end_turn" && text !== undefined ? parseChatAnswer(text) : null;
  return answer ? { ok: true, answer, names, usage } : { ok: false, reason: "not_the_shape", usage };
}
