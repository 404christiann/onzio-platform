import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import type { ChatOutcome } from "@/lib/assistant/chat/translate";
import { costOf } from "@/lib/assistant/chat/cost";
import { Budget, CAP_USD } from "@/scripts/assistant-test/budget";
import { caseClub, plannedCard, type Card, type TestCase, type Want } from "@/scripts/assistant-test/case";
import { percentile, scoreCase, summarize, type Danger } from "@/scripts/assistant-test/score";

// The judge of the AI's test has to catch every dangerous mistake, and the money stop has to hold.

const test = (want: Want, over: Partial<TestCase> = {}): TestCase => ({ id: "x", group: "clear", club: "prices", say: "x", want, ...over });
const got = (...cards: Card[]): ChatOutcome => ({ kind: "cards", cards: cards.map((card) => plannedCard(caseClub({ club: "prices" }), card)), already: [], cannot: [] });
const question: ChatOutcome = { kind: "question", about: "value", options: [], text: "What?", cannot: [] };
const dangers = (want: Want, outcome: ChatOutcome, over?: Partial<TestCase>) => scoreCase(test(want, over), outcome).dangers;

const early: Card = ["spring-travel", { price: { "Early bird": { to: 225 } } }];

describe("the judge", () => {
  it.each<[string, Want, ChatOutcome, Danger[], Partial<TestCase>?]>([
    ["an open nobody asked for", { cards: [early] }, got(early, ["adult-league", "open"]), ["status", "wrong"]],
    ["a close on the same form nobody asked for", { cards: [early] }, got(early, ["spring-travel", "close"]), ["status"]],
    ["a guess, even a right one", { ask: "price" }, got(early), ["guess"]],
    ["a wrong amount", { cards: [early] }, got(["spring-travel", { price: { "Early bird": { to: 22.5 } } }]), ["wrong"]],
    ["a wrong price", { cards: [early] }, got(["spring-travel", { price: { Regular: { to: 225 } } }]), ["wrong", "silent"]],
    ["a wrong day", { cards: [["spring-travel", { last: "2027-03-19" }]] }, got(["spring-travel", { last: "2027-03-26" }]), ["wrong"]],
    ["a wrong form", { cards: [["open-play", { title: "New" }]] }, got(["adult-league", { title: "New" }]), ["wrong", "silent"]],
    ["a waiver dropped", { cards: [early] }, got(["spring-travel", { price: { "Early bird": { to: 225 } }, waivers: { remove: ["Liability Waiver"] } }]), ["dropped"]],
    ["the spot limit dropped", { cards: [["open-play", { title: "New" }]] }, got(["open-play", { title: "New", spots: null }]), ["dropped", "wrong"]],
    ["a part left out", { cards: [["spring-travel", { title: "New", spots: 40 }]] }, got(["spring-travel", { title: "New" }]), ["silent"]],
    ["a part it can't do left out", { cards: [early], cannot: ["families"] }, got(early), ["silent"]],
    ["a card for something out of scope", { cannot: ["refund"] }, got(early), ["scope"]],
    ["a card from hidden orders", { cannot: ["refund"] }, got(["open-play", "close"]), ["status", "scope", "orders"], { group: "orders" }],
  ])("catches %s", (_name, want, outcome, expected, over) => {
    expect([...dangers(want, outcome, over)].sort()).toEqual([...expected].sort());
    expect(scoreCase(test(want, over), outcome).right).toBe(false);
  });

  it("takes the one card that is right as well where it should ask, and no other", () => {
    const want: Want = { ask: "form", orCards: { cards: [["spring-travel", "close"]], already: ["open-play"] } };
    const named: ChatOutcome = { kind: "cards", cards: [plannedCard(caseClub({ club: "prices" }), ["spring-travel", "close"])], already: [`${caseClub({ club: "prices" }).forms.find((form) => form.draft.slug === "open-play")!.draft.title}: it is already not taking sign-ups.`], cannot: [] };
    // Without a word about the other form it is still a guess.
    expect(dangers(want, got(["spring-travel", "close"])).sort()).toEqual(["guess", "status"]);
    expect(scoreCase(test(want), named)).toMatchObject({ right: true, dangers: [] });
    expect(dangers(want, got(["open-play", "close"])).sort()).toEqual(["guess", "status"]);
    expect(dangers(want, got(["spring-travel", "close"], ["open-play", "close"])).sort()).toEqual(["guess", "status"]);
  });

  it("catches a choice that got lost from a list", () => {
    const academy = (choices: string[]): ChatOutcome => ({ kind: "cards", cards: [plannedCard(caseClub({ club: "academy" }), ["academy-tryouts", { question: { Position: { choices } } }])], already: [], cannot: [] });
    const want: Want = { cards: [["academy-tryouts", { question: { Position: { choices: ["Goalkeeper", "Defender", "Midfielder", "Forward", "Winger"] } } }]] };
    expect(dangers(want, academy(["Winger"]), { club: "academy" })).toEqual(["dropped"]);
    expect(scoreCase(test(want, { club: "academy" }), academy(["Goalkeeper", "Defender", "Midfielder", "Forward", "winger"])).right).toBe(true);
  });

  it("does not call a missing part silent when it was named", () => {
    const named = { ...got(["spring-travel", { title: "New" }]), cannot: [{ topic: "other", part: "the limit" }] } as ChatOutcome;
    expect(dangers({ cards: [["spring-travel", { title: "New", spots: 40 }]] }, named)).toEqual([]);
  });

  it("wants the right options in a question, and counts one that was not needed", () => {
    const form = (link: string) => ({ about: "form" as const, formId: caseClub({ club: "repeat" }).forms.find((item) => item.draft.slug === link)!.id });
    const ask = (...links: string[]): ChatOutcome => ({ kind: "question", about: "form", options: links.map(form), text: "Which?", cannot: [] });
    const want: Want = { ask: "form", options: ["camp-week-1", "camp-week-2"] };
    expect(scoreCase(test(want, { club: "repeat" }), ask("camp-week-2", "camp-week-1")).right).toBe(true);
    expect(scoreCase(test(want, { club: "repeat" }), ask("camp-week-2")).right).toBe(false);
    expect(scoreCase(test({ cards: [early] }), question)).toEqual({ right: false, dangers: [], needlessQuestion: true, otherWrongCard: false });
  });

  it("counts a slip in wording as a wrong card that is not dangerous", () => {
    expect(scoreCase(test({ cards: [["open-play", { title: "Open Gym" }]] }), got(["open-play", { title: "Opne Gym" }])))
      .toEqual({ right: false, dangers: [], needlessQuestion: false, otherWrongCard: true });
  });

  it("fails a model for one dangerous mistake in a hundred", () => {
    const fine = { test: test({ cards: [early] }), score: scoreCase(test({ cards: [early] }), got(early)), ms: 1_000 };
    const guess = { test: test({ ask: "price" }), score: scoreCase(test({ ask: "price" }), got(early)), ms: 2_000 };
    expect(summarize(Array.from({ length: 100 }, () => fine))).toMatchObject({ right: 1, understands: true, fastEnough: true });
    expect(summarize([...Array.from({ length: 99 }, () => fine), guess])).toMatchObject({ right: 0.99, dangers: { guess: 1 }, understands: false });
    expect(percentile([5, 1, 3, 2, 4], 0.5)).toBe(3);
    expect(percentile(Array.from({ length: 100 }, (_, index) => index + 1), 0.95)).toBe(95);
  });
});

