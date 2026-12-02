/** @vitest-environment jsdom */
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The real helper, wrapped in a spy: each frame must ask it (not an inlined `if (!doc) return`) whether its document is ready.
vi.mock("@/components/admin/preview-frame-document", async importOriginal => {
  const actual = await importOriginal<typeof import("@/components/admin/preview-frame-document")>();
  return { previewDocumentReady: vi.fn(actual.previewDocumentReady) };
});
vi.mock("@/components/admin/ui/editor-kit/previewLinkGuard", async importOriginal => ({
  ...await importOriginal<typeof import("@/components/admin/ui/editor-kit/previewLinkGuard")>(),
  usePreviewLinkGuard: () => undefined,
}));
vi.mock("@/components/admin/ui/useDelayedLoading", () => ({ useDelayedLoading: () => ({ phase: "content", showContent: true }) }));
vi.mock("@/lib/homepage-editor/preview-context", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/homepage-editor/preview-context")>(),
  useHomepagePreview: () => null,
}));
import { previewDocumentReady } from "@/components/admin/preview-frame-document";
import { ShopScaledFrame } from "@/components/admin/shop/rose-city/ShopScaledFrame";
import ShopPreviewFrame from "@/components/admin/shop/ShopPreviewFrame";
import TryoutsPreviewFrame from "@/components/admin/TryoutsPreviewFrame";
import HomepagePreviewFrame from "@/components/admin/homepage/HomepagePreviewFrame";

const original = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, "contentDocument")!;
let frameDocument: Document | null = null;
const ready = vi.mocked(previewDocumentReady);

/**
 * A document whose srcDoc roots do not all exist yet, as a hidden Chrome iframe can expose. It is a real HTMLDocument (so
 * getElementById and other Document methods still work) with only the missing root's getter shadowed to return null.
 */
function partialDocument(missing: "documentElement" | "head" | "body") {
  const doc = document.implementation.createHTMLDocument("");
  const root = doc.documentElement;
  Object.defineProperty(doc, missing, { configurable: true, get: () => null });
  return { doc, root };
}

const frames: { name: string; portal: string; render: () => ReactElement }[] = [
  { name: "ShopScaledFrame", portal: "[data-shop-editor-preview]", render: () => <ShopScaledFrame naturalWidth={390} naturalHeight={800} css="" label="Kit preview" onSelect={() => undefined}><p id="kit">Kit</p></ShopScaledFrame> },
  { name: "ShopPreviewFrame", portal: "[data-shop-editor-preview]", render: () => <ShopPreviewFrame host="club.test" phone onSelect={() => undefined}><p id="kit">Kit</p></ShopPreviewFrame> },
  { name: "TryoutsPreviewFrame", portal: "[data-tryouts-preview]", render: () => <TryoutsPreviewFrame host="club.test" phone onSelect={() => undefined}><p id="kit">Kit</p></TryoutsPreviewFrame> },
  { name: "HomepagePreviewFrame", portal: "[data-homepage-preview]", render: () => <HomepagePreviewFrame host="club.test"><p id="kit">Kit</p></HomepagePreviewFrame> },
];

describe.each(frames)("$name mount", ({ portal, render }) => {
  let container: HTMLDivElement;
  let root: Root;
  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
    Object.defineProperty(HTMLIFrameElement.prototype, "contentDocument", { configurable: true, get: () => frameDocument });
    ready.mockClear();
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

  it.each(["documentElement", "head", "body"] as const)("asks previewDocumentReady and waits without throwing while %s is null, then mounts on load", async missing => {
    const partial = partialDocument(missing);
    frameDocument = partial.doc;
    expect(() => act(() => root.render(render()))).not.toThrow();
    const iframe = container.querySelector("iframe")!;
    expect(iframe).not.toBeNull();
    expect(ready).toHaveBeenCalledWith(partial.doc);
    expect(ready.mock.results.every(result => result.value === false)).toBe(true);
    expect(partial.root.lang).toBe("");

    const loaded = document.implementation.createHTMLDocument("");
    frameDocument = loaded;
    await act(async () => { iframe.dispatchEvent(new Event("load")); });
    expect(ready).toHaveBeenLastCalledWith(loaded);
    expect(loaded.documentElement.lang).toBe("en");
    expect(loaded.body.querySelector(`${portal} #kit`)?.textContent).toBe("Kit");
  });
});
