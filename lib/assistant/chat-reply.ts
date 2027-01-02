import type { AssistantCard } from "@/lib/assistant/card";
import type { CannotTopic } from "@/lib/assistant/chat/answer-shape";
import type { PendingItem, PickNames, StatusChoice } from "@/lib/assistant/pick-schema";
import type { FormAvailability } from "@/lib/signups/form-dates";

// What the chat answers the screen with. Every sentence here is ours. The AI writes only its question and the few words
// that name a part it can't do, and the screen shows both as plain text.

/** A card, and what it was made from. The screen sends that back for the cards that are not in the log. */
export type ShownCard = {
  /** Null when there is nothing to apply. `reason` then says why. */
  actionId: string | null;
  formId: string;
  title: string;
  asked: StatusChoice | PendingItem[];
  names: PickNames;
  /** Null when the form can't take the change at all. */
  card: AssistantCard | null;
  reason: string | null;
  /** Parts that no longer fit, because someone changed the form. They are not on the card. */
  dropped: string[];
};

/** A card that comes after this one. It is made when its turn comes, on the form as it is by then. */
export type ToCome = Pick<ShownCard, "formId" | "asked" | "names" | "title"> & { text: string[] };

/** What a tap on an answer sends: the real thing, not its name, so it is never unclear. */
export type Picked =
  | { about: "form"; formId: string }
  | { about: "price"; formId: string; priceId: string }
  | { about: "question"; formId: string; key: string }
  | { about: "waiver"; waiverId: string }
  | { about: "pay_way"; methodId: string }
  | { about: "day"; day: string };
export type ShownOption = { picked: Picked; label: string; detail: string | null; status: FormAvailability | null };

export type Link = { href: string; label: string };
/** part: staff's words for it, as the AI repeats them. Empty when the same answer is given again. */
export type CannotLine = { text: string; part: string; link: Link | null };

/** Milliseconds for each step on the server. */
export type ChatTimes = { read: number; limits: number; model: number; card: number };

export type ChatReply = {
  kind: "card" | "question" | "nothing" | "cannot" | "unclear";
  text: string;
  card: ShownCard | null;
  toCome: ToCome[];
  options: ShownOption[];
  /** How many more answers fit than are shown. */
  more: number;
  /** What is already the way staff want it. */
  already: string[];
  cannot: CannotLine[];
  /** The cards that were waiting or still to come are over: this answer takes their place. */
  replaces: boolean;
  times: ChatTimes | null;
  /** This message took the club, or all clubs together, past half of the month's limit. */
  half: "club" | "total" | null;
};

/** The most answers to tap. Typing one always works. */
export const MAX_OPTIONS = 4;

const FORMS: Link = { href: "/admin/signups/forms", label: "Open the form builder" };
const RESPONSES: Link = { href: "/admin/signups/responses", label: "Go to Sign-ups" };

const CANNOT: Record<CannotTopic, { text: string; link: Link | null }> = {
  refund: { text: "I can't refund or charge anyone. You can do that from the family's sign-up.", link: RESPONSES },
  families: { text: "I can't contact families or change their sign-ups.", link: RESPONSES },
  waiver_text: { text: "I can't write or change a waiver. I can only add one to a form or take it off.", link: { href: "/admin/signups/waivers", label: "Open waivers" } },
  payment_on_off: { text: "I can't turn payment on or off for a form. The form builder can.", link: FORMS },
  club_payment_setup: { text: "I can't set up the club's ways to pay.", link: { href: "/admin/signups/payment-methods", label: "Open ways to pay" } },
  new_form: { text: "I can't make a new form, only change the ones you have.", link: { href: "/admin/signups/forms/new", label: "Make a new form" } },
  site_text: { text: "I can't change the website yet, only sign-up forms.", link: { href: "/admin", label: "Open the website's pages" } },
  undo: { text: "I can't undo for you. Use the Undo button on the change, here or under Recent changes.", link: null },
  report: { text: "I only change forms for now. I can't answer questions about them.", link: RESPONSES },
  time_of_day: { text: "I can only set whole days, not a time of day.", link: null },
  other_form_setting: { text: "I can't change that one. The form builder can.", link: FORMS },
  other: { text: "I can't do that. I can change your sign-up forms: titles, prices, spots, days, questions, waivers and ways to pay.", link: null },
};
export const cannotLine = (topic: CannotTopic, part = ""): CannotLine => ({ ...CANNOT[topic], part });

const EMPTY = { card: null, toCome: [], options: [], more: 0, already: [], cannot: [], replaces: false, times: null, half: null } as const;
export const chatReply = (reply: Pick<ChatReply, "kind" | "text"> & Partial<ChatReply>): ChatReply => ({
  ...EMPTY, toCome: [], options: [], already: [], cannot: [], ...reply,
});

export function cardReply(card: ShownCard, toCome: ToCome[], rest: Partial<ChatReply> = {}): ChatReply {
  const text = toCome.length > 0
    ? `I'll take these one at a time. 1 of ${toCome.length + 1}.`
    : card.actionId !== null ? "Here's what will change." : card.card ? "Almost. Something needs a fix first." : "That can't be done right now.";
  return chatReply({ kind: "card", text, card, toCome, replaces: true, ...rest });
}
