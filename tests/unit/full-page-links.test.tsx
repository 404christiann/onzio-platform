/** @vitest-environment jsdom */
/**
 * On a token page the document carries Referrer-Policy: no-referrer. A client-side route change would
 * keep that policy on the next page, so links there must load a new document.
 */
import { act, type MouseEvent as ReactMouseEvent } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FullPageLinks } from "@/components/FullPageLinks";

let root: Root;
let container: HTMLElement;
// What a client-side router link does: handle the click itself and stop the browser from navigating.
const router = vi.fn((event: ReactMouseEvent) => event.preventDefault());
let browserNavigates = false;
function recordDefault(event: Event) {
  browserNavigates = !event.defaultPrevented;
  event.preventDefault(); // jsdom cannot navigate
}

beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  router.mockImplementation((event) => event.preventDefault());
  browserNavigates = false;
  window.history.pushState({}, "", "/waiver/example");
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  await act(async () =>
    root.render(
      <>
        <FullPageLinks />
        <a id="home" href="/" onClick={router}><span id="inner">Home</span></a>
        <a id="anchor" href="#waiver" onClick={router}>Jump</a>
        <a id="external" href="https://pay.example.test/x" onClick={router}>Pay</a>
        <a id="tab" href="/policies" target="_blank" onClick={router}>Policies</a>
      </>,
    ),
  );
  window.addEventListener("click", recordDefault, true);
});

afterEach(() => {
  window.removeEventListener("click", recordDefault, true);
  act(() => root.unmount());
  container.remove();
});

const click = (id: string, init: MouseEventInit = {}) =>
  act(() => {
    document.getElementById(id)!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, ...init }));
  });

describe("FullPageLinks", () => {
  it.each(["home", "inner"])("leaves a same-site link to the browser, not the router (%s)", (id) => {
    click(id);
    expect(router).not.toHaveBeenCalled();
    expect(browserNavigates).toBe(true);
  });

  it.each(["anchor", "external", "tab"])("leaves the %s link alone", (id) => {
    click(id);
    expect(router).toHaveBeenCalledTimes(1);
  });

  it("leaves a modified click alone", () => {
    click("home", { metaKey: true });
    expect(router).toHaveBeenCalledTimes(1);
  });
});
