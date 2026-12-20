import { describe, expect, it } from "vitest";
import { parseDollarsToCents, priceAmountText } from "@/lib/signups/forms-schema";

describe("priceAmountText", () => {
  it("shows the typed text while editing and the draft amount again after a reset", () => {
    let draftCents = 2500;
    expect(priceAmountText(null, draftCents)).toBe("25.00");
    // Typing "30" keeps the text as typed and moves the draft.
    draftCents = parseDollarsToCents("30") ?? 0;
    expect(priceAmountText("30", draftCents)).toBe("30");
    // Discard, Reload latest and Restore put the draft back; the field has lost focus, so no typed text remains.
    draftCents = 2500;
    expect(priceAmountText(null, draftCents)).toBe("25.00");
    expect(priceAmountText(null, 0)).toBe("");
  });
});
