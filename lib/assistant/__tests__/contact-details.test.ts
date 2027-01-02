import { describe, expect, it } from "vitest";

import { hasContactDetails } from "@/lib/assistant/contact-details";

describe("contact details in what staff typed", () => {
  it.each([
    "add sam@example.com", "call (555) 123-4567", "text 555.123.4567", "5551234567", "+44 20 7946 0958", "+1 555 123 4567", "ring 555-1234",
    "card 4242 4242 4242 4242", "4242424242424242", "amex 3782 822463 10005", "ｓam＠example.com",
  ])("finds %s", (text) => expect(hasContactDetails(text)).toBe(true));

  it.each([
    "raise it to $1,250.00 and 120 spots", "close on 2027-03-19", "from 03/19/2027 to 4/2/27", "open 2027-03-01, close 2027-03-19", "for 2026-2027",
    "U10-U12, born 2015-2017", "the 15th, $95, 60 spots", "a 10% discount @ the gate", "link spring-2027-u12",
  ])("lets %s through", (text) => expect(hasContactDetails(text)).toBe(false));
});
