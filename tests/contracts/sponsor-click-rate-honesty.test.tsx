import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SponsorReport } from "@/components/admin/insights-report/SponsorReport";
import { SponsorTable } from "@/components/admin/insights/classic/SponsorTable";
import { sponsorSummary } from "@/components/admin/insights/classic/sponsor-lines";
import { CLICK_RATE_NOT_ENOUGH_DATA, clickRate, formatRate, sponsorClickRate } from "@/lib/telemetry/insights-math";
import { buildMonthlyReport, type SponsorListing, type SponsorRow } from "@/lib/telemetry/report-data";

// Sponsor click/view parity, report side. Rollup days written since
// 20261230130000_sponsor_click_view_parity.sql never have more clicks than logo views, so neither does
// any month built from them. Days rolled up before it (until the backfill) still can; for those no
// click rate is shown (never over 100%, never a capped 100%), with "Not enough data" and the raw counts.

const ZONE = "America/Los_Angeles";
const NOW = new Date("2026-12-20T20:00:00Z");
const SPONSOR_A = "22222222-aaaa-4aaa-8aaa-000000000001";
const SPONSOR_B = "22222222-aaaa-4aaa-8aaa-000000000002";
const LISTED: SponsorListing[] = [
  { id: SPONSOR_A, name: "Sponsor A", logo_url: null },
  { id: SPONSOR_B, name: "Sponsor B", logo_url: null },
];

function build(sponsorRows: SponsorRow[], sponsor = "all") {
  return buildMonthlyReport({ month: "2026-12", sponsor, timeZone: ZONE, now: NOW, totals: [], sponsorRows, sponsors: LISTED, matches: [] });
}

/** Every percentage in the markup, as a number. */
function percents(html: string): number[] {
  return [...html.matchAll(/(\d+(?:\.\d+)?)%/g)].map((match) => Number(match[1]));
}

function renderReport(sponsorRows: SponsorRow[], sponsor = "all"): string {
  const report = build(sponsorRows, sponsor);
  return renderToStaticMarkup(
    <SponsorReport
      report={report}
      summary={sponsorSummary(build(sponsorRows), LISTED)}
      clubName="Test club"
      clubLogoUrl=""
      months={[{ value: "2026-12", label: "December 2026" }]}
      month="2026-12"
      sponsors={[{ value: "all", label: "All sponsors" }]}
      sponsor={sponsor}
    />,
  );
}

describe("sponsorClickRate", () => {
  it("is the true rate when clicks are within logo views", () => {
    expect(sponsorClickRate(1, 4)).toEqual({ rate: 0.25, reason: null });
    expect(sponsorClickRate(0, 10)).toEqual({ rate: 0, reason: null });
    expect(sponsorClickRate(7, 7)).toEqual({ rate: 1, reason: null });
  });
  it("has no rate without logo views", () => {
    expect(sponsorClickRate(0, 0)).toEqual({ rate: null, reason: "no-logo-views" });
    expect(sponsorClickRate(5, 0)).toEqual({ rate: null, reason: "no-logo-views" });
  });
  it("has no rate, never a capped one, when the stored clicks exceed logo views", () => {
    expect(sponsorClickRate(131, 100)).toEqual({ rate: null, reason: "not-enough-data" });
    expect(clickRate(131, 100)).toBeNull();
    expect(formatRate(clickRate(131, 100))).toBe("—");
  });
});

describe("report invariant under the new rule", () => {
  it("a month of rollup days with clicks <= logo views has clicks <= logo views and a rate of at most 100%", () => {
    // Deterministic pseudo-random days; each day obeys the rollup guarantee.
    let seed = 7;
    const next = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const rows: SponsorRow[] = [];
    for (let day = 1; day <= 19; day += 1) {
      for (const sponsor_id of [SPONSOR_A, SPONSOR_B]) {
        const logo_views = Math.floor(next() * 40);
        rows.push({ local_date: `2026-12-${String(day).padStart(2, "0")}`, sponsor_id, logo_views, logo_viewers: Math.ceil(logo_views / 2), clicks: Math.floor(next() * (logo_views + 1)) });
      }
    }
    const report = build(rows);
    const summary = sponsorSummary(report, LISTED);
    for (const page of report.pages) {
      expect(page.totals.clicks).toBeLessThanOrEqual(page.totals.logoViews);
      expect(page.totals.clickRate ?? 0).toBeLessThanOrEqual(1);
    }
    expect(summary.clicks).toBeLessThanOrEqual(summary.logoViews);
    expect(summary.clickRate ?? 0).toBeLessThanOrEqual(1);
    const html = renderReport(rows);
    expect(Math.max(...percents(html))).toBeLessThanOrEqual(100);
    expect(html).not.toContain(CLICK_RATE_NOT_ENOUGH_DATA);
  });
});

