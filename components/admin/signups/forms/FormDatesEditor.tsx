import { ADMIN_INPUT_CLASS, ADMIN_LABEL_CLASS } from "@/components/admin/form-styles";
import { Button } from "@/components/ui/button";
import {
  formatFormMoment,
  formDateFromInstant,
  timeZoneLabel,
  type FormAvailability,
  type FormDateEdge,
  type FormDates,
} from "@/lib/signups/form-dates";
import type { FormDraft } from "@/lib/signups/forms-schema";

import { BuilderSection, InlineNotice } from "./builder-ui";

type DateChanges = Pick<FormDraft, "open_date" | "close_date">;

function DateField({
  edge,
  label,
  help,
  picked,
  stored,
  timeZone,
  disabled,
  invalid,
  onChange,
}: {
  edge: FormDateEdge;
  label: string;
  help: string;
  /** The day in the draft: undefined while staff have not touched it. */
  picked: string | null | undefined;
  stored: string | null;
  timeZone: string;
  disabled: boolean;
  invalid: boolean;
  onChange: (date: string | null | undefined) => void;
}) {
  const storedDate = stored ? formDateFromInstant(stored, edge, timeZone) : null;
  const value = picked === undefined ? storedDate : picked;
  // Saved under another time zone: no whole day to show, so say the real moment and ask for the day again.
  const offDay = stored !== null && storedDate === null && picked === undefined;
  const id = `form-${edge}-date`;

  // The saved day again is no change at all, so the stored moment is left alone.
  function pick(date: string | null) {
    onChange(date === storedDate && (date !== null || stored === null) ? undefined : date);
  }

  return (
    <div>
      <label htmlFor={id} className={ADMIN_LABEL_CLASS}>{label}</label>
      <div className="flex items-center gap-2">
        <input
          id={id}
          type="date"
          min="2000-01-01"
          max="2099-12-31"
          className={`${ADMIN_INPUT_CLASS} min-h-11 min-w-0 flex-1`}
          value={value ?? ""}
          disabled={disabled}
          aria-invalid={invalid || undefined}
          aria-describedby={`${id}-help`}
          onChange={(event) => pick(event.target.value || null)}
        />
        {(value !== null || offDay) && !disabled && (
          <Button type="button" variant="outline" className="min-h-11" aria-label={`Clear ${label.toLowerCase()}`} onClick={() => pick(null)}>
            Clear
          </Button>
        )}
      </div>
      <span id={`${id}-help`} className="mt-1 block text-xs text-muted-foreground">{help}</span>
      {offDay && (
        <div className="mt-2">
          <InlineNotice tone="warning">
            {`Set to ${formatFormMoment(stored, timeZone)}, because the club's time zone changed. Pick the day again to fix it.`}
          </InlineNotice>
        </div>
      )}
    </div>
  );
}

/** The first and last day families can sign up. The browser only ever sends days; the server works out the moments. */
export function FormDatesEditor({
  draft,
  stored,
  availability,
  timeZone,
  disabled,
  issueFor,
  onChange,
}: {
  draft: DateChanges;
  stored: FormDates;
  availability: FormAvailability;
  timeZone: string;
  disabled: boolean;
  issueFor: (path: string) => string | undefined;
  onChange: (changes: DateChanges) => void;
}) {
  return (
    <BuilderSection
      title="Open and close dates"
      description={`Optional. Whole days in the club's time zone (${timeZoneLabel(timeZone)}). The dates limit a published form; they never publish a draft.`}
    >
      {availability === "closed_by_date" && (
        <InlineNotice tone="info">
          The close date has passed, so this form is closed. To take sign-ups again, move or clear the close date, save, then
          publish the form.
        </InlineNotice>
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        <DateField
          edge="open"
          label="Open date"
          help="Sign-ups start at the beginning of this day."
          picked={draft.open_date}
          stored={stored.opensAt}
          timeZone={timeZone}
          disabled={disabled}
          invalid={Boolean(issueFor("open_date"))}
          onChange={(open_date) => onChange({ open_date })}
        />
        <DateField
          edge="close"
          label="Close date"
          help="The last day families can sign up."
          picked={draft.close_date}
          stored={stored.closesAt}
          timeZone={timeZone}
          disabled={disabled}
          invalid={Boolean(issueFor("close_date"))}
          onChange={(close_date) => onChange({ close_date })}
        />
      </div>
    </BuilderSection>
  );
}
