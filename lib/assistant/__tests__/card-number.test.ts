import { describe, expect, it } from "vitest";

import { hasCardNumber } from "@/lib/assistant/card-number";

describe("a card number in what staff typed", () => {
  it.each([
    "card 4242 4242 4242 4242", "4242424242424242", "4242-4242-4242-4242", "4242.4242.4242.4242", "4242  4242  4242  4242",
    "4242–4242–4242–4242", "4242 - 4242 - 4242 - 4242", "4242/4242/4242/4242", "4242 42424242 4242", "4242\u00a04242\u200b4242\n4242",
    "４２４２４２４２４２４２４２４２", "4242 4242 4242 4242 12/29 123", "for 60 spots 4242 4242 4242 4242", "2027 4242 4242 4242 4242",
    "4222222222222", "5555 5555 5555 4444", "2223 0031 2200 3222", "amex 3782 822463 10005", "3056 930902 5904", "3566 0020 2036 0505", "6011 1111 1111 1117",
  ])("finds %s", (text) => expect(hasCardNumber(text)).toBe(true));

  it.each([
    "add birth year question with 2012 2013 2014 2015", "choices 2012 2013 2014 2015 2016 2017", "2012/2013/2014/2015",
    "the Lopez family", "add sam@example.com", "call (555) 123-4567", "5551234567", "+44 20 7946 0958", "+49 1512 3456787",
    "555-123-4567 555-987-6543", "555-123-4567 or 555-987-6543", "5551234567 5559876543", "555.123.4567 / 555.987.6543",
    "ages 4 5 6 7 8 9 10 11 12 13 14", "prices 45 50 55 60 65 70 75 80", "4/12/2027 5/1/2027 6/1/2027",
    "raise it to $1,250.00 and 120 spots", "open 2027-03-01, close 2027-03-19", "for 2026-2027", "link spring-2027-u12", "4242 4242 4242 4241",
  ])("lets %s through", (text) => expect(hasCardNumber(text)).toBe(false));

  it("lets any two phone numbers and any list of years or ages through", () => {
    const four = (number: number) => String(number).padStart(4, "0");
    for (let n = 0; n < 10_000; n += 7) expect(hasCardNumber(`416-555-${four(n)} 647-555-${four(9_999 - n)}`), String(n)).toBe(false);
    for (let from = 1940; from < 2030; from++) {
      expect(hasCardNumber(Array.from({ length: 8 }, (_, index) => from + index).join(" ")), String(from)).toBe(false);
    }
    for (let from = 3; from < 20; from++) expect(hasCardNumber(Array.from({ length: 15 }, (_, index) => from + index).join("-")), String(from)).toBe(false);
  });
});
