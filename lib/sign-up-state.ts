// ADMIN-RE-12b: a program's or tryout's sign-up state is worked out from its
// sign-up way and its date, never set by hand (design decision 0003; glossary
// "Taking sign-ups", "Not taking sign-ups yet", "Closed", "Hidden from your
// website"). The public site, the classic previews and the reimagined list all
// read it from here. The database applies the same rule to new sign-ups in
// onzio_private.form_accepting (20261223120000_signups_programs_tryouts_link.sql)
// and refuses a full form in onzio_private.submit_signup.

import { publicSignupFormPath } from "@/lib/signups/public-form-link";

export type SignUpState = "taking" | "not-yet" | "closed" | "hidden";

/** How families sign up, in the order the public page picks one. */
export type SignUpWay = "form" | "link" | "contact" | "none";

/** An open sign-up form (onzio.forms) that a program or tryout links to: only what the public pages show. */
export type LinkedSignupForm = Readonly<{
  id: string;
  slug: string;
  /** Active prices, or none when the form doesn't collect payment. */
  amountsCents: readonly number[];
  /** Every spot is taken. */
  full: boolean;
}>;

/**
 * A linked form that takes no sign-ups now: one that is published but waiting for its open date, or one that is
 * closed by hand, past its close date or archived. A draft is not reported at all. A waiting form comes with what
 * the pages show once it opens, because a cached page can outlive that moment.
 */
export type LinkedFormNotOpen = Readonly<{ id: string; state: "scheduled"; opensAt: string; onceOpen: LinkedSignupForm } | { id: string; state: "closed" }>;

export type LinkedForm = LinkedSignupForm | LinkedFormNotOpen;

/** The form when it is open, otherwise nothing. */
export function openLinkedForm(form: LinkedForm | null | undefined): LinkedSignupForm | undefined {
  return form && !("state" in form) ? form : undefined;
}

/** The sign-up way inputs a linked form decides. */
export function linkedFormInput(form: LinkedForm | null | undefined) {
  const open = openLinkedForm(form);
  return { hasOpenForm: Boolean(open), formFull: open?.full, formClosed: Boolean(form && "state" in form && form.state === "closed") };
}

/** When a linked form starts taking sign-ups, or null when that is not what families are waiting for. */
export function linkedFormOpensAt(form: LinkedForm | null | undefined): string | null {
  return form && "state" in form && form.state === "scheduled" ? form.opensAt : null;
}

/** The linked form as it will be once it opens, while it waits for its open date. */
export function linkedFormOnceOpen(form: LinkedForm | null | undefined): LinkedSignupForm | null {
  return form && "state" in form && form.state === "scheduled" ? form.onceOpen : null;
}

/** The button that opens a linked form's page. A full form shows "Full" instead of a button. */
export type SignupFormAction = Readonly<{ href: string; label: string; full: boolean }>;

export function signupFormAction(form: LinkedSignupForm, buttonLabel: string): SignupFormAction {
  return { href: publicSignupFormPath(form.slug), label: buttonLabel.trim() || "Register now", full: form.full };
}

export type SignUpWayInput = Readonly<{
  /** A sign-up form is linked and open. A draft or closed form doesn't count. */
  hasOpenForm: boolean;
  /** The linked open form has no spots left, which closes sign-ups. */
  formFull?: boolean;
  /** The linked form stopped taking sign-ups. With no other way to sign up, that closes them. */
  formClosed?: boolean;
  /** A link with both a button label and a safe address. */
  hasLink: boolean;
  /** The owner chose "They contact you". */
  byContact: boolean;
}>;

export function signUpWay(input: SignUpWayInput): SignUpWay {
  if (input.hasOpenForm) return "form";
  if (input.hasLink) return "link";
  if (input.byContact) return "contact";
  return "none";
}

export type TryoutSignUpInput = SignUpWayInput &
  Readonly<{
    hidden: boolean;
    /** The stored status: only 'closed' (closed by the owner) still matters. */
    status: string;
    eventDate: string | null;
    staysOpenAfterDate: boolean;
  }>;