describe("stored rows from the old rule (more clicks than logo views)", () => {
  // Sponsor A: an old-rule month, 100 logo views and 131 clicks. Sponsor B: consistent, 4 of 40.
  const OLD: SponsorRow[] = [
    { local_date: "2026-12-02", sponsor_id: SPONSOR_A, logo_views: 60, logo_viewers: 40, clicks: 90 },
    { local_date: "2026-12-03", sponsor_id: SPONSOR_A, logo_views: 40, logo_viewers: 30, clicks: 41 },
    { local_date: "2026-12-03", sponsor_id: SPONSOR_B, logo_views: 40, logo_viewers: 30, clicks: 4 },
  ];

  it("gives the report no click rate for that sponsor and keeps the raw counts", () => {
    const page = build(OLD, SPONSOR_A).pages[0];
    expect(page.totals).toMatchObject({ logoViews: 100, clicks: 131, clickRate: null });
    expect(build(OLD, SPONSOR_B).pages[0].totals.clickRate).toBe(0.1);
  });

  it("the sponsor page shows a dash with the explanation, never a rate over 100%", () => {
    const html = renderReport(OLD, SPONSOR_A);
    expect(Math.max(0, ...percents(html))).toBeLessThanOrEqual(100);
    expect(html).not.toContain("131%");
    expect(html).not.toContain(">100%<");
    expect(html).toMatch(/data-stat="click-rate"><dt>Click rate<\/dt><dd[^>]*>—<\/dd><dd[^>]*>Not enough data<\/dd>/);
    expect(html).toMatch(/data-stat="logo-views"><dt>Logo views<\/dt><dd[^>]*>100<\/dd>/);
    expect(html).toMatch(/data-stat="clicks"><dt>Clicks<\/dt><dd[^>]*>131<\/dd>/);
  });

  it("the summary table (screen, print and phone list) shows no rate over 100% and says why, with screen-reader text", () => {
    const summary = sponsorSummary(build(OLD), LISTED);
    // The month total is 140 logo views and 135 clicks: a true rate, so it is shown.
    expect(summary).toMatchObject({ logoViews: 140, clicks: 135 });
    for (const variant of ["screen", "print"] as const) {
      const html = renderToStaticMarkup(<SponsorTable summary={summary} caption="Sponsors" variant={variant} />);
      expect(Math.max(...percents(html))).toBeLessThanOrEqual(100);
      const row = html.match(new RegExp(`<tr[^>]*data-sponsor-row="${SPONSOR_A}"[\\s\\S]*?</tr>`))?.[0] ?? "";
      expect(row).toContain(">100<");
      expect(row).toContain(">131<");
      expect(row).toContain('data-click-rate="not-enough-data"');
      expect(row).toContain('<span class="sr-only">No click rate: </span>');
      expect(row).toContain(CLICK_RATE_NOT_ENOUGH_DATA);
      expect(html).toContain("10%");
      expect(html).toContain("96%");
      if (variant === "screen") expect(html.replace(/<!-- -->/g, "")).toContain("131 clicks · no click rate (not enough data)");
    }
  });

  it("the summary total shows no rate either when the whole month has more clicks than logo views", () => {
    const summary = sponsorSummary(build(OLD.filter((row) => row.sponsor_id === SPONSOR_A)), LISTED);
    expect(summary.clickRate).toBeNull();
    const html = renderToStaticMarkup(<SponsorTable summary={summary} caption="Sponsors" />);
    expect(percents(html).filter((value) => value > 100)).toEqual([]);
    const total = html.match(/<tfoot>[\s\S]*?<\/tfoot>/)?.[0] ?? "";
    expect(total).toContain(CLICK_RATE_NOT_ENOUGH_DATA);
    expect(html).toContain("All sponsors");
  });
});
