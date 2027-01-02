import type Anthropic from "@anthropic-ai/sdk";

import { CHAT_MODELS, MAX_ANSWER_TOKENS, type ChatModelConfig } from "@/lib/assistant/chat/model";

// What a call to the AI costs, in US dollars. The chat's limits and the test's ceiling both count with this.

type Model = ChatModelConfig["model"];
/** Dollars for a million tokens, from Anthropic's price list on January 2, 2027. */
const PRICES: Record<Model, { in: number; out: number }> = {
  [CHAT_MODELS.haiku]: { in: 0.1, out: 0.5 },
  [CHAT_MODELS.sonnet]: { in: 2, out: 10 },
  [CHAT_MODELS.opus]: { in: 4, out: 20 },
};

export function costOf(model: Model, usage: Pick<Anthropic.Usage, "input_tokens" | "output_tokens" | "cache_creation_input_tokens" | "cache_read_input_tokens">): number {
  // Nothing is cached today. If that changes, cached tokens count in full here, and double when they are written.
  const input = usage.input_tokens + 2 * (usage.cache_creation_input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0);
  return (input * PRICES[model].in + usage.output_tokens * PRICES[model].out) / 1_000_000;
}

/**
 * The most one call can cost. Text like ours is over 3 bytes a token, so 2 is on the safe side. Bytes and not characters,
 * because an emoji or a letter outside English can be more than one token.
 */
export function mostOf(model: Model, body: unknown): number {
  return costOf(model, {
    input_tokens: Math.ceil(Buffer.byteLength(JSON.stringify(body)) / 2), output_tokens: MAX_ANSWER_TOKENS, cache_creation_input_tokens: 0, cache_read_input_tokens: 0,
  });
}
