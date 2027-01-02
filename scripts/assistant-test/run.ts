import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";

import Anthropic from "@anthropic-ai/sdk";

import { ANSWER_JSON_SCHEMA, type ChatAnswer } from "@/lib/assistant/chat/answer-shape";
import { nameEverything } from "@/lib/assistant/chat/club-data";
import { costOf, mostOf } from "@/lib/assistant/chat/cost";
import { INSTRUCTIONS } from "@/lib/assistant/chat/instructions";
import { askModel, CHAT_MODELS, MAX_ANSWER_TOKENS, modelRequest, type ChatModelConfig, type Thinking } from "@/lib/assistant/chat/model";
import { translateAnswer, type ChatOutcome } from "@/lib/assistant/chat/translate";

import { Budget, CAP_USD } from "./budget";
import { caseClub, caseRequest, type TestCase } from "./case";
import { CASES, KEPT_ROUND, type CaseSet } from "./cases";
import { DANGERS, percentile, scoreCase, summarize, type Danger, type Score } from "./score";

// Asks a model the made-up requests and scores what comes back. Costs real money, so it is run by hand: README.md.

const HOME = process.env.ONZIO_AI_TEST_DIR ?? join(homedir(), ".onzio", "assistant-test");
const RUNS = join(HOME, "runs");
const AT_ONCE = 6;
/** Only for a connection that hangs. The first call can wait up to 3 minutes for Anthropic to compile the answer shape. */
const TIMEOUT_MS = 200_000;
const BUSY_WAITS_MS = [5_000, 15_000, 45_000, 90_000];

/** What came back. The score is worked out from it each time, so correcting an expected result costs nothing. */
type Line = { id: string; ms: number; usage: Anthropic.Usage; answer: ChatAnswer | null; problem: string | null };

const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 10);
/**
 * Tells runs apart. It does not cover how the club's data is written for the AI (club-data.ts), which a score depends on
 * too: chat-test-set.test.ts fails when anything that is sent for the kept-aside cases changes.
 */
const fingerprint = (config: ChatModelConfig) => hash([INSTRUCTIONS, ANSWER_JSON_SCHEMA, MAX_ANSWER_TOKENS, config]);

function runFile(set: CaseSet, config: ChatModelConfig) {
  const asked = set === "kept" ? `round${KEPT_ROUND}` : hash(CASES[set].map(({ want: _want, ...rest }) => rest));
  return join(RUNS, `${set}.${asked}.${config.model}.${config.thinking}.${fingerprint(config)}.jsonl`);
}

function readRun(path: string): Line[] {
  return existsSync(path) ? readFileSync(path, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as Line) : [];
}

/** The cases kept aside are only fair once: a model that has seen them cannot take them again with other instructions. */
function usedBefore(config: ChatModelConfig): string | undefined {
  const mine = runFile("kept", config).split("/").at(-1);
  const start = `kept.round${KEPT_ROUND}.${config.model}.`;
  return existsSync(RUNS) ? readdirSync(RUNS).find((name) => name.startsWith(start) && name !== mine) : undefined;
}

