import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { ADMIN_INPUT_CLASS } from "@/components/admin/form-styles";
import { adminImageRules } from "@/components/admin/ui/adminImageFiles";

const read = (path: string) =>
  readFileSync(resolve(process.cwd(), path), "utf8");

const SCHEDULE_ADMIN = "app/admin/(protected)/schedule/page.tsx";

function section(source: string, start: string, end: string): string {
  const startIndex = source.indexOf(start);
  const endIndex = source.indexOf(end, startIndex + start.length);

  expect(startIndex, `Missing section start: ${start}`).toBeGreaterThanOrEqual(0);
  expect(endIndex, `Missing section end: ${end}`).toBeGreaterThan(startIndex);
  return source.slice(startIndex, endIndex);
}

function count(source: string, value: string): number {
  return source.split(value).length - 1;
}

describe("admin schedule match editor UX", () => {
  const schedule = read(SCHEDULE_ADMIN) + read("components/admin/schedule/ScheduleMatchForm.tsx") + read("components/admin/schedule/schedule-model.ts");
  const panel = section(schedule, "<AdminDialog open={panelOpen}", "</AdminDialog>");
  const panelProps = panel.slice(0, panel.indexOf("<MatchForm"));
  const panelBody = panel.slice(panel.indexOf("<MatchForm"));
  const matchForm = section(
    schedule,
    "export function MatchForm(",
    "function OpponentLogoUpload",
  );
  const matchFormSection = schedule.slice(
    schedule.indexOf("function MatchFormSection("),
  );
  const field = schedule.slice(schedule.indexOf("function Field("));

  it("gives the schedule editor a wider dialog with fixed actions", () => {
    expect(panelProps).toContain('size="md"');
    expect(panelProps).toContain("footer={");
    expect(panelProps).toContain('role="alert"');
    expect(panelProps).toContain("Delete");
    expect(panelProps).toContain("Cancel");
    expect(panelProps).toContain("<AdminSaveButton");

    expect(panelBody).not.toContain('role="alert"');
    expect(panelBody).not.toContain(">Delete<");
    expect(panelBody).not.toContain(">Cancel<");
    expect(panelBody).not.toContain("handleSaveEdit");
  });

  it("uses the shared responsive fixed footer and approved delete confirmation", () => {
    expect(panelProps).toContain("<AdminDialogFooter");
    expect(panelProps).toContain("<AdminSaveButton");
    expect(panelProps).toContain('className="min-h-11"');
    expect(schedule).toContain("<AdminConfirmDialog");
    expect(schedule).toContain('title="Delete this match?" destructive');
    expect(schedule).toContain('supabase.from("matches").delete().eq("id", id)');
    expect(schedule).not.toMatch(/Save\s?Feedback/i);
  });

  it("presents the form as five ordered, semantically labelled sections", () => {
    expect(matchFormSection).toContain("<section");
    expect(matchFormSection).toContain("aria-labelledby={id}");
    expect(matchFormSection).toContain("id={id}");

    const orderedSections = [
      'title="Match details"',
      'title="Opponent"',
      'title="Venue"',
      'title="Result"',
      'title="Presented by"',
    ];
    let previousIndex = -1;
    for (const title of orderedSections) {
      const index = matchForm.indexOf(title);
      expect(index, `${title} should be present`).toBeGreaterThan(previousIndex);
      previousIndex = index;
    }

    for (const headingId of [
      "match-details-heading",
      "opponent-heading",
      "venue-heading",
      "result-heading",
      "sponsor-heading",
    ]) {
      expect(matchForm).toContain(`id="${headingId}"`);
    }
    expect(matchForm).toContain(
      "Leave both scores blank until the match is played.",
    );
  });

  it("uses mobile-first fields with deliberate tablet and desktop groupings", () => {
    expect(matchForm).toContain('className="relative space-y-8"');
    expect(
      count(matchForm, "grid grid-cols-1 gap-4 sm:grid-cols-2"),
    ).toBeGreaterThanOrEqual(3);
    expect(matchForm).toContain("sm:col-span-2");
    expect(matchForm).toContain(
      "grid grid-cols-1 gap-4 sm:grid-cols-[minmax(0,1fr)_10rem]",
    );
  });

  it("associates every visible field label with a stable control id", () => {
    expect(field).toContain("id: string;");
    expect(field).toContain("<label");
    expect(field).toContain("htmlFor={id}");

    for (const controlId of [
      "match-season",
      "match-home-away",
      "match-date",
      "match-time",
      "match-competition",
      "match-opponent",
      "match-opponent-short-name",
      "match-venue",
      "match-address",
      "match-city",
      "match-state",
      "match-club-score",
      "match-opponent-score",
      "match-sponsor-name",
      "match-sponsor-link",
    ]) {
      expect(
        count(matchForm, `id="${controlId}"`),
        `${controlId} should connect its Field label and control`,
      ).toBeGreaterThanOrEqual(2);
    }

    for (const uploadId of ["match-opponent-logo", "match-sponsor-logo"]) {
      expect(matchForm).toContain(`<div className="sm:col-span-2">`);
      expect(matchForm).toContain(`inputId="${uploadId}"`);
    }
    expect(schedule).toContain("<AdminImageField");
  });

  it("keeps date and media actions usable as touch targets", () => {
    // The date button is drawn like the text boxes beside it, which carry the full-width 44px target.
    expect(matchForm).toMatch(/id="match-date"[^>]*?render=\{<Button variant="outline" \/>\}\s*className=\{cn\(ADMIN_INPUT_CLASS,/);
    expect(ADMIN_INPUT_CLASS).toMatch(/^min-h-11 w-full /);
    expect(schedule).toContain('<AdminImageField');
    expect(schedule).toContain('size={64}');
    // The logo fields take the graphic rules from lib/media-rules.ts (PNG or WebP, 5 MB), not a copy of them.
    expect(schedule).toContain('{...adminImageRules("graphic")}');
    expect(adminImageRules("graphic")).toEqual({ allowedTypes: ["image/png", "image/webp"], maxBytes: 5 * 1024 * 1024 });
    expect(schedule).toContain('label="Opponent logo"');
    expect(schedule).toContain('label="Sponsor logo"');
    expect(schedule).toContain('uploadPhoto(files[0], bucket, folder)');
  });

  it("keeps add and edit on the same form and mutation boundaries", () => {
    expect(panelBody).toContain("form={panelForm}");
    expect(panelBody).toContain("onChange={panelOnChange}");
    expect(panelBody).toContain("seasons={seasons}");
    expect(panelBody).toContain("cleanupDraftUploads={!editingId && !createdMatchId}");
    expect(panelProps).toContain("destructive={editingId ?");
    expect(schedule).toContain("handleDelete(editingId)");
  });

  it("keeps the presented-by section behind the existing template gate", () => {
    expect(matchForm).toContain(
      "const hidesMatchSponsorFields = schedulePolicy?.showMatchSponsorFields === false;",
    );
    const sponsorGateStart = matchForm.indexOf("{!hidesMatchSponsorFields && (");
    expect(sponsorGateStart).toBeGreaterThanOrEqual(0);
    const sponsorGate = matchForm.slice(sponsorGateStart);
    expect(sponsorGate).toContain('title="Presented by"');
    expect(sponsorGate).toContain('id="sponsor-heading"');
  });
});
