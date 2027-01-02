// Finds an email address, a phone number or a card number in what staff typed, so that it is refused before anything goes
// to the AI (docs/specs/onzio-assistant-chat.md). Names can't be found this way.

const EMAIL = /[^\s@]+@[^\s@]+\.[^\s@]{2,}/;
/** Ten digits as North America writes them, or a plus and the country's number. */
const PHONE = /(?<!\d)(?:\+?1[\s.-]?)?(?:\(\d{3}\)\s?|\d{3}[\s.-]?)\d{3}[\s.-]?\d{4}(?!\d)|\+\d[\d\s().-]{7,}\d|(?<![\d-])\d{3}-\d{4}(?![\d-])/;
const CARD = /(?<!\d)(?:\d{13,19}|\d{4}[ -]\d{4}[ -]\d{4}[ -]\d{1,7}|\d{4}[ -]\d{6}[ -]\d{5})(?!\d)/;
/** Days are digits with dashes too. */
const DAYS = /(?<!\d)(?:\d{4}-\d{1,2}-\d{1,2}|\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4})(?!\d)/g;

export function hasContactDetails(text: string): boolean {
  const rest = text.normalize("NFKC").replace(DAYS, " day ");
  return EMAIL.test(rest) || CARD.test(rest) || PHONE.test(rest);
}
