import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase", () => ({ supabase: {} }));
import {
  compareTryoutsByDate,
  formPriceText,
  linkedFormInput,
  linkedFormOpensAt,
  programSignUp,
  publicTryoutStatus,
  signUpWay,
  tryoutSignUp,
  type LinkedSignupForm,
} from "@/lib/sign-up-state";
import { mapTryout, type HydratedTryout } from "@/lib/queries";

// ADMIN-RE-12b: the sign-up state follows the sign-up way and the date
// (decision 0003); the public price comes from the form (decision 0004).

const none = { hasOpenForm: false, hasLink: false, byContact: false };
const tryout = { hidden: false, status: "open", eventDate: "2026-03-07", staysOpenAfterDate: false, ...none };

describe("signUpWay", () => {
  it("picks a form over a link over contacting the club, as the public page does", () => {
    expect(signUpWay({ hasOpenForm: true, hasLink: true, byContact: true })).toBe("form");
    expect(signUpWay({ hasOpenForm: false, hasLink: true, byContact: true })).toBe("link");
    expect(signUpWay({ hasOpenForm: false, hasLink: false, byContact: true })).toBe("contact");
    expect(signUpWay(none)).toBe("none");
  });
});

describe("tryoutSignUp", () => {
  it("is not taking sign-ups yet with no way chosen, and taking with one", () => {
    expect(tryoutSignUp(tryout, "2026-03-01").state).toBe("not-yet");
    expect(tryoutSignUp({ ...tryout, hasLink: true }, "2026-03-01").state).toBe("taking");
    expect(tryoutSignUp({ ...tryout, byContact: true }, "2026-03-01").state).toBe("taking");
  });

  it("stays open on its date and closes by itself the day after", () => {
    const withForm = { ...tryout, hasOpenForm: true };
    expect(tryoutSignUp(withForm, "2026-03-07")).toEqual({ state: "taking", way: "form", closedByDate: false, full: false });
    expect(tryoutSignUp(withForm, "2026-03-08")).toEqual({ state: "closed", way: "form", closedByDate: true, full: false });
  });

  it("never closes by itself without a date, and stays open once reopened", () => {
    expect(tryoutSignUp({ ...tryout, eventDate: null, hasLink: true }, "2030-01-01").state).toBe("taking");
    expect(tryoutSignUp({ ...tryout, staysOpenAfterDate: true, hasLink: true }, "2026-04-01").state).toBe("taking");
  });

  it("treats the old Upcoming like Open: only the owner's Closed is kept", () => {
    expect(tryoutSignUp({ ...tryout, status: "upcoming", hasLink: true }, "2026-03-01").state).toBe("taking");
    expect(tryoutSignUp({ ...tryout, status: "closed", hasLink: true }, "2026-03-01")).toEqual({
      state: "closed",
      way: "link",
      closedByDate: false,
      full: false,
    });
  });

  it("closes a full form, unless the tryout is already hidden or closed for another reason", () => {
    const full = { ...tryout, hasOpenForm: true, formFull: true };
    expect(tryoutSignUp(full, "2026-03-01")).toEqual({ state: "closed", way: "form", closedByDate: false, full: true });
    expect(tryoutSignUp({ ...full, status: "closed" }, "2026-03-01")).toMatchObject({ state: "closed", full: false });
    expect(tryoutSignUp(full, "2026-03-08")).toMatchObject({ state: "closed", closedByDate: true, full: false });
    expect(tryoutSignUp({ ...full, hidden: true }, "2026-03-01")).toMatchObject({ state: "hidden", full: false });
  });

  it("puts hidden before every other state", () => {
    expect(tryoutSignUp({ ...tryout, hidden: true, status: "closed", hasLink: true }, "2026-04-01").state).toBe("hidden");
  });
});

describe("a linked form that is not open", () => {
  const closed = linkedFormInput({ id: "form-1", state: "closed" });
  const scheduled = {
    id: "form-1", state: "scheduled", opensAt: "2027-04-01T04:00:00.000Z",
    onceOpen: { id: "form-1", slug: "spring", amountsCents: [], full: false },
  } as const;

  it("closes the tryout and the program when there is no other way to sign up", () => {
    expect(publicTryoutStatus(tryoutSignUp({ ...tryout, ...closed }, "2026-03-01").state)).toBe("closed");
    expect(programSignUp({ status: "active", signUpsClosed: false, ...none, ...closed }).state).toBe("closed");
  });

  it("leaves a link or a contact working", () => {
    for (const other of [{ hasLink: true }, { byContact: true }]) {
      expect(tryoutSignUp({ ...tryout, ...closed, ...other }, "2026-03-01").state).toBe("taking");
      expect(programSignUp({ status: "active", signUpsClosed: false, ...none, ...closed, ...other }).state).toBe("taking");
    }
  });

  it("is not taking sign-ups yet while it waits for its open date", () => {
    expect(tryoutSignUp({ ...tryout, ...linkedFormInput(scheduled) }, "2026-03-01").state).toBe("not-yet");
    expect(linkedFormOpensAt(scheduled)).toBe(scheduled.opensAt);
    expect(linkedFormOpensAt({ id: "form-1", state: "closed" })).toBeNull();
  });
});

