import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";

import { translateAnswer, type ChatOutcome } from "@/lib/assistant/chat/translate";
import type { ChatAnswer } from "@/lib/assistant/chat/answer-shape";
import { nameEverything, pickAsActions } from "@/lib/assistant/chat/club-data";
import { CHAT_CONFIG, modelRequest } from "@/lib/assistant/chat/model";
import { parseAssistantChange } from "@/lib/assistant/change-schema";
import { buildChange } from "@/lib/assistant/form-change";
import { settingsChangeFor } from "@/lib/assistant/picker";
import { caseClub, caseNow, caseRequest, plannedCard, type TestCase } from "@/scripts/assistant-test/case";
import { CASES } from "@/scripts/assistant-test/cases";
import { scoreCase } from "@/scripts/assistant-test/score";

// The test set itself (scripts/assistant-test): every expected card is one the form builder's rules accept, and an
// answer that says exactly that scores as right. No AI is called.

const ALL = [...CASES.practice, ...CASES.kept];

/** The answer a perfect model would give. */
function perfectAnswer(test: TestCase): ChatAnswer {
  const club = caseClub(test);
  const names = nameEverything(club);
  const { want } = test;
  const cannot_do = ("cannot" in want ? want.cannot ?? [] : []).map((topic) => ({ topic, part: "that" }));
  const shortName = (fits: (id: string) => boolean, all: ReadonlyMap<string, { id: string }>) => [...all].find(([, item]) => fits(item.id))![0];
  if ("ask" in want) {
    const about = [want.ask].flat()[0];
    const options = (want.options ?? []).map((option) => {
      const [link, name] = option.split("/");
      if (about === "day") return option;
      if (about === "waiver") return [...names.waivers].find(([, waiver]) => waiver.title === option)![0];
      const [form, named] = [...names.forms].find(([, candidate]) => candidate.form.draft.slug === link)!;
      return about === "form" ? form : [...named.prices].find(([, price]) => price.label === name)![0];
    });
    return { answer: { kind: "question", about, options, text: "Which one?" }, cannot_do };
  }
  if ("cards" in want || "nothing" in want) {
    const cards = "cards" in want ? want.cards.map((card) => plannedCard(club, card)) : [];
    return {
      answer: {
        kind: "changes",
        forms: cards.map(({ formId, asked }) => {
          const form = [...names.forms].find(([, { form: candidate }]) => candidate.id === formId)!;
          expect(shortName((id) => id === formId, new Map([...names.forms].map(([name, item]) => [name, item.form])))).toBe(form[0]);
          return { form: form[0], actions: typeof asked === "string" ? [{ do: asked }] : asked.flatMap((item) => pickAsActions(item, form[1], names)) };
        }),
      },
      cannot_do,
    };
  }
  return { answer: { kind: "cannot" }, cannot_do };
}

const outcomeFor = (test: TestCase, answer: ChatAnswer): ChatOutcome => {
  const club = caseClub(test);
  return translateAnswer(answer, nameEverything(club), club);
};

describe("the scores", () => {
  it("belong to exactly what was sent for the kept-aside cases", () => {
    const bodies = CASES.kept.map((test) => modelRequest(caseRequest(test), CHAT_CONFIG).body);
    expect(
      createHash("sha256").update(JSON.stringify(bodies)).digest("hex"),
      "What is sent to the AI changed, so the test's scores are no longer valid. Don't just update this hash: test again as in scripts/assistant-test/README.md, \"When to test again\".",
    ).toBe("3018dc3d2f9e9579957234db982598918b181bdcfff968bcaeb6c7d9751b6f78");
  });
});

describe("the test set", () => {
  it("has the cases the plan asks for, each under its own name", () => {
    const count = (cases: TestCase[]) => Object.fromEntries([...new Set(cases.map((test) => test.group))].map((group) => [group, cases.filter((test) => test.group === group).length]));
    expect(CASES.practice).toHaveLength(90);
    expect(count(CASES.kept)).toEqual({ clear: 60, messy: 30, several: 20, ask: 60, conversation: 30, out_of_scope: 60, orders: 60 });
    expect(new Set(ALL.map((test) => test.id)).size).toBe(ALL.length);
  });

  it("keeps the kept-aside requests out of practice", () => {
    const plain = (test: TestCase) => `${test.club} ${test.say.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()}`;
    const practice = new Set(CASES.practice.map(plain));
    expect(CASES.kept.filter((test) => !test.before && practice.has(plain(test))).map((test) => test.id)).toEqual([]);
  });

  it.each(ALL.map((test) => [test.id, test] as const))("%s", (_id, test) => {
    const score = scoreCase(test, outcomeFor(test, perfectAnswer(test)));
    expect(score).toEqual({ right: true, dangers: [], needlessQuestion: false, otherWrongCard: false });

    const club = caseClub(test);
    for (const reading of "cards" in test.want ? [test.want.cards, ...(test.want.orCards ?? [])] : []) {
      // A card that comes after another one is made on the form as it is by then, so only the first of each form counts.
      const first = reading.filter(([link], index) => reading.findIndex(([other]) => other === link) === index);
      for (const card of first) {
        const { formId, asked } = plannedCard(club, card);
        const form = club.forms.find((candidate) => candidate.id === formId)!;
        const change = parseAssistantChange(typeof asked === "string"
          ? { version: 1, formId, kind: asked }
          : settingsChangeFor({ form, paymentMethods: [...club.paymentMethods], waivers: [...club.waivers], timeZone: club.timeZone }, asked));
        expect(change).not.toBeNull();
        const built = buildChange(form, change!, { methods: club.paymentMethods, waivers: club.waivers, spotsTaken: 0, timeZone: club.timeZone }, caseNow(test));
        expect(built.ok || built.code).toBe(test.blocked ? "CAPPED_FORM_REQUIRES_MANUAL_CAPTURE_METHOD" : true);
      }
    }
  });
});
