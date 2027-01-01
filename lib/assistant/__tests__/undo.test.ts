import { describe, expect, it } from "vitest";
import { undoCouldReopen } from "@/lib/assistant/undo";
import type { FormVersionState } from "@/lib/signups/forms-service";

const NOW = new Date("2027-03-01T15:00:00Z");
const at = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000).toISOString();
const open: FormVersionState = { revision: 1, slug: "camp", status: "open", archived: false, opensAt: null, closesAt: null, capacity: null };
const asks = (restored: Partial<FormVersionState>, current: Partial<FormVersionState> = {}) =>
  undoCouldReopen({ ...open, ...restored }, { ...open, ...current }, NOW);

describe("undoCouldReopen", () => {
  it.each<[string, Partial<FormVersionState>, Partial<FormVersionState>, boolean]>([
    ["a close", {}, { status: "closed" }, true],
    ["an archive", {}, { archived: true }, true],
    ["a close, with an open date still to come", { opensAt: at(9_000) }, { status: "closed", opensAt: at(9_000) }, true],
    ["a cleared open date", { opensAt: at(9_000) }, {}, true],
    ["a moved open date", { opensAt: at(9_000) }, { opensAt: at(99_000) }, true],
    ["an added open date", {}, { opensAt: at(9_000) }, true],
    ["an earlier close date", { closesAt: at(99_000) }, { closesAt: at(9_000) }, true],
    ["an added close date", {}, { closesAt: at(9_000) }, true],
    ["an added spot limit", {}, { capacity: 1 }, true],
    ["a lowered spot limit", { capacity: 10 }, { capacity: 5 }, true],
    ["a raised spot limit", { capacity: 5 }, { capacity: 10 }, false],
    ["a removed spot limit", { capacity: 5 }, {}, false],
    ["a lowered spot limit on a closed form", { status: "closed", capacity: 10 }, { status: "closed", capacity: 5 }, false],
    ["a close, with the close date reached seconds ago by this clock", { closesAt: at(-0.5) }, { status: "closed", closesAt: at(-0.5) }, true],
    ["a close, with the close date passed", { closesAt: at(-60) }, { status: "closed", closesAt: at(-60) }, false],
    ["a title, on an open form", {}, { revision: 2, slug: "other" }, false],
    ["the same moments written another way", { opensAt: "2027-04-01T04:00:00Z" }, { opensAt: "2027-04-01T00:00:00-04:00" }, false],
    ["an open, back to a draft", { status: "draft" }, {}, false],
    ["an open, back to closed", { status: "closed" }, {}, false],
    ["a change to an archived form", { archived: true }, {}, false],
  ])("undoing %s", (_name, restored, current, expected) => expect(asks(restored, current)).toBe(expected));
});
