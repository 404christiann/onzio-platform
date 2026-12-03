/** @vitest-environment jsdom */
import { act, StrictMode, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { StandingNumberField } from "@/components/admin/standings/StandingNumberField";

let container: HTMLDivElement;
let root: Root;

function render(element: ReactElement) {
  act(() => root.render(<StrictMode>{element}</StrictMode>));
}

/** Sets the value through the native setter so React's value tracker sees a real change. */
function typeInto(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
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

describe("StandingNumberField", () => {
  it("drops unfinished text when the parent sends a new value", () => {
    const onChange = () => undefined;
    render(<StandingNumberField label="Wins" value={5} onChange={onChange} />);
    const input = container.querySelector("input")!;
    expect(input.value).toBe("5");

    typeInto(input, "");
    expect(input.value).toBe("");

    render(<StandingNumberField label="Wins" value={7} onChange={onChange} />);
    expect(container.querySelector("input")!.value).toBe("7");
  });

  it("keeps unfinished text while the value prop is unchanged", () => {
    const onChange = () => undefined;
    render(<StandingNumberField label="Wins" value={5} onChange={onChange} />);
    const input = container.querySelector("input")!;
    typeInto(input, "");

    render(<StandingNumberField label="Wins" value={5} onChange={onChange} />);
    expect(container.querySelector("input")!.value).toBe("");
  });
});
