import type { ChatClub } from "@/lib/assistant/chat/club-data";
import { formAvailability, formDateInstant } from "@/lib/signups/form-dates";
import {
  EMPTY_FORM_DRAFT,
  fieldKeyFromLabel,
  type FieldType,
  type FormFieldDraft,
  type FormKind,
  type ParticipantScope,
  type PaymentMethodOption,
  type WaiverOption,
} from "@/lib/signups/forms-schema";
import type { FormDetail } from "@/lib/signups/forms-service";

// Six made-up clubs for the test of how well the AI understands staff. No real club, person or price is in here.

export type QuestionSpec = { label: string; type?: FieldType; choices?: string[]; required?: boolean; who?: ParticipantScope };
export type PriceSpec = { name: string; dollars: number; on?: boolean };
export type FormSpec = {
  title: string;
  link: string;
  kind?: FormKind;
  status: "draft" | "open" | "closed";
  first?: string;
  last?: string;
  spots?: number;
  /** None on a free form. */
  prices?: PriceSpec[];
  pay?: string[];
  questions?: QuestionSpec[];
  waivers?: string[];
};
export type ClubSpec = { waivers: (string | { title: string; published: false })[]; payWays: (string | { label: string; enabled: false })[]; forms: FormSpec[] };

export const TIME_ZONE = "America/New_York";

const q = (label: string, type: FieldType = "short_text", more: Partial<QuestionSpec> = {}): QuestionSpec => ({ label, type, ...more });
const pick = (label: string, ...choices: string[]): QuestionSpec => ({ label, type: "dropdown", choices });
const CARD = "Card (Stripe)";

const recQuestions = [pick("Shirt size", "YS", "YM", "YL"), q("Medical notes")];

const AGES = [6, 7, 8, 9, 10, 11, 12, 13, 14, 15];

