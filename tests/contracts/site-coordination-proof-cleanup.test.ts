import { rm } from "node:fs/promises";
import { dirname } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { openCoordinationProof } from "../helpers/site-coordination-proof";

const db = vi.hoisted(() => ({
  connect: vi.fn(),
  query: vi.fn(),
  end: vi.fn(),
}));

vi.mock("pg", () => ({
  Client: vi.fn(function () { return db; }),
}));
const fsState = vi.hoisted(() => ({ renames: 0, failFrom: Number.POSITIVE_INFINITY, journals: new Set<string>() }));
// Journal writes are temp file + rename, so failing rename fails a journal write without touching other fs calls.
vi.mock("node:fs/promises", async importOriginal => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    rename: vi.fn(async (...args: Parameters<typeof actual.rename>) => {
      fsState.renames += 1;
      fsState.journals.add(String(args[1]));
      if (fsState.renames >= fsState.failFrom) throw new Error("journal write failed");
      return actual.rename(...args);
    }),
  };
});
vi.mock("../helpers/environment", () => ({ assertSafeTestEnvironment: vi.fn() }));

let errorSpy: ReturnType<typeof vi.spyOn>;
const warnings = () => errorSpy.mock.calls.map((call: unknown[]) => String(call[0])).filter((message: string) => message.includes("coordination proof cleanup failed"));

beforeEach(() => {
  vi.clearAllMocks();
  fsState.renames = 0;
  fsState.failFrom = Number.POSITIVE_INFINITY;
  errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
  db.connect.mockResolvedValue(undefined);
  db.end.mockResolvedValue(undefined);
});

afterEach(async () => {
  // Remove every real journal directory the run created, whether or not cleanup succeeded.
  for (const journal of fsState.journals) await rm(dirname(journal), { recursive: true, force: true });
  fsState.journals.clear();
  errorSpy.mockRestore();
});

it.each([
  "statement timeout",
  "fingerprint",
  "trigger query",
  "trigger assertion",
])("closes the database when %s preflight fails", async stage => {
  const failure = new Error("preflight failed");
  db.query.mockImplementation(async (sql: string) => {
    const triggerQuery = sql.startsWith("select tgenabled");
    if (
      (stage === "statement timeout" && sql.startsWith("set statement_timeout")) ||
      (stage === "fingerprint" && sql.includes("jsonb_agg")) ||
      (stage === "trigger query" && triggerQuery)
    ) throw failure;
    return { rows: triggerQuery ? [{ tgenabled: "D" }] : [{ data: null }] };
  });

  await expect(openCoordinationProof()).rejects.toThrow(
    stage === "trigger assertion" ? "Presentation immutability must be enabled" : failure,
  );
  expect(db.connect).toHaveBeenCalledOnce();
  expect(db.end).toHaveBeenCalledOnce();
  expect(db.query.mock.calls.some(([sql]) => sql === "begin")).toBe(false);
});

const setupFailure = new Error("setup failed");

// Preflight succeeds, then the club insert fails so openCoordinationProof falls into its setup catch.
function failSetup(failQuery?: (sql: string) => boolean) {
  db.query.mockImplementation(async (sql: string) => {
    if (sql.includes("insert into onzio.clubs")) throw setupFailure;
    if (failQuery?.(sql)) throw new Error("cleanup query failed");
    if (sql.startsWith("select tgenabled")) return { rows: [{ tgenabled: "O" }] };
    if (sql.includes("jsonb_agg")) return { rows: [{ data: null }] };
    if (sql.includes("count(*)")) return { rows: [{ n: 0 }] };
    return { rows: [] };
  });
}

async function setupAndCleanupError() {
  const error = await openCoordinationProof().then(() => undefined, caught => caught);
  expect(error).toBeInstanceOf(AggregateError);
  return error as AggregateError;
}

it("warns exactly once when setup fails and the cleaning journal write fails", async () => {
  failSetup();
  // Rename 1 = initial journal, 2 = close()'s "cleaning" write; 3+ = cleanRecordedProof's writes.
  fsState.failFrom = 3;
  const error = await setupAndCleanupError();
  expect(error.errors[0]).toBe(setupFailure);
  expect(warnings()).toHaveLength(1);
});

it("warns exactly once when setup fails and closing the database fails", async () => {
  failSetup();
  db.end.mockRejectedValue(new Error("end failed"));
  const error = await setupAndCleanupError();
  expect(error.errors[0]).toBe(setupFailure);
  expect(warnings()).toHaveLength(1);
});

it("warns exactly once when setup fails and the guarded cleanup fails", async () => {
  failSetup(sql => sql.startsWith("lock table"));
  const error = await setupAndCleanupError();
  expect(error.errors[0]).toBe(setupFailure);
  expect(warnings()).toHaveLength(1);
});

it("does not warn when setup fails but cleanup succeeds", async () => {
  failSetup();
  await expect(openCoordinationProof()).rejects.toBe(setupFailure);
  expect(warnings()).toHaveLength(0);
});
