import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { FormBuilder } from "@/components/admin/signups/forms/FormBuilder";
import { FormsList } from "@/components/admin/signups/forms/FormsList";
import { formAvailability } from "@/lib/signups/form-dates";
import { EMPTY_FORM_DRAFT, type FormStatus } from "@/lib/signups/forms-schema";
import type { FormDetail, FormSummary } from "@/lib/signups/forms-service";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => undefined, refresh: () => undefined }) }));
vi.mock("@/components/admin/ui/useUnsavedGuard", () => ({ useUnsavedGuard: () => undefined }));

const ORIGIN = "https://alpha.example.test";

function summary(id: string, slug: string, status: FormStatus, archived = false): FormSummary {
  return {
    id,
    slug,
    title: `Form ${slug}`,
    kind: "camp",
    status,
    opensAt: null,
    closesAt: null,
    availability: formAvailability({ status, archived, opensAt: null, closesAt: null }),
    capacity: null,
    collectPayment: false,
    archived,
    revision: 1,
    updatedAt: null,
  };
}

function detail(status: FormStatus, archived = false): FormDetail {
  return {
    id: "00000000-0000-4000-8000-000000000001",
    revision: 3,
    status,
    archived,
    closedAt: null,
    opensAt: null,
    closesAt: null,
    availability: formAvailability({ status, archived, opensAt: null, closesAt: null }),
    closeDatePassed: false,
    draft: { ...EMPTY_FORM_DRAFT, slug: "fall-camp", title: "Fall camp" },
    referencedPriceIds: [],
  };
}

function renderList(forms: FormSummary[]) {
  return renderToStaticMarkup(createElement(FormsList, { forms, canEdit: true, publicOrigin: ORIGIN, timeZone: "America/New_York" }));
}

function renderBuilder(mode: "create" | "edit", initial: FormDetail | null) {
  return renderToStaticMarkup(
    createElement(FormBuilder, { mode, initial, paymentMethods: [], waivers: [], canEdit: true, publicOrigin: ORIGIN, timeZone: "America/New_York" }),
  );
}

describe("sign-ups public form link: forms list", () => {
  it("shows the /signup/<slug> path, never the bare slug", () => {
    const html = renderList([summary("form-open", "fall-camp", "open")]);
    expect(html).toContain("/signup/fall-camp");
    expect(html).not.toContain("· /fall-camp");
  });

  it("renders copy and open actions for an open, non-archived form", () => {
    const html = renderList([summary("form-open", "fall-camp", "open")]);
    expect(html).toContain("Copy public link");
    expect(html).toMatch(
      /<a href="https:\/\/alpha\.example\.test\/signup\/fall-camp" target="_blank" rel="noopener noreferrer"[^>]*>Open public form<\/a>/,
    );
  });

  const notLive: { name: string; form: FormSummary }[] = [
    { name: "draft", form: summary("form-draft", "alpha", "draft") },
    { name: "closed", form: summary("form-closed", "alpha", "closed") },
    { name: "archived open", form: summary("form-archived", "alpha", "open", true) },
    { name: "archived closed", form: summary("form-archived-closed", "alpha", "closed", true) },
  ];
  it.each(notLive)("renders no actions for a $name form", ({ form }) => {
    const html = renderList([form]);
    expect(html).not.toContain("Copy public link");
    expect(html).not.toContain("Open public form");
    expect(html).not.toContain('target="_blank"');
  });

  it("keeps the actions outside the row's editor link", () => {
    const html = renderList([summary("form-open", "fall-camp", "open")]);
    const hrefAt = html.indexOf('href="/admin/signups/forms/form-open"');
    expect(hrefAt).toBeGreaterThanOrEqual(0);
    const editorStart = html.lastIndexOf("<a", hrefAt);
    expect(editorStart).toBeGreaterThanOrEqual(0);
    const editorEnd = html.indexOf("</a>", editorStart);
    const editorLink = html.slice(editorStart, editorEnd);
    expect(editorLink).not.toContain("<button");
    expect(editorLink.slice(1)).not.toContain("<a");
    expect(html.indexOf("Copy public link")).toBeGreaterThan(editorEnd);
    expect(html.indexOf("Open public form")).toBeGreaterThan(editorEnd);
  });
});

