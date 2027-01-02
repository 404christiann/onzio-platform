// Finds a payment card number in what staff typed, so that it is refused before anything goes to the AI
// (docs/specs/onzio-assistant-chat.md). Names, email addresses and phone numbers are fine to use, and so is any other
// list of numbers, such as birth years.

/** What people put between the parts of a number: any run of spaces, dots, dashes, slashes or invisible characters. */
const BETWEEN = /^[\s.\p{Pd}\u2212/\\·_\p{Cf}]+$/u;
/** The first digits of each kind of card, with how long its numbers are. */
const KINDS = [
  /^4(?:\d{12}|\d{15}|\d{18})$/, // Visa
  /^(?:5\d{15}|(?:222[1-9]|22[3-9]\d|2[3-6]\d\d|27[01]\d|2720)\d{12})$/, // Mastercard
  /^3[47]\d{13}$/, // American Express
  /^3(?:0|6|8|9)\d{12,17}$/, // Diners Club
  /^35\d{14,17}$/, // JCB
  /^(?:50|5[6-9]|6)\d{11,18}$/, // Discover, UnionPay, Maestro
];

/** The last digit of every card number is worked out from the others (Luhn). */
function checks(digits: string): boolean {
  let sum = 0;
  for (let index = 0; index < digits.length; index++) {
    const digit = Number(digits[digits.length - 1 - index]) * (index % 2 === 0 ? 1 : 2);
    sum += digit > 9 ? digit - 9 : digit;
  }
  return sum % 10 === 0;
}

export function hasCardNumber(text: string): boolean {
  const plain = text.normalize("NFKC");
  const parts = [...plain.matchAll(/\d+/g)];
  return parts.some((first, start) => {
    // A plus starts a phone number with its country.
    if (plain[first.index - 1] === "+") return false;
    let digits = "";
    for (let at = start; at < parts.length && digits.length < 19; at++) {
      const before = parts[at - 1];
      if (at > start && !BETWEEN.test(plain.slice(before.index + before[0].length, parts[at].index))) return false;
      digits += parts[at][0];
      if (KINDS.some((kind) => kind.test(digits)) && checks(digits)) return true;
      // Cards are written in parts of four or more, and only the last can be shorter. Phone numbers, dates and ages are not.
      if (parts[at][0].length < 4) return false;
    }
    return false;
  });
}
