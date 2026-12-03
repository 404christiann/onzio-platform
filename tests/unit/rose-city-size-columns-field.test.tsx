/** @vitest-environment jsdom */
import { act, StrictMode, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { RoseCityShopFields, type ShopFieldsProps } from "@/components/admin/shop/rose-city/RoseCityShopFields";
import type { ShopPageDraft } from "@/lib/shop-editor/model";

// SizeColumnsField is private; the "sizes" section of RoseCityShopFields renders it with chart.columns.
type Chart = { heading: string; note: string; columns: string[]; rows: { label: string; values: string[] }[] };

function draftWith(chart: Chart) {
  return {
    presentation: { sizeChart: chart },
    variants: { home: { section: {}, photos: [] } },
    photoRows: { home: [] },
    purchase: { cards: [] },
  } as unknown as ShopPageDraft;
}

const noop = () => undefined;
let setExternal: (columns: string[]) => void = noop;

/** Holds the chart like ShopPageEditor does: a fresh columns array for every change, the field's own typing included. */
function Harness({ initial }: { initial: string[] }) {
  const [chart, setChart] = useState<Chart>({ heading: "Sizes", note: "", columns: initial, rows: [] });
  setExternal = columns => setChart(current => ({ ...current, columns }));
  const props = {
    surface: "shop", kitId: "home", draft: draftWith(chart), maxBulletPoints: 4, uploading: false,
    setSectionField: noop, setKitPhotos: noop, setRowPhotos: noop, uploadPhotos: noop, removePhoto: noop, updatePurchase: noop,
    updatePresentation: (field: string, value: unknown) => { if (field === "sizeChart") setChart(value as Chart); },
    uploadMap: noop, removeMap: noop, uploadDetail: noop, removeDetail: noop,
  } as unknown as ShopFieldsProps;
  return <RoseCityShopFields {...props} id="sizes" />;
}

let container: HTMLDivElement;
let root: Root;

function sizesInput() {
  const label = [...container.querySelectorAll("label")].find(node => node.textContent === "Sizes, separated by commas")!;
  return container.ownerDocument.getElementById(label.htmlFor) as HTMLInputElement;
}
function type(input: HTMLInputElement, value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root.render(<StrictMode><Harness initial={["S", "M"]} /></StrictMode>));
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  setExternal = noop;
});

describe("RoseCityShopFields SizeColumnsField", () => {
  it("follows an external columns change (discard, reload)", () => {
    expect(sizesInput().value).toBe("S, M");
    act(() => setExternal(["XS", "S", "L"]));
    expect(sizesInput().value).toBe("XS, S, L");
  });

  it("keeps a typed trailing comma until the columns really change", () => {
    type(sizesInput(), "S, M,");
    // The parent stored ["S", "M"] as a new array; the text still says what was typed.
    expect(sizesInput().value).toBe("S, M,");

    type(sizesInput(), "S, M, L");
    expect(sizesInput().value).toBe("S, M, L");

    act(() => setExternal(["S"]));
    expect(sizesInput().value).toBe("S");
  });

  it("replaces unfinished typing when different columns arrive from outside", () => {
    type(sizesInput(), "S, M,");
    act(() => setExternal(["XL"]));
    expect(sizesInput().value).toBe("XL");
  });
});
