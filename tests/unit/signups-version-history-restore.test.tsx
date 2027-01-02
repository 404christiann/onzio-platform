/** @vitest-environment jsdom */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { SnapshotHistory } from "@/components/admin/signups/forms/SnapshotHistory";

const WARNING = "Sign-ups were open in this version";
const version = (revision: number, status: string, archived = false) => ({
  revision, status, archived, reason: "save", createdAt: "2026-12-01T00:00:00.000Z", title: "Spring camp", fieldCount: 1, priceCount: 1,
});

let root: Root;
const restored = vi.fn(async () => true);
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
const buttons = (label: string) => [...document.querySelectorAll("button")].filter((item) => item.textContent === label);
async function click(button: HTMLButtonElement) {
  await act(async () => button.click());
  await settle();
}

beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  // jsdom has neither.
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  Element.prototype.getAnimations ??= () => [];
  vi.stubGlobal("fetch", async () => new Response(JSON.stringify({
    snapshots: [version(5, "closed"), version(4, "open"), version(3, "closed"), version(2, "open", true), version(1, "draft")],
  })));
  const portal = document.body.appendChild(document.createElement("div"));
  portal.className = "admin-portal"; // dialogs render into it
  root = createRoot(portal.appendChild(document.createElement("div")));
  await act(async () => root.render(<SnapshotHistory formId="form" currentRevision={5} restoreBlockedReason={null} onRestore={restored} />));
  await click(buttons("Version history")[0]);
});

afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

// The list leaves the button off the current version, so the first is version 4.
it.each([[4, "open", true], [3, "closed", false], [2, "open but archived", false], [1, "draft", false]])(
  "asks before restoring version %i (%s), and says it can reopen sign-ups: %s",
  async (revision, _state, warns) => {
    await click(buttons("Restore this version")[4 - revision]);
    expect(document.body.textContent).toContain(`Restore version ${revision}?`);
    expect(document.body.textContent!.includes(WARNING)).toBe(warns);
    expect(restored).not.toHaveBeenCalled();
  },
);
