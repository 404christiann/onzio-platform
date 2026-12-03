/** @vitest-environment jsdom */
import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FieldStats, GoalkeeperStats, Player } from "@/lib/data";

const queries = vi.hoisted(() => ({ fetchRoster: vi.fn(), fetchPlayerMatchTrend: vi.fn() }));
vi.mock("@/lib/queries", () => queries);
vi.mock("@/components/ClubContextProvider", () => ({ useClubId: () => "club-1" }));
vi.mock("@/components/admin/AdminThemeProvider", () => ({ useAdminTheme: () => ({ theme: "light" }) }));
vi.mock("@/components/admin/ui/useDelayedLoading", () => ({
  useDelayedLoading: (loading: boolean) => ({ phase: loading ? "skeleton" : "content", showSkeleton: loading, showContent: !loading }),
}));
vi.mock("chart.js", () => ({
  registerables: [],
  Chart: class {
    static register() {}
    data = { labels: [] as string[], datasets: [{}] };
    options = {};
    resize() {}
    update() {}
    destroy() {}
  },
}));

import ClassicAnalyticsPage from "@/components/admin/ClassicAnalyticsPage";

const field: FieldStats = { goals: 1, assists: 1, tackles: 1, starts: 1, yellow: 0, red: 0, mins: 90, offsides: 0, fouls: 0, foulsSuffered: 0 };
const keeper: GoalkeeperStats = { goalsAgainst: 1, saves: 3, cleanSheets: 0, starts: 1, yellow: 0, red: 0, mins: 90 };
function player(id: string, name: string, position: Player["position"], stats: FieldStats | GoalkeeperStats): Player {
  return { id, number: 1, name, nationality: "", position, height: "", weight: "", hometown: "", age: 20, image: "", stats };
}

let container: HTMLDivElement;
let root: Root;

const rail = () => container.querySelector('[aria-label="Players"]')!;
const pressedNames = () => [...rail().querySelectorAll('button[aria-pressed="true"]')].map(button => button.getAttribute("title"));
async function click(element: Element) {
  await act(async () => { element.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  queries.fetchRoster.mockResolvedValue({
    goalkeepers: [player("gk", "Keeper", "Goalkeeper", keeper)],
    defenders: [],
    midfielders: [player("mf1", "Mid One", "Midfielder", field), player("mf2", "Mid Two", "Midfielder", field)],
    forwards: [],
    seasonLabel: "2026",
  });
  queries.fetchPlayerMatchTrend.mockResolvedValue([]);
  // jsdom has neither; the radar chart animates when the selected player changes.
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} }));
  Element.prototype.animate = () => ({ cancel() {} }) as unknown as Animation;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe("ClassicAnalyticsPage selection", () => {
  it("selects the first remaining player when the filter drops the selected one", async () => {
    await act(async () => root.render(<StrictMode><ClassicAnalyticsPage /></StrictMode>));
    expect(pressedNames()).toEqual(["Keeper"]);

    await click(container.querySelector('button[aria-label="Midfielder"]')!);
    expect(pressedNames()).toEqual(["Mid One"]);

    await click(rail().querySelector('button[title="Mid Two"]')!);
    expect(pressedNames()).toEqual(["Mid Two"]);

    // Back to All keeps a selection that is still in the list.
    await click(container.querySelector('button[aria-label="All"]')!);
    expect(pressedNames()).toEqual(["Mid Two"]);

    await click(container.querySelector('button[aria-label="Goalkeeper"]')!);
    expect(pressedNames()).toEqual(["Keeper"]);
  });
});