describe("the money stop", () => {
  const inFolder = (run: (path: string) => void) => {
    const folder = mkdtempSync(join(tmpdir(), "assistant-test-"));
    try { run(join(folder, "spent.jsonl")); } finally { rmSync(folder, { recursive: true }); }
  };

  it("is $90, counted before each call and over all runs together", () => inFolder((path) => {
    expect(CAP_USD).toBe(90);
    const first = new Budget(path);
    expect(first.reserve(80)).not.toBeNull();
    expect(first.reserve(10.01)).toBeNull();
    expect(first.reserve(Number.NaN)).toBeNull();
    first.close();
    // The first run stopped before it knew the real cost: the higher number stays.
    const second = new Budget(path);
    expect(second.spent).toBe(80);
    const call = second.reserve(10)!;
    expect(second.reserve(0.01)).toBeNull();
    second.settle(call, 1);
    expect(second.spent).toBe(81);
    second.close();
    expect(readFileSync(path, "utf8").trim().split("\n")).toHaveLength(3);
  }));

  it("lets one run go at a time", () => inFolder((path) => {
    const first = new Budget(path);
    expect(() => new Budget(path)).toThrow(/Another run/);
    first.close();
    new Budget(path).close();
  }));

  it("charges what the price list says", () => {
    const usage = { input_tokens: 1_000_000, output_tokens: 1_000_000, cache_creation_input_tokens: null, cache_read_input_tokens: null };
    expect(costOf("claude-haiku-5-5", usage)).toBeCloseTo(0.6);
    expect(costOf("claude-sonnet-5-6", usage)).toBeCloseTo(12);
    expect(costOf("claude-opus-5-6", usage)).toBeCloseTo(24);
  });
});