export type TryoutSignUp = Readonly<{
  state: SignUpState;
  way: SignUpWay;
  /** Closed because the date passed (the list says "Closed after Sat, Mar 7" and offers Reopen). */
  closedByDate: boolean;
  /** Closed only because the form has no spots left. */
  full: boolean;
}>;

/**
 * A tryout closes by itself the day after its date, in the club's time zone
 * (`today` is lib/club-time.ts clubToday). A tryout with no date never closes
 * by itself; a reopened one stays open until its date changes.
 */
export function tryoutSignUp(input: TryoutSignUpInput, today: string): TryoutSignUp {
  const way = signUpWay(input);
  if (input.hidden) return { state: "hidden", way, closedByDate: false, full: false };
  if (input.status === "closed") return { state: "closed", way, closedByDate: false, full: false };
  if (input.eventDate && input.eventDate < today && !input.staysOpenAfterDate) {
    return { state: "closed", way, closedByDate: true, full: false };
  }
  if (way === "form" && input.formFull) return { state: "closed", way, closedByDate: false, full: true };
  if (way === "none" && input.formClosed) return { state: "closed", way, closedByDate: false, full: false };
  return { state: way === "none" ? "not-yet" : "taking", way, closedByDate: false, full: false };
}

export type ProgramSignUpInput = SignUpWayInput &
  Readonly<{
    /** onzio.programs.status: 'hidden' takes the page off the website. */
    status: string;
    signUpsClosed: boolean;
  }>;

export type ProgramSignUp = Readonly<{
  state: SignUpState;
  way: SignUpWay;
  /** Closed only because the form has no spots left. */
  full: boolean;
}>;

/** Hiding a program also stops its sign-ups (group 2 decision 10). */
export function programSignUp(input: ProgramSignUpInput): ProgramSignUp {
  const way = signUpWay(input);
  if (input.status === "hidden") return { state: "hidden", way, full: false };
  if (input.signUpsClosed) return { state: "closed", way, full: false };
  if (way === "form" && input.formFull) return { state: "closed", way, full: true };
  if (way === "none" && input.formClosed) return { state: "closed", way, full: false };
  return { state: way === "none" ? "not-yet" : "taking", way, full: false };
}

/**
 * The word the Tryouts page prints on a card. It used to be the stored status;
 * now it follows the state, so "Open" never shows without a way to sign up.
 */
export function publicTryoutStatus(state: SignUpState): "upcoming" | "open" | "closed" {
  if (state === "taking") return "open";
  if (state === "not-yet") return "upcoming";
  return "closed";
}

const wholeDollars = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 0,
  maximumFractionDigits: 0,
});
const withCents = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

export function formatPrice(amountCents: number): string {
  if (amountCents <= 0) return "Free";
  return amountCents % 100 === 0
    ? wholeDollars.format(amountCents / 100)
    : withCents.format(amountCents / 100);
}

/**
 * The price families see, from the sign-up form (decision 0004): one price
 * "$25", several "From $25", only free options "Free". A form whose cheapest
 * option is free but which has paid ones still reads "Free" first: "From $0"
 * would say nothing. Null when the form has no active price.
 */
export function formPriceText(amountsCents: readonly number[]): string | null {
  const amounts = [...new Set(amountsCents.filter((amount) => Number.isFinite(amount) && amount >= 0))].sort(
    (a, b) => a - b,
  );
  if (amounts.length === 0) return null;
  if (amounts.length === 1 || amounts[0] === 0) return formatPrice(amounts[0]);
  return `From ${formatPrice(amounts[0])}`;
}

/**
 * Tryouts read by date, soonest first, on the website and in the admin (group
 * 2 decision 13). Tryouts without a date follow, in the order they were added.
 */
export function compareTryoutsByDate(
  a: Readonly<{ eventDate: string | null; sortOrder: number }>,
  b: Readonly<{ eventDate: string | null; sortOrder: number }>,
): number {
  if (a.eventDate && b.eventDate && a.eventDate !== b.eventDate) return a.eventDate < b.eventDate ? -1 : 1;
  if (a.eventDate && !b.eventDate) return -1;
  if (!a.eventDate && b.eventDate) return 1;
  return a.sortOrder - b.sortOrder;
}
