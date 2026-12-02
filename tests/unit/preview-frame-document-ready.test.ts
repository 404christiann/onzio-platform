/** @vitest-environment jsdom */
import { describe, expect, it } from "vitest";
import { previewDocumentReady } from "@/components/admin/preview-frame-document";

// Each preview frame's mount through this helper is covered in preview-frame-mounts.test.tsx.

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
