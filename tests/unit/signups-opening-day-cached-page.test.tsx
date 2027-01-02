/** @vitest-environment jsdom */
import { act, type ReactElement } from "react";
import { hydrateRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase", () => ({ supabase: {} }));

import AcademyProgramDetailPage from "@/components/sites/diverse-city/AcademyProgramDetailPage";
import AcademyTryoutsPage from "@/components/sites/diverse-city/AcademyTryoutsPage";
import { resolveProgramRegistration } from "@/lib/program-content";
import type { ProgramContent, TryoutContent } from "@/lib/queries";

// Program and tryout pages are cached. On the day a form opens, the first visitor after a quiet spell gets the copy
// made before it opened, so the page itself has to notice that the moment has passed.

const OPENS_AT = "2027-04-01T04:00:00.000Z";
const signupForm = { href: "/signup/spring", label: "Sign up", full: false };
const program: ProgramContent = {
  id: "program-1", slug: "academy", navLabel: "Academy", displayTitle: "Youth Academy", kicker: "", summary: "",
  body: "", highlights: [], layoutVariant: "statement_band", heroMediaUrl: "", detailMediaUrl: "",
  externalCta: null, signupForm: null, signUpsClosed: false, contactCta: null,
  registration: resolveProgramRegistration({ registration_enabled: true }), media: [], sortOrder: 0,
  signUpsOpenAt: OPENS_AT, onceOpen: { signupForm },
};
const tryout: TryoutContent = {
  id: "tryout-1", programId: null, status: "upcoming", closedByDate: false, eyebrow: "", headline: "Spring tryouts",
  intro: "", heroMediaUrl: "", eligibilityCopy: "", whatToExpectCopy: "", preparationCopy: "", eventDate: null,
  location: "", costText: "", closedMessage: "", sortOrder: 0, action: null, signupForm: null,
  signUpsOpenAt: OPENS_AT, onceOpen: { status: "open", costText: "From $25", signupForm },
};
const pages: [string, ReactElement][] = [
  ["program", <AcademyProgramDetailPage key="p" program={program} />],
  ["tryouts", <AcademyTryoutsPage key="t" tryouts={[tryout]} />],
];

let root: Root;
const problems: unknown[] = [];
const link = () => document.querySelector('a[href="/signup/spring"]');
const text = () => document.body.textContent!;

/** The copy made a day before the form opened, loaded by a visitor at `now`. */
async function visit(page: ReactElement, now: string) {
  vi.setSystemTime(new Date(Date.parse(OPENS_AT) - 86_400_000));
  const host = document.body.appendChild(document.createElement("div"));
  host.innerHTML = renderToString(page);
  expect(text()).toContain("Sign-ups open on");
  expect(link()).toBeNull();
  vi.setSystemTime(new Date(now));
  await act(async () => { root = hydrateRoot(host, page, { onRecoverableError: (error) => problems.push(error) }); });
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  problems.length = 0;
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
});

afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = "";
  vi.useRealTimers();
});

it.each(pages)("shows the sign-up button on an outdated %s page once the form is open", async (name, page) => {
  await visit(page, "2027-04-01T09:00:00.000Z");
  expect(link()?.textContent).toBe("Sign up");
  expect(text()).not.toContain("Sign-ups open on");
  expect(text()).not.toMatch(/upcoming|not taking sign-ups/i);
  if (name === "tryouts") expect(text()).toContain("From $25");
  expect(problems).toEqual([]);
});

it.each(pages)("keeps the date on the %s page until then, and switches a page left open", async (_name, page) => {
  await visit(page, "2027-04-01T03:59:00.000Z");
  expect(text()).toContain("Sign-ups open on");
  expect(link()).toBeNull();
  await act(async () => { vi.advanceTimersByTime(60_000); });
  expect(link()?.textContent).toBe("Sign up");
  expect(text()).not.toContain("Sign-ups open on");
});

it("doesn't switch early when the date is further away than a timer can hold", async () => {
  await visit(pages[1][1], "2027-02-01T00:00:00.000Z");
  await act(async () => { vi.advanceTimersByTime(1_000); });
  expect(link()).toBeNull();
});
