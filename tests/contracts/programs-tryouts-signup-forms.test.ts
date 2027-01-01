import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase", () => ({ supabase: {} }));

import AcademyProgramDetailPage from "@/components/sites/diverse-city/AcademyProgramDetailPage";
import AcademyTryoutsPage from "@/components/sites/diverse-city/AcademyTryoutsPage";
import { resolveProgramRegistration } from "@/lib/program-content";
import type { ProgramContent, TryoutContent } from "@/lib/queries";
import { offersSignupFormChoice, signupFormChoices } from "@/lib/signups/linked-form-choices";
import { resolveTryoutsPageContent } from "@/lib/tryouts-page-content";

// SIGNUPS P10-1: what families see on the Programs and Tryouts pages, and which forms an owner can pick.

const program: ProgramContent = {
  id: "program-1", slug: "academy", navLabel: "Academy", displayTitle: "Youth Academy", kicker: "", summary: "",
  body: "", highlights: [], layoutVariant: "statement_band", heroMediaUrl: "", detailMediaUrl: "",
  externalCta: null, signupForm: null, signUpsClosed: false, contactCta: null,
  registration: resolveProgramRegistration({ registration_enabled: true }), media: [], sortOrder: 0,
};
const tryout: TryoutContent = {
  id: "tryout-1", programId: null, status: "open", closedByDate: false, eyebrow: "", headline: "Spring tryouts",
  intro: "", heroMediaUrl: "", eligibilityCopy: "", whatToExpectCopy: "", preparationCopy: "", eventDate: null,
  location: "", costText: "From $25", closedMessage: "See you next season.", sortOrder: 0, action: null, signupForm: null,
};
const link = { label: "Register", href: "https://register.example.test/form" };
const openForm = { href: "/signup/spring", label: "Sign up", full: false };
const fullForm = { ...openForm, full: true };

const programPage = (changes: Partial<ProgramContent>) =>
  renderToStaticMarkup(createElement(AcademyProgramDetailPage, { program: { ...program, ...changes } }));
const tryoutsPage = (changes: Partial<TryoutContent>) =>
  renderToStaticMarkup(createElement(AcademyTryoutsPage, {
    tryouts: [{ ...tryout, ...changes }], clubName: "Alpha FC", contactEmail: "", content: resolveTryoutsPageContent({}),
  }));

describe("the program page's sign-up button", () => {
  it("opens the form's own page, ahead of the link", () => {
    const html = programPage({ signupForm: openForm, externalCta: link });
    expect(html).toMatch(/<a [^>]*href="\/signup\/spring"[^>]*>Sign up<\/a>/);
    expect(html).not.toContain(link.href);
    expect(html).not.toContain("<dialog");
  });

  it("says Full and links nowhere when the form is full", () => {
    const html = programPage({ signupForm: fullForm, externalCta: link });
    expect(html).toContain(">Full</p>");
    expect(html).toContain("This program is full.");
    expect(html).not.toContain("/signup/spring");
    expect(html).not.toContain(link.href);
  });

  it("keeps the link, contact and coming-soon buttons when no form is linked", () => {
    expect(programPage({ externalCta: link })).toMatch(/<a [^>]*href="https:\/\/register\.example\.test\/form"[^>]*>Register<\/a>/);
    expect(programPage({ contactCta: { label: "Contact the club", href: "mailto:club@example.test" } }))
      .toMatch(/<a [^>]*href="mailto:club@example\.test"[^>]*>Contact the club<\/a>/);
    expect(programPage({})).toContain(program.registration.pendingLabel);
    expect(programPage({ signUpsClosed: true })).toContain("Sign-ups are closed");
  });
});

describe("a linked form that is not open", () => {
  // 4:00 AM UTC is midnight in New York, and still the day before in Los Angeles.
  const signUpsOpenAt = "2027-04-01T04:00:00.000Z";

  it("is never called Upcoming on a tryout once it closed", () => {
    const html = tryoutsPage({ status: "closed", closedMessage: "" });
    expect(html).toContain("Sign-ups are closed.");
    expect(html).not.toMatch(/upcoming/i);
    expect(html).not.toContain("Registration is currently unavailable.");
  });

  it("says which day it opens, in the club's own time zone", () => {
    const day = "April 1, 2027";
    const tryoutHtml = (timeZone: string) => renderToStaticMarkup(createElement(AcademyTryoutsPage, {
      tryouts: [{ ...tryout, status: "upcoming", signUpsOpenAt }], timeZone, content: resolveTryoutsPageContent({}),
    }));
    const programHtml = (timeZone: string) => renderToStaticMarkup(createElement(AcademyProgramDetailPage, { program: { ...program, signUpsOpenAt }, timeZone }));
    for (const html of [tryoutHtml("America/New_York"), programHtml("America/New_York")]) {
      expect(html).toMatch(new RegExp(`Sign-ups open on [^<]*${day}`));
    }
    expect(tryoutHtml("America/Los_Angeles")).not.toMatch(new RegExp(`Sign-ups open on [^<]*${day}[^,]`));
    expect(programHtml("America/New_York")).not.toContain(program.registration.pendingLabel);
  });
});

describe("a tryout card's sign-up button", () => {
  it("opens the form's own page, ahead of the link", () => {
    const html = tryoutsPage({ signupForm: openForm, action: { kind: "registration", ...link } });
    expect(html).toMatch(/<a [^>]*href="\/signup\/spring"[^>]*>Sign up<\/a>/);
    expect(html).not.toContain(link.href);
    expect(html).toContain("From $25");
  });

  it("says Full, keeps the price and links nowhere when the form is full", () => {
    const html = tryoutsPage({ signupForm: fullForm, status: "closed" });
    expect(html).toMatch(/<span [^>]*>Full<\/span>/);
    expect(html).toContain("This tryout is full.");
    expect(html).toContain("From $25");
    expect(html).not.toContain("/signup/spring");
    expect(html).not.toContain(tryout.closedMessage);
  });

  it("keeps the link and contact buttons when no form is linked", () => {
    const linked = tryoutsPage({ action: { kind: "registration", ...link } });
    expect(linked).toMatch(/<a [^>]*href="https:\/\/register\.example\.test\/form"[^>]*>Register<\/a>/);
    expect(linked).toContain("Third-party registration opens in a new tab.");
    expect(tryoutsPage({ action: { kind: "contact", label: "Contact the club", href: "mailto:club@example.test" } }))
      .toMatch(/<a [^>]*href="mailto:club@example\.test"[^>]*>Contact the club<\/a>/);
    expect(tryoutsPage({ status: "closed" })).toContain(tryout.closedMessage);
  });
});

describe("the form choice in the Programs and Tryouts editors", () => {
  const options = [
    { id: "open", title: "Spring", status: "open" as const },
    { id: "draft", title: "Summer", status: "draft" as const },
    { id: "old", title: "Last year", status: "archived" as const },
  ];

  it("shows only for a club using Sign-ups, or to remove a form that is already linked", () => {
    expect(offersSignupFormChoice({ signups_v2: true }, null)).toBe(true);
    expect(offersSignupFormChoice({}, null)).toBe(false);
    expect(offersSignupFormChoice({ signups_v2: false }, null)).toBe(false);
    expect(offersSignupFormChoice({}, "open")).toBe(true);
  });

  it("leaves archived forms out unless one is linked", () => {
    expect(signupFormChoices(options, null)).toEqual([
      { id: "open", label: "Spring (open)" },
      { id: "draft", label: "Summer (draft)" },
    ]);
    expect(signupFormChoices(options, "old").map((choice) => choice.id)).toEqual(["open", "draft", "old"]);
  });
});