describe("programSignUp", () => {
  it("hides, closes, then follows the way", () => {
    expect(programSignUp({ status: "hidden", signUpsClosed: false, ...none, hasOpenForm: true }).state).toBe("hidden");
    expect(programSignUp({ status: "active", signUpsClosed: true, ...none, hasOpenForm: true }).state).toBe("closed");
    expect(programSignUp({ status: "active", signUpsClosed: false, ...none, hasOpenForm: true }).state).toBe("taking");
    expect(programSignUp({ status: "active", signUpsClosed: false, ...none }).state).toBe("not-yet");
  });

  it("closes a full form, unless the program is hidden or its owner closed sign-ups", () => {
    const full = { status: "active", signUpsClosed: false, ...none, hasOpenForm: true, formFull: true };
    expect(programSignUp(full)).toEqual({ state: "closed", way: "form", full: true });
    expect(programSignUp({ ...full, signUpsClosed: true })).toMatchObject({ state: "closed", full: false });
    expect(programSignUp({ ...full, status: "hidden" })).toMatchObject({ state: "hidden", full: false });
  });
});

describe("publicTryoutStatus", () => {
  it("prints Open only when families can sign up", () => {
    expect(publicTryoutStatus("taking")).toBe("open");
    expect(publicTryoutStatus("not-yet")).toBe("upcoming");
    expect(publicTryoutStatus("closed")).toBe("closed");
  });
});

describe("formPriceText", () => {
  it("reads one price, several prices and free forms the way families see them", () => {
    expect(formPriceText([2500])).toBe("$25");
    expect(formPriceText([4000, 2500])).toBe("From $25");
    expect(formPriceText([2500, 2500])).toBe("$25");
    expect(formPriceText([0])).toBe("Free");
    expect(formPriceText([0, 2500])).toBe("Free");
    expect(formPriceText([2550])).toBe("$25.50");
    expect(formPriceText([125_000, 140_000])).toBe("From $1,250");
    expect(formPriceText([99_999_999])).toBe("$999,999.99");
    expect(formPriceText([])).toBeNull();
  });
});

describe("compareTryoutsByDate", () => {
  it("puts the soonest first and tryouts without a date last, in the order added", () => {
    const rows = [
      { id: "none-b", eventDate: null, sortOrder: 3 },
      { id: "oct", eventDate: "2026-10-04", sortOrder: 0 },
      { id: "none-a", eventDate: null, sortOrder: 1 },
      { id: "mar", eventDate: "2026-03-07", sortOrder: 2 },
    ];
    expect(rows.sort(compareTryoutsByDate).map((row) => row.id)).toEqual(["mar", "oct", "none-a", "none-b"]);
  });
});

describe("mapTryout (the public card)", () => {
  const row = {
    id: "88888888-8888-4888-8888-888888888801",
    club_id: "11111111-1111-4111-8111-111111111111",
    program_id: null,
    status: "upcoming",
    eyebrow: "",
    headline: "Spring tryouts",
    intro: "",
    hero_media_asset_id: null,
    eligibility_copy: "",
    what_to_expect_copy: "",
    preparation_copy: "",
    event_date: "2026-03-07",
    location: "Riverside Fields",
    cost_text: "Contact the club",
    cta_label: "Sign up",
    registration_href: "https://example.test/tryouts",
    registration_form_id: null,
    closed_message: "See you next season.",
    sort_order: 0,
    hidden: false,
    sign_up_by_contact: false,
    stays_open_after_date: false,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  } satisfies HydratedTryout;
  const form: LinkedSignupForm = { id: "f", slug: "spring", amountsCents: [4000, 2500], full: false };

  it("keeps the link and prints Open while the date has not passed", () => {
    const card = mapTryout(row, "club@example.test", undefined, "2026-03-07");
    expect(card.status).toBe("open");
    expect(card.closedByDate).toBe(false);
    expect(card.action).toEqual({ kind: "registration", label: "Sign up", href: "https://example.test/tryouts" });
    expect(card.costText).toBe("Contact the club");
  });

  it("drops the form and link the day after, leaving only Contact the club", () => {
    const card = mapTryout({ ...row, registration_form_id: "f" }, "club@example.test", form, "2026-03-08");
    expect(card.status).toBe("closed");
    expect(card.closedByDate).toBe(true);
    expect(card.signupForm).toBeNull();
    expect(card.action).toEqual({ kind: "contact", label: "Contact the club", href: "mailto:club@example.test" });
    expect(card.costText).toBe("Contact the club");
  });

  it("shows the form's price as the cost while the form takes sign-ups", () => {
    const card = mapTryout({ ...row, registration_form_id: "f" }, "club@example.test", form, "2026-03-01");
    expect(card.signupForm).toEqual({ href: "/signup/spring", label: "Sign up", full: false });
    expect(card.costText).toBe("From $25");
  });

  it("keeps the price and offers no way in when the form is full", () => {
    const card = mapTryout({ ...row, registration_form_id: "f" }, "club@example.test", { ...form, full: true }, "2026-03-01");
    expect(card.signupForm).toMatchObject({ full: true });
    expect(card.status).toBe("closed");
    expect(card.closedByDate).toBe(false);
    expect(card.action?.kind).not.toBe("registration");
    expect(card.costText).toBe("From $25");
  });

  it("keeps the typed cost for a form without prices", () => {
    const card = mapTryout({ ...row, registration_form_id: "f" }, "", { ...form, amountsCents: [] }, "2026-03-01");
    expect(card.costText).toBe("Contact the club");
  });

  it("prints Upcoming, not Open, when there is no way to sign up", () => {
    const card = mapTryout({ ...row, status: "open", registration_href: "", cta_label: "" }, "", undefined, "2026-03-01");
    expect(card.status).toBe("upcoming");
    expect(card.action).toBeNull();
  });
});
