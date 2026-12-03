/** @vitest-environment jsdom */
import React, { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FormState } from "@/components/admin/schedule/schedule-model";

// A non-cinematic club so SchedulePage mounts ClassicSchedulePage.
vi.mock("@/components/ClubContextProvider", () => ({
  useClubContext: () => ({ id: "club-a", slug: "club-a", name: "Club A", presentationTemplateKey: "academy@1" }),
}));
vi.mock("@/components/admin/schedule/rose-city/RoseCityScheduleEditor", () => ({ default: () => null }));
vi.mock("@/components/admin/AdminPortalProvider", () => ({ useAdminPortal: () => ({ timeZone: "UTC" }) }));
// Two seasons; the selected one lives in real state so SeasonSelect's onChange drives it.
vi.mock("@/lib/use-seasons", async () => {
  const { useState } = await import("react");
  const seasons = [
    { id: "season-1", label: "2025", active: true },
    { id: "season-2", label: "2026", active: false },
  ];
  return {
    useSeasons: () => {
      const [selectedSeasonId, setSelectedSeasonId] = useState("season-1");
      return { seasons, selectedSeasonId, setSelectedSeasonId, loading: false };
    },
  };
});
vi.mock("@/components/admin/SeasonSelect", () => ({
  default: ({ seasons, value, onChange, label }: { seasons: { id: string; label: string }[]; value: string; onChange: (value: string) => void; label: string }) => (
    <select aria-label={label} value={value} onChange={event => onChange(event.target.value)}>
      {seasons.map(season => <option key={season.id} value={season.id}>{season.label}</option>)}
    </select>
  ),
}));
// load() resolves with no matches so matchesReady flips true.
vi.mock("@/lib/admin-client", () => {
  const query = { select: () => query, order: () => query, then: (resolve: (value: unknown) => void) => resolve({ data: [], error: null }) };
  return { createClient: () => ({ from: () => query }) };
});
// No guard provider here: navigation is never blocked, so continue() runs straight away.
vi.mock("@/components/admin/ui/useUnsavedGuard", () => ({
  useUnsavedGuard: () => (target: { continue: () => void }) => target.continue(),
}));
// The dialog keeps its children mounted while closed, so addForm stays observable after closePanel().
vi.mock("@/components/admin/ui/AdminDialog", () => ({
  AdminDialog: ({ open, onClose, children }: { open: boolean; onClose: () => void; children: ReactNode }) => (
    <div data-dialog-open={String(open)}>{children}<button type="button" onClick={onClose}>Close panel</button></div>
  ),
  AdminDialogFooter: () => null,
}));
vi.mock("@/components/admin/ui/Shimmer", () => ({ ShimmerRegion: ({ children }: { children: ReactNode }) => <>{children}</> }));
vi.mock("@/components/admin/schedule/ScheduleMatchList", () => ({ ScheduleMatchList: () => null, ScheduleListSkeleton: () => null }));
// A light MatchForm that shows the two fields the reset touches.
vi.mock("@/components/admin/schedule/ScheduleMatchForm", () => ({
  MatchForm: ({ form, onChange }: { form: FormState; onChange: (update: (current: FormState) => FormState) => void }) => (
    <div>
      <input aria-label="Opponent name" value={form.opponent} onChange={event => { const opponent = event.target.value; onChange(current => ({ ...current, opponent })); }} />
      <output aria-label="Season">{form.season_id}</output>
    </div>
  ),
}));

import SchedulePage from "@/app/admin/(protected)/schedule/page";

let container: HTMLDivElement;
let root: Root;

const opponent = () => container.querySelector<HTMLInputElement>('input[aria-label="Opponent name"]')!;
const season = () => container.querySelector('output[aria-label="Season"]')!.textContent;
const dialogOpen = () => container.querySelector("[data-dialog-open]")!.getAttribute("data-dialog-open");
const button = (text: string) => Array.from(container.querySelectorAll("button")).find(candidate => candidate.textContent?.trim() === text) as HTMLButtonElement;

function type(input: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("ClassicSchedulePage add form", () => {
  it("resets the closed add form to the newly selected season", async () => {
    await act(async () => root.render(<React.StrictMode><SchedulePage /></React.StrictMode>));
    expect(season()).toBe("season-1");

    act(() => button("Add match").click());
    expect(dialogOpen()).toBe("true");
    act(() => type(opponent(), "Rivals FC"));
    expect(opponent().value).toBe("Rivals FC");

    act(() => button("Close panel").click());
    expect(dialogOpen()).toBe("false");

    const select = container.querySelector<HTMLSelectElement>('select[aria-label="View season"]')!;
    act(() => {
      select.value = "season-2";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });

    // With no editor open, the add form follows the selected season and drops the typed draft.
    expect(opponent().value).toBe("");
    expect(season()).toBe("season-2");
  });
});
