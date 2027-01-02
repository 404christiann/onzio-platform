import { describe, expect, it } from "vitest";
import {
  formatFormDate,
  formatLastDay,
  formatFormMoment,
  formAvailability,
  formDateFromInstant,
  formDateInstant,
  formDatesToCheck,
  isFormDate,
} from "../form-dates";

const EAST = "America/New_York";
const WEST = "America/Los_Angeles";

describe("formDateInstant", () => {
  it.each([
    ["an open day is its first moment", "2027-01-15", "open", EAST, "2027-01-15T05:00:00.000Z"],
    ["a close day runs to the start of the next one", "2027-01-15", "close", EAST, "2027-01-16T05:00:00.000Z"],
    ["another zone, another moment", "2027-01-15", "open", WEST, "2027-01-15T08:00:00.000Z"],
    ["the day clocks go forward starts on standard time", "2027-03-14", "open", EAST, "2027-03-14T05:00:00.000Z"],
    ["and ends 23 hours later", "2027-03-14", "close", EAST, "2027-03-15T04:00:00.000Z"],
    ["the day clocks go back starts on daylight time", "2027-11-07", "open", EAST, "2027-11-07T04:00:00.000Z"],
    ["and ends 25 hours later", "2027-11-07", "close", EAST, "2027-11-08T05:00:00.000Z"],
    ["the last day of the year", "2027-12-31", "close", "UTC", "2028-01-01T00:00:00.000Z"],
    ["a half-hour zone ahead of UTC", "2027-06-01", "open", "Asia/Kolkata", "2027-05-31T18:30:00.000Z"],
    ["the furthest zone ahead", "2027-06-01", "open", "Pacific/Kiritimati", "2027-05-31T10:00:00.000Z"],
    ["the furthest zone behind", "2027-06-01", "open", "Pacific/Pago_Pago", "2027-06-01T11:00:00.000Z"],
    // Clocks jump from midnight to 1:00 AM, so this day has no midnight.
    ["a day with no midnight starts at 1:00 AM", "2024-09-08", "open", "America/Santiago", "2024-09-08T04:00:00.000Z"],
  ] as const)("%s", (_name, date, edge, zone, instant) => {
    expect(formDateInstant(date, edge, zone)).toBe(instant);
    expect(formDateFromInstant(instant, edge, zone)).toBe(date);
  });

  it("gives back the same day for every day of a year, in both edges", () => {
    for (let day = Date.UTC(2027, 0, 1); day < Date.UTC(2028, 0, 1); day += 86_400_000) {
      const date = new Date(day).toISOString().slice(0, 10);
      for (const edge of ["open", "close"] as const) {
        expect(formDateFromInstant(formDateInstant(date, edge, EAST), edge, EAST)).toBe(date);
      }
    }
  });

  it.each(["2027-02-30", "2027-13-01", "1999-12-31", "2100-01-01", "2027-1-5", "", "tomorrow", null, 20270101])("refuses %s", (value) => {
    expect(isFormDate(value)).toBe(false);
    expect(() => formDateInstant(value as string, "open", EAST)).toThrow(RangeError);
  });
});

describe("a stored moment after the club's time zone was corrected", () => {
  const closes = formDateInstant("2027-03-14", "close", WEST);

  it("is no longer a whole day, and shows its real date and time", () => {
    expect(formatFormDate(closes, "close", WEST)).toBe("March 14, 2027");
    expect(formDateFromInstant(closes, "close", EAST)).toBeNull();
    expect(formatFormDate(closes, "close", EAST)).toBe("March 15, 2027, 3:00 AM Eastern Time");
    expect(formatLastDay(closes, WEST)).toBe("through March 14, 2027");
    expect(formatLastDay(closes, EAST)).toBe("until March 15, 2027, 3:00 AM Eastern Time");
    expect(formatFormMoment(closes, WEST)).toBe("March 15, 2027, 12:00 AM Pacific Time");
  });

  it("lists the club's forms with a date still to come, in the old and the new zone", () => {
    const base = { status: "open", archived_at: null, opens_at: null, closes_at: null };
    const now = new Date("2027-02-01T00:00:00Z");
    expect(
      formDatesToCheck(
        [
          { ...base, id: "a", title: "Undated" },
          { ...base, id: "b", title: "Over", closes_at: "2027-01-10T08:00:00+00:00" },
          { ...base, id: "c", title: "Spring", opens_at: "2027-01-05T08:00:00+00:00", closes_at: closes },
        ],
        WEST,
        EAST,
        now,
      ),
    ).toEqual([
      {
        id: "c", title: "Spring", status: "open", archived: false, opens: null,
        closes: { at: closes, was: "March 14, 2027", now: "March 15, 2027, 3:00 AM Eastern Time" },
      },
    ]);
  });
});

describe("formAvailability", () => {
  const now = new Date("2027-03-10T12:00:00Z");
  const form = { status: "open", archived: false, opensAt: null, closesAt: null } as const;
  const [before, exactly, after] = ["2027-03-10T11:59:59.999Z", "2027-03-10T12:00:00.000Z", "2027-03-10T12:00:00.001Z"];

  it.each([
    ["no dates", form, "open"],
    ["opens in a moment", { ...form, opensAt: after }, "scheduled"],
    ["opens right now", { ...form, opensAt: exactly }, "open"],
    ["closes in a moment", { ...form, closesAt: after }, "open"],
    ["closes right now, cron not run", { ...form, closesAt: exactly }, "closed_by_date"],
    ["closed earlier, cron not run", { ...form, closesAt: before }, "closed_by_date"],
    ["closed, cron run", { ...form, status: "closed", closesAt: before }, "closed"],
    ["closed by hand before its open date", { ...form, status: "closed", opensAt: after }, "closed"],
    ["a draft stays a draft", { ...form, status: "draft", opensAt: before }, "draft"],
    ["archived wins", { ...form, status: "closed", archived: true }, "archived"],
  ] as const)("%s", (_name, input, expected) => {
    expect(formAvailability(input, now)).toBe(expected);
  });
});
