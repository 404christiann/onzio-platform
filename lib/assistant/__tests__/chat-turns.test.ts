import { describe, expect, it } from "vitest";

import { turnsSoFar, type CardPhase, type ChatCardState, type Exchange } from "@/components/admin/signups/assistant/useAssistantChat";
import { chatReply, type ShownCard } from "@/lib/assistant/chat-reply";

// What the screen sends back with the next message.

const shown = (actionId: string | null, reason: string | null = null): ShownCard =>
  ({ actionId, formId: "form", title: "Camp", asked: "open", names: { prices: {}, questions: {} }, card: null, reason, dropped: [] });
const card = (actionId: string | null, phase: CardPhase, note: string | null = null): ChatCardState => ({ shown: shown(actionId, actionId ? null : "No price"), phase, note });
const exchange = (words: string, over: Partial<Exchange> = {}): Exchange => ({
  id: words, said: { text: words }, words, state: "answered", reply: chatReply({ kind: "card", text: "Here" }), problem: null, cards: [], toCome: [], next: null, notDone: [], ...over,
});

describe("the conversation the next message goes with", () => {
  it("keeps every card, and only the words since the last one that is over", () => {
    const turns = turnsSoFar([
      exchange("first", { cards: [card("a", "applied")] }),
      exchange("which", { reply: chatReply({ kind: "question", text: "Which form?" }) }),
      exchange("camp", { cards: [card("b", "skipped")] }),
      exchange("again", { cards: [card("c", "ready")] }),
    ]);
    expect(turns).toEqual([
      { from: "card", actionId: "a" }, { from: "card", actionId: "b", skipped: true }, { from: "staff", text: "again" }, { from: "card", actionId: "c" },
    ]);
  });

  it("sends what came back as a question, a tapped answer and the cards still to come", () => {
    const picked = { about: "form", formId: "form" } as const;
    const { formId, asked, names, title } = shown(null);
    expect(turnsSoFar([
      exchange("which", { reply: chatReply({ kind: "question", text: "Which form?" }) }),
      exchange("Camp", { said: { picked }, cards: [card("a", "ready")], toCome: [{ formId, asked, names, title, text: ["Open"] }] }),
    ])).toEqual([
      { from: "staff", text: "which" }, { from: "onzio", text: "Which form?" }, { from: "staff", picked }, { from: "card", actionId: "a" },
      { from: "card", formId, asked, names, outcome: "to_come" },
    ]);
  });

  it("leaves out replaced cards and messages that failed or are on their way", () => {
    expect(turnsSoFar([
      exchange("old", { cards: [card("a", "replaced")] }),
      exchange("sam@example.com", { state: "failed", reply: null }),
      exchange("now", { state: "thinking", reply: null }),
    ])).toEqual([{ from: "staff", text: "old" }]);
  });

  it("tells why a card could not be applied, whether it never could or can't any more", () => {
    expect(turnsSoFar([exchange("x", { cards: [card(null, "ready"), card("b", "stuck", "Archived")] })]).slice(1)).toMatchObject([
      { outcome: "blocked", reason: "No price" }, { outcome: "blocked", reason: "Archived" },
    ]);
  });
});
