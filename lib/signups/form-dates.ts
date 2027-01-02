import { clubTimeZoneOrDefault, clubToday, formatClubDate, formatClubTime, type ClubDateStyle } from "@/lib/club-time";
import type { FormStatus } from "@/lib/signups/forms-schema";

// A sign-up form's open and close dates. Staff pick whole days in the club's calendar; the database stores the
// moments (onzio.forms.opens_at and closes_at, 20270102120000_signups_open_close_dates.sql). formDateInstant is
// the only place a day becomes a moment, and only the server calls it: the browser sends days, never moments.
// The database decides who can sign up; everything here only says so on a screen.

const DAY_MS = 86_400_000;
const MINUTE_MS = 60_000;
const DATE_SHAPE = /^(20\d{2})-(\d{2})-(\d{2})$/;

/** A real calendar day, "YYYY-MM-DD", from 2000 to 2099. */
export function isFormDate(value: unknown): value is string {
  if (typeof value !== "string" || !DATE_SHAPE.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

/**
 * The first moment of a day in the club's zone. Searched rather than computed from an offset, because some
 * zones change their clocks at midnight, and that day starts at 1:00 AM.
 */
function startOfDay(date: string, timeZone: string): Date {
  const utcMidnight = Date.parse(`${date}T00:00:00Z`);
  // No zone is more than 14 hours from UTC, so the day starts inside this window.
  let before = utcMidnight / MINUTE_MS - 16 * 60;
  let atOrAfter = utcMidnight / MINUTE_MS + 16 * 60;
  while (atOrAfter - before > 1) {
    const middle = Math.floor((before + atOrAfter) / 2);
    if (clubToday(timeZone, new Date(middle * MINUTE_MS)) >= date) atOrAfter = middle;
    else before = middle;
  }
  return new Date(atOrAfter * MINUTE_MS);
}

export type FormDateEdge = "open" | "close";

/**
 * The moment to store for a picked day: the start of the open day, or the end of the close day, which is the
 * start of the day after. Throws for a value that is not a day.
 */
export function formDateInstant(date: string, edge: FormDateEdge, timeZone: string): string {
  if (!isFormDate(date)) throw new RangeError("Not a calendar date");
  const zone = clubTimeZoneOrDefault(timeZone);
  return startOfDay(edge === "open" ? date : addDays(date, 1), zone).toISOString();
}

/**
 * The day staff picked, read back from the stored moment. Null when the moment is not the edge of a day in this
 * zone, which happens when the club's time zone was corrected after the day was picked.
 */
export function formDateFromInstant(instant: string, edge: FormDateEdge, timeZone: string): string | null {
  const at = new Date(instant);
  if (Number.isNaN(at.getTime())) return null;
  const zone = clubTimeZoneOrDefault(timeZone);
  const date = edge === "open" ? clubToday(zone, at) : clubToday(zone, new Date(at.getTime() - 1));
  return isFormDate(date) && Date.parse(formDateInstant(date, edge, zone)) === at.getTime() ? date : null;
}

/** The zone's everyday name, such as "Eastern Time". */
export function timeZoneLabel(timeZone: string): string {
  const zone = clubTimeZoneOrDefault(timeZone);
  const part = new Intl.DateTimeFormat("en-US", { timeZone: zone, timeZoneName: "longGeneric" })
    .formatToParts(new Date())
    .find((item) => item.type === "timeZoneName");
  return part?.value ?? zone;
}

/** A stored moment in full, such as "March 15, 2027, 3:00 AM Eastern Time". */
export function formatFormMoment(instant: string, timeZone: string): string {
  const at = new Date(instant);
  const zone = clubTimeZoneOrDefault(timeZone);
  const time = new Intl.DateTimeFormat("en-GB", { timeZone: zone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(at);
  return `${formatClubDate(clubToday(zone, at), "long")}, ${formatClubTime(time)} ${timeZoneLabel(zone)}`;
}

/** What a screen calls a stored date: the day, "March 14, 2027", or the full moment when it is not a whole day. */
export function formatFormDate(instant: string, edge: FormDateEdge, timeZone: string, style: ClubDateStyle = "long"): string {
  const date = formDateFromInstant(instant, edge, timeZone);
  return (date && formatClubDate(date, style)) ?? formatFormMoment(instant, timeZone);
}

export type FormDates = { opensAt: string | null; closesAt: string | null };

/**
 * "through March 14, 2027", or "until March 15, 2027, 3:00 AM Eastern Time" for a moment that is not the end of a day:
 * that one already names its time and zone, and the form closes at it.
 */
export function formatLastDay(closesAt: string, timeZone: string, style: ClubDateStyle = "long"): string {
  const word = formDateFromInstant(closesAt, "close", timeZone) === null ? "until" : "through";
  return `${word} ${formatFormDate(closesAt, "close", timeZone, style)}`;
}

/** Where a form stands for families, before its programs, tryouts and spots are considered. */
export type FormAvailability = "draft" | "scheduled" | "open" | "closed" | "closed_by_date" | "archived";

/**
 * The stored status read together with the dates, by the rule onzio_private.form_accepting enforces. A form past
 * its close date is closed even while it is still stored as open: the daily cron only catches the status up.
 */
export function formAvailability(
  form: FormDates & { status: FormStatus; archived: boolean },
  now: Date = new Date(),
): FormAvailability {
  if (form.archived) return "archived";
  if (form.status === "draft") return "draft";
  if (form.status === "closed") return "closed";
  if (form.closesAt !== null && Date.parse(form.closesAt) <= now.getTime()) return "closed_by_date";
  if (form.opensAt !== null && Date.parse(form.opensAt) > now.getTime()) return "scheduled";
  return "open";
}

/** One form in the operator script's list after a club's time zone changes. */
export type FormDateToCheck = {
  id: string;
  title: string;
  status: string;
  archived: boolean;
  opens: { at: string; was: string; now: string } | null;
  closes: { at: string; was: string; now: string } | null;
};

/**
 * The forms with an open or close date still to come, with how each date reads in the old and the new zone. The
 * stored moments do not move when the zone changes, so staff may want to pick these days again.
 */
export function formDatesToCheck(
  forms: readonly { id: string; title: string; status: string; archived_at: string | null; opens_at: string | null; closes_at: string | null }[],
  oldZone: string,
  newZone: string,
  now: Date = new Date(),
): FormDateToCheck[] {
  const upcoming = (instant: string | null, edge: FormDateEdge) =>
    instant !== null && Date.parse(instant) > now.getTime()
      ? { at: instant, was: formatFormDate(instant, edge, oldZone), now: formatFormDate(instant, edge, newZone) }
      : null;
  return forms
    .map((form) => ({
      id: form.id,
      title: form.title,
      status: form.status,
      archived: form.archived_at !== null,
      opens: upcoming(form.opens_at, "open"),
      closes: upcoming(form.closes_at, "close"),
    }))
    .filter((form) => form.opens !== null || form.closes !== null);
}