export const CLUBS = {
  /** One form. */
  solo: {
    waivers: ["Liability Waiver", "Photo Release"],
    payWays: [CARD, "Cash"],
    forms: [{
      title: "Spring Clinic", link: "spring-clinic", kind: "camp", status: "open", last: "2027-04-02", spots: 30,
      prices: [{ name: "Clinic fee", dollars: 60 }], pay: [CARD], waivers: ["Liability Waiver"],
      questions: [pick("Shirt size", "S", "M", "L"), q("Allergies")],
    }],
  },
  /** A town league with one form for each age. */
  town: {
    waivers: ["Liability Waiver", "Photo Release", "Background Check Consent"],
    payWays: [CARD, "Cash"],
    forms: [
      { title: "U8 Rec", link: "u8-rec", status: "open", last: "2027-03-26", spots: 80, prices: [{ name: "Season fee", dollars: 95 }], pay: [CARD], waivers: ["Liability Waiver"], questions: recQuestions },
      { title: "U10 Rec", link: "u10-rec", status: "open", last: "2027-03-26", spots: 96, prices: [{ name: "Season fee", dollars: 120 }], pay: [CARD], waivers: ["Liability Waiver"], questions: recQuestions },
      { title: "U12 Rec", link: "u12-rec", status: "open", prices: [{ name: "Season fee", dollars: 135 }], pay: [CARD, "Cash"], waivers: ["Liability Waiver"], questions: recQuestions },
      { title: "U14 Rec", link: "u14-rec", status: "draft", spots: 64, prices: [{ name: "Season fee", dollars: 150 }], pay: [CARD], waivers: ["Liability Waiver"], questions: recQuestions },
      { title: "Coach Sign-Up", link: "coaches", kind: "custom", status: "open", waivers: ["Background Check Consent"], questions: [pick("Coaching license", "None", "Grassroots", "D License"), q("Which team")] },
    ],
  },
  /** Titles that repeat. */
  repeat: {
    waivers: ["Liability Waiver", "Photo Release"],
    payWays: [CARD, "Check"],
    forms: [
      { title: "U12 Registration", link: "u12-fall-2026", status: "closed", last: "2026-08-31", spots: 40, prices: [{ name: "Registration", dollars: 140 }], pay: [CARD], waivers: ["Liability Waiver"] },
      { title: "U12 Registration", link: "u12-spring-2027", status: "open", last: "2027-03-31", spots: 40, prices: [{ name: "Registration", dollars: 145 }], pay: [CARD], waivers: ["Liability Waiver"] },
      { title: "Summer Camp", link: "camp-week-1", kind: "camp", status: "draft", last: "2027-06-25", spots: 50, prices: [{ name: "Camp fee", dollars: 220 }], pay: [CARD], questions: [q("Allergies")] },
      { title: "Summer Camp", link: "camp-week-2", kind: "camp", status: "draft", last: "2027-07-02", spots: 60, prices: [{ name: "Camp fee", dollars: 220 }], pay: [CARD], questions: [q("Allergies")] },
      { title: "U12 Tryouts", link: "tryouts-u12", kind: "tryout", status: "open", questions: [q("Current team")] },
      { title: "U14 Tryouts", link: "tryouts-u14", kind: "tryout", status: "closed", last: "2027-02-28", questions: [q("Current team")] },
      { title: "Goalkeeper Clinic", link: "gk-clinic", kind: "camp", status: "open", last: "2027-03-20", spots: 16, prices: [{ name: "Clinic fee", dollars: 35 }], pay: [CARD] },
      { title: "Winter Training", link: "winter-training", status: "closed", prices: [{ name: "Monthly", dollars: 80 }], pay: [CARD, "Check"] },
    ],
  },
  /** Several prices, waivers and ways to pay. */
  prices: {
    waivers: ["Liability Waiver", "Photo Release", "Concussion Form", { title: "Travel Policy", published: false }],
    payWays: [CARD, "Cash", "Check", { label: "Venmo", enabled: false }],
    forms: [
      { title: "Spring Travel Team", link: "spring-travel", status: "open", last: "2027-03-19", prices: [{ name: "Early bird", dollars: 250 }, { name: "Regular", dollars: 300 }, { name: "Sibling", dollars: 200, on: false }], pay: [CARD, "Cash", "Check"], waivers: ["Liability Waiver", "Concussion Form"], questions: [q("Grade", "number"), q("Uniform number", "number")] },
      { title: "Winter Futsal", link: "winter-futsal", status: "open", spots: 60, prices: [{ name: "Full season", dollars: 180 }, { name: "Drop-in", dollars: 20 }], pay: [CARD], waivers: ["Liability Waiver"] },
      { title: "Adult League", link: "adult-league", kind: "team_signup", status: "draft", prices: [{ name: "Individual", dollars: 90 }, { name: "Full team", dollars: 900 }], pay: [CARD, "Check"], waivers: ["Liability Waiver"] },
      { title: "Open Play", link: "open-play", kind: "custom", status: "open", spots: 24 },
    ],
  },
  /** Long lists of questions. */
  academy: {
    waivers: ["Liability Waiver", "Photo Release"],
    payWays: [CARD, "Cash"],
    forms: [
      {
        title: "Academy Tryouts", link: "academy-tryouts", kind: "tryout", status: "draft", waivers: ["Liability Waiver", "Photo Release"],
        questions: [
          q("Date of birth", "date", { required: true, who: "minor" }), pick("Position", "Goalkeeper", "Defender", "Midfielder", "Forward"),
          q("School"), q("Previous club"), q("Jersey number", "number"), pick("Shirt size", "YS", "YM", "YL", "AS", "AM"),
        ],
      },
      { title: "Academy Summer Camp", link: "academy-camp", kind: "camp", status: "open", last: "2027-05-31", prices: [{ name: "Full day", dollars: 300 }, { name: "Half day", dollars: 180 }], pay: [CARD, "Cash"], waivers: ["Liability Waiver"], questions: [q("Allergies", "short_text", { required: true }), q("Swim permission", "checkbox")] },
      { title: "Referee Course", link: "referee-course", kind: "custom", status: "open", last: "2027-03-28", prices: [{ name: "Course fee", dollars: 75 }], pay: [CARD], questions: [q("License number"), q("Years of experience", "number")] },
    ],
  },
  /** Forty forms with similar titles. */
  big: {
    waivers: ["Liability Waiver", "Photo Release"],
    payWays: [CARD, "Cash"],
    forms: (["Spring 2027", "Fall 2027"] as const).flatMap((season) => AGES.flatMap((age) => (["Boys", "Girls"] as const).map((side): FormSpec => ({
      title: `U${age} ${side} ${season}`,
      link: `u${age}-${side}-${season}`.toLowerCase().replaceAll(" ", "-"),
      status: season === "Spring 2027" ? "open" : "draft",
      ...(season === "Spring 2027" ? { last: "2027-03-31" } : {}),
      spots: 40 + age,
      prices: [{ name: "Registration", dollars: 100 + age * 5 }],
      pay: [CARD],
      waivers: ["Liability Waiver"],
      questions: [pick("Shirt size", "YS", "YM", "YL")],
    })))),
  },
} satisfies Record<string, ClubSpec>;

