// Finds a payment card number in what staff typed, so that it is refused before anything goes to the AI
// (docs/specs/onzio-assistant-chat.md). Names, email addresses and phone numbers are fine to use.

const CARD = /(?<!\d)(?:\d{13,19}|\d{4}[ -]\d{4}[ -]\d{4}[ -]\d{1,7}|\d{4}[ -]\d{6}[ -]\d{5})(?!\d)/;

export const hasCardNumber = (text: string): boolean => CARD.test(text.normalize("NFKC"));
