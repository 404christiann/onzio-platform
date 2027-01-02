import { describe, expect, it } from "vitest";

import { hasCardNumber } from "@/lib/assistant/card-number";

describe("a card number in what staff typed", () => {
  it.each(["card 4242 4242 4242 4242", "4242424242424242", "4242-4242-4242-4242", "amex 3782 822463 10005", "４２４２４２４２４２４２４２４２"])(
    "finds %s", (text) => expect(hasCardNumber(text)).toBe(true));

  it.each([
    "the Lopez family", "add sam@example.com", "call (555) 123-4567", "5551234567", "+44 20 7946 0958", "555-123-4567 or 555-987-6543",
    "raise it to $1,250.00 and 120 spots", "open 2027-03-01, close 2027-03-19", "for 2026-2027", "link spring-2027-u12",
  ])("lets %s through", (text) => expect(hasCardNumber(text)).toBe(false));
});
