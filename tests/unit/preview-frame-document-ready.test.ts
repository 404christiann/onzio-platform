/** @vitest-environment jsdom */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { previewDocumentReady } from "@/components/admin/preview-frame-document";

vi.mock("@/components/admin/ui/editor-kit/previewLinkGuard", () => ({ usePreviewLinkGuard: () => undefined }));
import { ShopScaledFrame } from "@/components/admin/shop/rose-city/ShopScaledFrame";

const original = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, "contentDocument")!;
let frameDocument: Document | null = null;

/** A document whose srcDoc roots do not all exist yet, as a hidden Chrome iframe can expose. */
function partialDocument(missing: "documentElement" | "head" | "body") {
  const real = document.implementation.createHTMLDocument("");
  const roots = { documentElement: real.documentElement, head: real.head, body: real.body, [missing]: null };
  return { doc: roots as unknown as Document, root: real.documentElement };
}

describe("previewDocumentReady", () => {
  it("is false until documentElement, head and body all exist", () => {
    expect(previewDocumentReady(null)).toBe(false);
    expect(previewDocumentReady(undefined)).toBe(false);
    for (const missing of ["documentElement", "head", "body"] as const) expect(previewDocumentReady(partialDocument(missing).doc), missing).toBe(false);
    expect(previewDocumentReady(document.implementation.createHTMLDocument(""))).toBe(true);
  });
});

describe("Rose City ShopScaledFrame mount", () => {
  let container: HTMLDivElement;
  let root: Root;
  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
    Object.defineProperty(HTMLIFrameElement.prototype, "contentDocument", { configurable: true, get: () => frameDocument });
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    Object.defineProperty(HTMLIFrameElement.prototype, "contentDocument", original);
    vi.unstubAllGlobals();
    frameDocument = null;
  });

  it.each(["documentElement", "head", "body"] as const)("waits without throwing while %s is null, then mounts on load", missing => {
    const partial = partialDocument(missing);
    frameDocument = partial.doc;
    expect(() => act(() => root.render(createElement(ShopScaledFrame, {
      naturalWidth: 390, naturalHeight: 800, css: "", label: "Kit preview", onSelect: () => undefined,
      children: createElement("p", { id: "kit" }, "Kit"),
    }))) ).not.toThrow();
    const iframe = container.querySelector("iframe")!;
    expect(iframe).not.toBeNull();
    expect(partial.root.lang).toBe("");

    const ready = document.implementation.createHTMLDocument("");
    frameDocument = ready;
    act(() => { iframe.dispatchEvent(new Event("load")); });
    expect(ready.documentElement.lang).toBe("en");
    expect(ready.body.querySelector("[data-shop-editor-preview] #kit")?.textContent).toBe("Kit");
  });
});
