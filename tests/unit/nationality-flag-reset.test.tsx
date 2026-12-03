/** @vitest-environment jsdom */
import { act, StrictMode, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Only Rose City uses the next/image flag path (and so the failed flag); other clubs get CSS flags.
vi.mock("@/components/ClubContextProvider", () => ({ useClubContext: () => ({ slug: "rose-city" }) }));
vi.mock("next/image", () => ({
  default: ({ src, alt, onError }: { src: string; alt: string; onError?: () => void }) => <img src={src} alt={alt} onError={onError} />,
}));
vi.mock("@/lib/flags", () => ({
  getFlagUrl: (nationality: string) => `https://cdn.test/flags/${nationality}.png`,
  getFlagCountryCode: () => null,
}));

import NationalityFlag from "@/components/NationalityFlag";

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

describe("NationalityFlag", () => {
  it("shows the image again when the nationality (and so the src) changes after a load failure", () => {
    render(<NationalityFlag nationality="American" />);
    const first = container.querySelector("img")!;
    expect(first.getAttribute("src")).toBe("https://cdn.test/flags/American.png");

    act(() => { first.dispatchEvent(new Event("error")); });
    expect(container.querySelector("img")).toBeNull();

    render(<NationalityFlag nationality="Mexican" />);
    const next = container.querySelector("img");
    expect(next).not.toBeNull();
    expect(next!.getAttribute("src")).toBe("https://cdn.test/flags/Mexican.png");
  });
});