describe("sign-ups public form link: form builder", () => {
  it("shows the public link card with the saved slug for a saved open form", () => {
    const html = renderBuilder("edit", detail("open"));
    expect(html).toContain("data-signups-public-link-card");
    expect(html).toContain('value="https://alpha.example.test/signup/fall-camp"');
    expect(html).toContain('href="https://alpha.example.test/signup/fall-camp"');
    expect(html).toContain("Copy public link");
    expect(html).toContain("Public link: <span");
    expect(html).not.toContain("Save your changes to update the public link.");
  });

  const noCard: { name: string; mode: "create" | "edit"; initial: FormDetail | null }[] = [
    { name: "create mode", mode: "create", initial: null },
    { name: "a draft form", mode: "edit", initial: detail("draft") },
    { name: "a closed form", mode: "edit", initial: detail("closed") },
    { name: "an archived form", mode: "edit", initial: detail("open", true) },
  ];
  it.each(noCard)("renders no card for $name", ({ mode, initial }) => {
    const html = renderBuilder(mode, initial);
    expect(html).not.toContain("data-signups-public-link-card");
    expect(html).not.toContain("Copy public link");
    expect(html).not.toContain("Open public form");
  });
});

describe("sign-ups public form link: source checks", () => {
  const root = process.cwd();
  const read = (file: string) => readFileSync(path.join(root, file), "utf8");
  const clientFiles = [
    "components/admin/signups/forms/PublicFormLinkActions.tsx",
    "components/admin/signups/forms/FormBuilder.tsx",
  ];
  const pages = [
    "app/admin/(protected)/signups/(builder)/forms/page.tsx",
    "app/admin/(protected)/signups/(builder)/forms/[formId]/page.tsx",
    "app/admin/(protected)/signups/(builder)/forms/new/page.tsx",
  ];
  const changed = [
    ...clientFiles,
    ...pages,
    "components/admin/signups/forms/FormsList.tsx",
    "lib/signups/public-form-link.ts",
  ];

  it("adds no effects to the client components", () => {
    for (const file of clientFiles) {
      expect(read(file), file).not.toMatch(/\buse(Layout|Insertion)?Effect\b/);
    }
  });

  it("computes the public origin with verifiedClubRequestOrigin on every page", () => {
    for (const file of pages) {
      expect(read(file), file).toMatch(/verifiedClubRequestOrigin\(\{/);
      expect(read(file), file).toContain("publicOrigin={publicOrigin}");
    }
  });

  it("uses no service role in the changed files", () => {
    for (const file of changed) {
      expect(read(file), file).not.toMatch(/service_role|supabase-service-role/);
    }
  });

  it("keeps the link helper free of window and env reads", () => {
    const source = read("lib/signups/public-form-link.ts");
    expect(source).not.toMatch(/\bwindow\b|process\.env|server-only/);
  });
});

describe("sign-ups open and close dates on the admin screens", () => {
  const dated = (opensAt: string | null, closesAt: string | null) => {
    const dates = { opensAt, closesAt };
    return {
      form: { ...summary("form-dated", "fall-camp", "open"), ...dates, availability: formAvailability({ status: "open", archived: false, ...dates }) },
      detail: { ...detail("open"), ...dates, availability: formAvailability({ status: "open", archived: false, ...dates }) },
    };
  };

  it("labels a form past its close date as closed before the cron has run, and stops offering its link", () => {
    const { form, detail: loaded } = dated(null, "2027-01-02T05:00:00+00:00");
    const past = { ...form, availability: "closed_by_date" as const };
    expect(renderList([past])).toContain("Closed by date");
    expect(renderList([past])).toContain("Last day: January 1, 2027");
    expect(renderList([past])).not.toContain("Copy public link");
    const html = renderBuilder("edit", { ...loaded, availability: "closed_by_date", closeDatePassed: true });
    expect(html).toContain("Closed by date");
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Publish form<\/button>/);
    expect(html).not.toContain(">Close form<");
  });

  it("says when a published form opens, and keeps its link", () => {
    const { form, detail: loaded } = dated("2090-03-01T05:00:00+00:00", null);
    expect(renderList([form])).toContain("Opens later");
    expect(renderList([form])).toContain("First day: March 1, 2090");
    expect(renderList([form])).toContain("Copy public link");
    const html = renderBuilder("edit", loaded);
    expect(html).toContain("Sign-ups open on March 1, 2090.");
    expect(html).toContain('value="2090-03-01"');
  });

  it("shows the real moment of a date saved under another time zone, and asks for the day again", () => {
    const html = renderBuilder("edit", dated(null, "2090-03-15T07:00:00+00:00").detail);
    expect(html).toContain("March 15, 2090, 3:00 AM Eastern Time");
    expect(html).toContain("Pick the day again");
    expect(html).not.toContain('value="2090-03-1');
  });
});
