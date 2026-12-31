import { clubToday, formatClubDate } from "@/lib/club-time";

// TELEMETRY-04: the pure pieces of the Sponsor Insights tab, shared by the
// server reader (lib/telemetry/insights-data.ts) and the dashboard. No I/O.
//
// Visitors are counted per club-local day (a new salt each day), so a sum over
// days is "visitor-days", never "monthly visitors".

export const INSIGHTS_RANGES = [7, 30, 90] as const;
export type InsightsRange = (typeof INSIGHTS_RANGES)[number];
export const DEFAULT_INSIGHTS_RANGE: InsightsRange = 30;

export const INSIGHTS_DIMENSIONS = [
  "path",
  "source",
  "device",
  "country",
  "city",
  "referrer",
  "utm_campaign",
  "utm_source",
] as const;
export type InsightsDimension = (typeof INSIGHTS_DIMENSIONS)[number];

export const INSIGHTS_TOP_LIMIT = 10;
export const REMOVED_SPONSOR_NAME = "Removed sponsor";

/** The ?range= search param as a supported range; anything else is the default. */
export function parseInsightsRange(value: string | string[] | undefined): InsightsRange {
  const raw = Array.isArray(value) ? value[0] : value;
  const parsed = Number(raw);
  return (INSIGHTS_RANGES as readonly number[]).includes(parsed) ? (parsed as InsightsRange) : DEFAULT_INSIGHTS_RANGE;
}

function shiftDate(date: string, days: number): string {
  const [year, month, day] = date.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

/**
 * The club-local days a range covers, oldest first: `range` days ending
 * yesterday in the club's time zone (today is still being counted).
 */
export function insightsWindow(
  range: InsightsRange,
  timeZone: string,
  now: Date = new Date(),
): { start: string; end: string; dates: string[] } {
  const end = shiftDate(clubToday(timeZone, now), -1);
  const start = shiftDate(end, -(range - 1));
  const dates = Array.from({ length: range }, (_, index) => shiftDate(start, index));
  return { start, end, dates };
}

/** Average engaged time in ms, or null when nothing was measured (never a fake 0:00). */
export function averageTimeMs(engagedMs: number, engagedCount: number): number | null {
  if (!Number.isFinite(engagedMs) || !Number.isFinite(engagedCount) || engagedCount <= 0 || engagedMs <= 0) return null;
  return engagedMs / engagedCount;
}

/** A duration as m:ss ("2:05"); 60 minutes and over as h:mm:ss. */
export function formatDuration(ms: number): string {
  const totalSeconds = Math.max(0, Math.round(ms / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = String(totalSeconds % 60).padStart(2, "0");
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, "0")}:${seconds}` : `${minutes}:${seconds}`;
}

/**
 * What a sponsor click is, in the words every sponsor table, figure and report
 * page uses: the rollup counts a click once per visit, and only when that
 * visit saw the sponsor's logo (20261230130000_sponsor_click_view_parity.sql).
 */
export const SPONSOR_CLICKS_LABEL = "Clicks from viewers";
export const SPONSOR_CLICKS_RULE = "A click counts once per visit, and only from a visitor who saw the logo.";

/** "12 clicks from viewers", "1 click from a viewer". */
export function clicksFromViewers(clicks: number): string {
  return clicks === 1 ? "1 click from a viewer" : `${formatCount(clicks)} clicks from viewers`;
}

/** Shown where a click rate would be when the stored numbers cannot give a true one. */
export const CLICK_RATE_NOT_ENOUGH_DATA = "Not enough data";

export type SponsorClickRate =
  | { rate: number; reason: null }
  /** no-logo-views: the logo was not seen. not-enough-data: more clicks than logo views. */
  | { rate: null; reason: "no-logo-views" | "not-enough-data" };

/**
 * The one rule for a sponsor click rate, used by every place that shows one.
 * Clicks are counted at most once per visit that saw the logo, so a rollup day
 * never has more clicks than logo views. Days rolled up before that rule (until
 * they are backfilled) can, and a rate over 100% would not be true, so there
 * is no rate then, never a capped 100%.
 */
export function sponsorClickRate(clicks: number, logoViews: number): SponsorClickRate {
  if (!Number.isFinite(logoViews) || logoViews <= 0) return { rate: null, reason: "no-logo-views" };
  if (!Number.isFinite(clicks) || clicks < 0 || clicks > logoViews) return { rate: null, reason: "not-enough-data" };
  return { rate: clicks / logoViews, reason: null };
}

/** Clicks per logo view, 0..1, or null when there is no true rate to show (see sponsorClickRate). */
export function clickRate(clicks: number, logoViews: number): number | null {
  return sponsorClickRate(clicks, logoViews).rate;
}

/** A click rate for people to read: "4.2%"; "—" when there is none. */
export function formatRate(rate: number | null): string {
  if (rate === null) return "—";
  const percent = rate * 100;
  return `${percent >= 10 || percent === 0 ? percent.toFixed(0) : percent.toFixed(1)}%`;
}

/** The sponsor's saved name, or "Removed sponsor" once its row is gone. */
export function sponsorDisplayName(names: ReadonlyMap<string, string>, sponsorId: string): { name: string; removed: boolean } {
  const name = names.get(sponsorId)?.trim();
  return name ? { name, removed: false } : { name: REMOVED_SPONSOR_NAME, removed: true };
}

/** A rollup's plain club-local date for people to read: "Nov 14". */
export function formatInsightsDate(date: string): string {
  return formatClubDate(date, "short") ?? date;
}

/** A count with thousands separators: "12,345". */
export function formatCount(value: number): string {
  return value.toLocaleString("en-US");
}