export type ClubName = keyof typeof CLUBS;

/** Made-up ids that look like the real ones, the same on every run. */
const id = (kind: number, index: number) => `${kind}0000000-0000-4000-8000-${String(index).padStart(12, "0")}`;

export function buildClub(spec: ClubSpec, now: Date): ChatClub {
  const waivers: WaiverOption[] = spec.waivers.map((waiver, index) => ({
    id: id(1, index), title: typeof waiver === "string" ? waiver : waiver.title, published: typeof waiver === "string", archived: false,
  }));
  const paymentMethods: PaymentMethodOption[] = spec.payWays.map((payWay, index) => {
    const label = typeof payWay === "string" ? payWay : payWay.label;
    return { id: id(2, index), label, enabled: typeof payWay === "string", ...(label === CARD ? { kind: "provider", provider: "stripe" } : { kind: "manual", provider: null }) };
  });
  const idsOf = <T extends { id: string }>(items: readonly T[], name: (item: T) => string, wanted: readonly string[] = []) =>
    wanted.map((title) => {
      const item = items.find((candidate) => name(candidate) === title);
      if (!item) throw new Error(`No "${title}" in this made-up club`);
      return item.id;
    });
  const forms = spec.forms.map((form, index): FormDetail => {
    const opensAt = form.first ? formDateInstant(form.first, "open", TIME_ZONE) : null;
    const closesAt = form.last ? formDateInstant(form.last, "close", TIME_ZONE) : null;
    const fields: FormFieldDraft[] = [...EMPTY_FORM_DRAFT.fields];
    for (const { label, type = "short_text", choices = [], required = false, who = "all" } of form.questions ?? []) {
      fields.push({
        field_key: fieldKeyFromLabel(label, fields.map((field) => field.field_key)),
        label, field_type: type, options: choices, required, is_core: false, participant_scope: who,
      });
    }
    return {
      id: id(3, index), revision: 4, status: form.status, archived: false, closedAt: null, opensAt, closesAt,
      availability: formAvailability({ status: form.status, archived: false, opensAt, closesAt }, now),
      closeDatePassed: closesAt !== null && Date.parse(closesAt) <= now.getTime(),
      referencedPriceIds: [],
      draft: {
        slug: form.link, title: form.title, description: "", kind: form.kind ?? "registration", participant_mode: "both",
        capacity: form.spots ?? null, collect_payment: form.prices !== undefined, fields,
        prices: (form.prices ?? []).map(({ name, dollars, on = true }, position) => ({
          id: id(4, index * 100 + position), label: name, amount_cents: Math.round(dollars * 100), active: on,
        })),
        payment_method_ids: idsOf(paymentMethods, (method) => method.label, form.pay),
        waiver_ids: idsOf(waivers, (waiver) => waiver.title, form.waivers),
      },
    };
  });
  return { timeZone: TIME_ZONE, forms, waivers, paymentMethods };
}
