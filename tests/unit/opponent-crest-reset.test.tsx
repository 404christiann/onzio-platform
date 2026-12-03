/** @vitest-environment jsdom */
import { act, StrictMode, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/components/ResilientImage", () => ({
  default: ({ src, alt, onError }: { src: string; alt: string; onError?: () => void }) => <img src={src} alt={alt} onError={onError} />,
}));

import OpponentCrest from "@/components/OpponentCrest";

let container: HTMLDivElement;
let root: Root;

function render(element: ReactElement) {
  act(() => root.render(<StrictMode>{element}</StrictMode>));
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

describe("OpponentCrest", () => {
  it("retries the image when the logo url changes after a load failure", () => {
    render(<OpponentCrest name="Portland" logoUrl="https://cdn.test/a.png" />);
    const first = container.querySelector("img")!;
    expect(first.getAttribute("src")).toBe("https://cdn.test/a.png");

    act(() => { first.dispatchEvent(new Event("error")); });
    expect(container.querySelector("img")).toBeNull();
    expect(container.textContent).toBe("P");

    render(<OpponentCrest name="Portland" logoUrl="https://cdn.test/b.png" />);
    const next = container.querySelector("img");
    expect(next).not.toBeNull();
    expect(next!.getAttribute("src")).toBe("https://cdn.test/b.png");
    expect(container.textContent).toBe("");
  });
});