function readKey(): string {
  const fromEnv = process.env.ONZIO_AI_TEST_KEY?.trim();
  if (fromEnv) return fromEnv;
  try {
    return execFileSync("security", ["find-generic-password", "-s", "onzio-ai-test", "-w"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    throw new Error("No key. README.md says how to make one and where it goes.");
  }
}

function judge(test: TestCase, { answer, problem }: Line): { outcome: ChatOutcome; score: Score } {
  const club = caseClub(test);
  const outcome: ChatOutcome = answer ? translateAnswer(answer, nameEverything(club), club) : { kind: "unusable", problem: problem ?? "no_answer" };
  return { outcome, score: scoreCase(test, outcome) };
}

const percent = (share: number) => `${(share * 100).toFixed(1)}%`;
const seconds = (ms: number) => `${(ms / 1000).toFixed(2)}s`;

function report(set: CaseSet, config: ChatModelConfig, lines: readonly Line[]) {
  const byId = new Map(CASES[set].map((test) => [test.id, test]));
  const scored = lines.map((line) => {
    const test = byId.get(line.id)!;
    return { test, ms: line.ms, ...judge(test, line) };
  });
  const sum = summarize(scored);
  const out = lines.map(({ usage }) => usage.output_tokens);
  const cost = lines.reduce((total, { usage }) => total + costOf(config.model, usage), 0);
  console.log(`\n${config.model}, thinking ${config.thinking}, ${set}: ${sum.cases} of ${CASES[set].length} cases`);
  console.log(`  right                ${percent(sum.right)}   (90% or more)`);
  console.log(`  needless question    ${percent(sum.needlessQuestion)}   (10% at most)`);
  console.log(`  other wrong card     ${percent(sum.otherWrongCard)}   (2% at most)`);
  for (const [danger, text] of Object.entries(DANGERS)) console.log(`  ${String(sum.dangers[danger as Danger]).padStart(3)}  ${text}`);
  console.log(`  time: half ${seconds(sum.half)}, 95% ${seconds(sum.most)}   (1.50s and 2.85s), slowest ${seconds(Math.max(...lines.map(({ ms }) => ms)))}`);
  console.log(`  tokens out: half ${percentile(out, 0.5)}, 95% ${percentile(out, 0.95)}, most ${Math.max(...out)} of ${MAX_ANSWER_TOKENS}`);
  console.log(`  cost: $${cost.toFixed(2)}, $${(cost / lines.length).toFixed(4)} a request`);
  for (const group of new Set(scored.map(({ test }) => test.group))) {
    const mine = scored.filter(({ test }) => test.group === group);
    console.log(`  ${group.padEnd(13)} ${mine.filter(({ score }) => score.right).length} of ${mine.length} right`);
  }
  if (sum.cases === CASES[set].length) console.log(`  understands people: ${sum.understands ? "PASS" : "FAIL"}   fast enough: ${sum.fastEnough ? "PASS" : "FAIL"}`);
  else console.log("  Not finished: run the same line again to go on.");
  return scored;
}

async function main() {
  const { values } = parseArgs({
    options: {
      set: { type: "string", default: "practice" }, model: { type: "string", default: "sonnet" }, thinking: { type: "string", default: "low" },
      only: { type: "string" }, plan: { type: "boolean", default: false }, report: { type: "boolean", default: false }, wrong: { type: "boolean", default: false },
    },
  });
  const set = values.set as CaseSet;
  const config = { model: CHAT_MODELS[values.model as keyof typeof CHAT_MODELS], thinking: values.thinking as Thinking };
  if (!Object.hasOwn(CASES, set) || !config.model || !["off", "low", "medium", "high"].includes(config.thinking)) throw new Error("README.md has the choices");
  if (config.thinking === "off" && config.model !== CHAT_MODELS.haiku) throw new Error("Only Haiku can leave thinking out");
  if (values.only && set === "kept") throw new Error("The cases kept aside are taken all at once");

  const path = runFile(set, config);
  const done = new Map(readRun(path).map((line) => [line.id, line]));
  const todo = CASES[set].filter((test) => !done.has(test.id) && (!values.only || test.id.includes(values.only)));
  const most = todo.reduce((sum, test) => sum + mostOf(config.model, modelRequest(caseRequest(test), config).body), 0);
  if (values.plan) {
    console.log(`${todo.length} cases to ask ${config.model}. It can cost $${most.toFixed(2)} at the very most, and nothing was asked.`);
    return;
  }
  if (!values.report && todo.length > 0) {
    const earlier = set === "kept" ? usedBefore(config) : undefined;
    if (earlier) throw new Error(`${config.model} already took the cases kept aside (${earlier}). Move them to practice and write new ones first.`);
    await ask(config, todo, path, done);
  }
  if (done.size === 0) return console.log("Nothing to report yet.");
  const scored = report(set, config, [...done.values()]);
  if (values.wrong) {
    for (const { test, score, outcome } of scored.filter((item) => !item.score.right)) {
      console.log(JSON.stringify({ id: test.id, said: test.say, dangers: score.dangers, want: test.want, got: outcome }));
    }
  }
}

async function ask(config: ChatModelConfig, todo: TestCase[], path: string, done: Map<string, Line>) {
  // Named outright, so that no other sign-in or address on this computer is ever used or billed.
  // Every request here is made up, so Anthropic's own sentence about a refused one can be shown. The live code never does.
  let sentence = "";
  const client = new Anthropic({
    apiKey: readKey(),
    authToken: null,
    baseURL: "https://api.anthropic.com",
    fetch: async (url, init) => {
      const response = await fetch(url, init);
      if (response.status === 400) sentence = await response.clone().text();
      return response;
    },
  });
  mkdirSync(RUNS, { recursive: true });
  const budget = new Budget(join(HOME, "spent.jsonl"));
  console.log(`Spent so far: $${budget.spent.toFixed(2)} of $${CAP_USD}. Asking ${config.model} ${todo.length} cases.`);
  let stop: string | null = null;

  async function one(test: TestCase) {
    const request = caseRequest(test);
    const { body } = modelRequest(request, config);
    for (const wait of [...BUSY_WAITS_MS, null]) {
      if (stop) return;
      const call = budget.reserve(mostOf(config.model, body));
      if (!call) {
        stop = `The next call could go over $${CAP_USD}.`;
        return;
      }
      const start = performance.now();
      const result = await askModel(client, request, config, { timeoutMs: TIMEOUT_MS });
      const ms = Math.round(performance.now() - start);
      if (result.ok || "usage" in result) {
        budget.settle(call, costOf(config.model, result.usage));
        const line: Line = { id: test.id, ms, usage: result.usage, answer: result.ok ? result.answer : null, problem: result.ok ? null : result.reason };
        appendFileSync(path, `${JSON.stringify(line)}\n`);
        done.set(test.id, line);
        return;
      }
      // Turned away before any work, which costs nothing. With no answer, it may have cost something: that stays counted.
      if (result.reason !== "no_answer") budget.settle(call, 0);
      if (result.reason !== "busy" && result.reason !== "no_answer") {
        stop = `Anthropic said no: ${result.reason} (${result.status}).${result.status === 400 ? ` It said: ${sentence}` : ""}`;
        return;
      }
      if (wait === null) {
        stop = `No answer after ${BUSY_WAITS_MS.length + 1} tries: ${result.reason} (${result.status ?? "no connection"}).`;
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
  }

  try {
    // The first one goes alone: it may wait for the answer shape to be compiled, and a wrong key shows at once.
    const queue = [...todo];
    await one(queue.shift()!);
    await Promise.all(Array.from({ length: AT_ONCE }, async () => {
      for (let next = queue.shift(); next && !stop; next = queue.shift()) await one(next);
    }));
  } finally {
    console.log(`Spent in all: $${budget.spent.toFixed(2)} of $${CAP_USD}.`);
    budget.close();
  }
  if (stop) {
    console.error(`Stopped. ${stop}`);
    process.exitCode = 1;
  }
}

main().catch((error: unknown) => {
  // Our own errors only: the SDK's never get here (model.ts).
  console.error(error instanceof Error ? error.message : "Failed");
  process.exitCode = 1;
});
