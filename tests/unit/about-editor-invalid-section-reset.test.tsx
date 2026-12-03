/** @vitest-environment jsdom */
import React, { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AboutEditorSnapshot } from "@/lib/about-editor/contract";

// A non-cinematic, non-code-site club mounts the classic AboutEditor.
const club = vi.hoisted(() => ({ id: "club-a", slug: "club-a", presentationTemplateKey: "clubhouse@1" }));
vi.mock("@/components/ClubContextProvider", () => ({ useClubContext: () => club, useClubId: () => club.id }));
vi.mock("@/components/admin/about/rose-city/RoseCityAboutEditor", () => ({ default: () => null }));
// Plain functions (not vi.fn) so the global vi.resetAllMocks() in vitest.setup.ts leaves them alone.
vi.mock("@/lib/queries", () => ({ fetchSiteSponsorLogos: async () => [] }));
vi.mock("@/lib/about-editor/upload", () => ({ uploadAboutImage: async () => "" }));
const recovery = vi.hoisted(() => ({ loadAboutEditor: vi.fn(), saveAboutEditor: vi.fn() }));
vi.mock("@/lib/about-editor/recovery", () => recovery);
// The canvas is not under test: one button opens the heading tools the way tapping the hero would.
vi.mock("@/components/admin/about/AboutPageCanvas", () => ({
  default: ({ onSelect }: { onSelect: (target: string, index: number) => void }) =>
    <button type="button" onClick={() => onSelect("hero", 0)}>Edit heading</button>,
}));
// No slide animation (motion's frame loop would update state outside act).
vi.mock("@/components/ui/sliding-panel", () => ({ SlidingPanel: ({ children }: { children: ReactNode }) => <div>{children}</div> }));
vi.mock("@/lib/admin-analytics", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/admin-analytics")>(),
  trackAdminEvent: () => undefined,
}));
// The save bar's Save calls onSave (saveSelected), which keeps the heading tools open when validation fails.
vi.mock("@/components/admin/about/ClassicAboutTools", () => ({
  ClassicAboutToastBoundary: ({ children }: { children: ReactNode }) => <>{children}</>,
  ClassicAboutActions: ({ onSave }: { onSave: () => void }) =>
    <button type="button" onClick={onSave}>Save page</button>,
  ClassicAboutTools: ({ open, children }: { open: boolean; children: ReactNode }) => open ? <div data-tools="">{children}</div> : null,
  ClassicAboutValues: () => null,
}));

import AdminAboutPage from "@/app/admin/(protected)/about/page";
import { ADMIN_MOTION_DURATIONS } from "@/lib/admin-motion";

function snapshot(): AboutEditorSnapshot {
  return {
    page: "about",
    revision: "1",
    designRevision: "design-1",
    content: {
      hero_title: "Our club",
      story_paragraphs: ["Founded long ago."],
      values: [{ title: "Respect", description: "Always." }],
      closing_cta_href: "/contact",
    } as unknown as AboutEditorSnapshot["content"],
  };
}

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: false, media: query, onchange: null,
    addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent() { return false; },
  }));
  vi.stubGlobal("fetch", async () => ({ ok: true, json: async () => ({ options: [{ href: "/contact", label: "Contact" }] }) }));
  recovery.loadAboutEditor.mockImplementation(async (page: "about" | "logo") => ({ ...snapshot(), page }));
  recovery.saveAboutEditor.mockReset();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

async function click(element: Element) {
  await act(async () => { element.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
}

async function type(input: HTMLInputElement, value: string) {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function button(label: string) {
  const found = [...container.querySelectorAll("button")].find((element) => element.textContent === label);
  if (!found) throw new Error(`No button "${label}"`);
  return found;
}

const heading = () => container.querySelector<HTMLInputElement>('input[aria-label="Page heading"]')!;
const inlineError = () => container.querySelector("#aep-heading-error")!;

describe("AboutEditor invalid heading reset", () => {
  it("clears the heading error and aria-invalid as soon as the heading becomes valid", async () => {
    await act(async () => {
      root.render(<React.StrictMode><AdminAboutPage /></React.StrictMode>);
    });
    await click(button("Edit heading"));
    expect(heading().value).toBe("Our club");

    await type(heading(), "  ");
    await click(button("Save page"));
    // The save-state lifecycle holds "saving" for a minimum time before returning to idle; let it finish inside act.
    await act(() => new Promise(resolve => setTimeout(resolve, ADMIN_MOTION_DURATIONS.savingMinimum + 50)));
    expect(recovery.saveAboutEditor).not.toHaveBeenCalled();
    expect(heading().getAttribute("aria-invalid")).toBe("true");
    expect(inlineError().textContent).toBe("Add a page heading before saving.");
    expect(container.querySelector('[role="alert"]')?.textContent).toBe("Add a page heading before saving.");

    // Typing a valid heading must clear the error without another save attempt.
    await type(heading(), "Our new club");
    expect(heading().getAttribute("aria-invalid")).toBeNull();
    expect(inlineError().textContent).toBe("");
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(recovery.saveAboutEditor).not.toHaveBeenCalled();
  });
});
