/** @vitest-environment jsdom */
import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import HeroVideoControl from "@/components/admin/homepage/HeroVideoControl";
import type { HeroVideoController, HeroVideoState } from "@/lib/homepage-editor/hero-video-upload";

const idleState: HeroVideoState = {
  phase: "idle",
  status: { liveGuid: "live-guid", previousGuid: "previous-guid", replacesUsedToday: 0, replacesPerDay: 3, maxBytes: 500 * 1024 * 1024, maxSeconds: 120 },
  progress: null, encodeProgress: null, barPercent: null, fileName: null, fileSize: null, error: null, message: "",
  revisionWarning: false, revisionConflict: false,
};

/** A controller whose state never changes on its own: the test drives locking through the disabled prop. */
function stubController(state: HeroVideoState): HeroVideoController {
  const noop = () => undefined;
  return {
    subscribe: () => noop,
    getState: () => state,
    load: async () => undefined,
    replace: async () => undefined,
    revert: async () => undefined,
    cancel: noop,
    dismiss: noop,
    retryStatus: async () => undefined,
  } as unknown as HeroVideoController;
}

let container: HTMLDivElement;
let root: Root;
let controller: HeroVideoController;

function render(disabled: boolean) {
  act(() => root.render(<StrictMode><HeroVideoControl controller={controller} disabled={disabled} /></StrictMode>));
}

function revertButton() {
  return [...container.querySelectorAll("button")].find(button => button.textContent?.includes("Revert to previous")) ?? null;
}

function confirmGroup() {
  return container.querySelector("[role='group'][aria-label='Confirm revert']");
}

function dropZone() {
  return [...container.querySelectorAll("button")].find(button => button.textContent?.includes("Click to upload"))!;
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  // jsdom has no layout; the confirmation's focus handoff scrolls the button into view.
  Element.prototype.scrollIntoView = () => undefined;
  controller = stubController(idleState);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("HeroVideoControl", () => {
  it("closes the revert confirmation when the control locks", () => {
    render(false);
    act(() => { revertButton()!.click(); });
    expect(confirmGroup()).not.toBeNull();

    render(true);
    expect(confirmGroup()).toBeNull();

    // Unlocking again must not bring the confirmation back: locking cleared it, not just hid it.
    render(false);
    expect(confirmGroup()).toBeNull();
    expect(revertButton()).not.toBeNull();
  });

  it("clears drag-over when the drop zone becomes disabled", () => {
    render(false);
    act(() => {
      dropZone().dispatchEvent(new Event("dragenter", { bubbles: true, cancelable: true }));
      dropZone().dispatchEvent(new Event("dragover", { bubbles: true, cancelable: true }));
    });
    expect(dropZone().hasAttribute("data-dragging")).toBe(true);

    render(true);
    expect(dropZone().hasAttribute("data-dragging")).toBe(false);

    render(false);
    expect(dropZone().hasAttribute("data-dragging")).toBe(false);
  });
});
