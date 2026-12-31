import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SponsorReport, sponsorSentence } from "@/components/admin/insights-report/SponsorReport";
import { SponsorTable } from "@/components/admin/insights/classic/SponsorTable";
import { sponsorSummary } from "@/components/admin/insights/classic/sponsor-lines";
import {
  CLICK_RATE_NOT_ENOUGH_DATA,
  CLICK_RATE_OLDER_METHOD,
  SPONSOR_CLICKS_LABEL,
  SPONSOR_CLICKS_OLDER_NOTE,
  SPONSOR_CLICKS_RULE,
  clickRate,
  clicksFromViewers,
  formatRate,
  sponsorClickRate,
  sponsorClickRule,
} from "@/lib/telemetry/insights-math";
import { buildMonthlyReport, type SponsorListing, type SponsorRow } from "@/lib/telemetry/report-data";

// Sponsor click/view parity, report side. Every rollup row is labelled with its click rule
// (onzio.sponsor_daily_rollups.rule_version, 20261230130000_sponsor_click_view_parity.sql): 2 for the
// current rule, which never gives more clicks than logo views, and 1 for rows counted before it. A month
// with any rule_version 1 row shows no click rate anywhere (printable sponsor page, summary page, the
// insights table rows and total, the phone list), only "Counted with the older method", so an old rate
// is never read next to a new one. An all-2 month shows the normal rate.

const ZONE = "America/Los_Angeles";
const NOW = new Date("2026-12-20T20:00:00Z");
const SPONSOR_A = "22222222-aaaa-4aaa-8aaa-000000000001";
const SPONSOR_B = "22222222-aaaa-4aaa-8aaa-000000000002";
const LISTED: SponsorListing[] = [
  { id: SPONSOR_A, name: "Sponsor A", logo_url: null },
  { id: SPONSOR_B, name: "Sponsor B", logo_url: null },
];

/** A rollup row; current data (rule_version 2) unless a test passes 1. */
function row(local_date: string, sponsor_id: string, logo_views: number, clicks: number, rule_version = 2): SponsorRow {
  return { local_date, sponsor_id, logo_views, logo_viewers: Math.ceil(logo_views / 2), clicks, rule_version };
}

function build(sponsorRows: SponsorRow[], sponsor = "all") {
  return buildMonthlyReport({ month: "2026-12", sponsor, timeZone: ZONE, now: NOW, totals: [], sponsorRows, sponsors: LISTED, matches: [] });
}

/** Every percentage in the markup, as a number. */
function percents(html: string): number[] {
  return [...html.matchAll(/(\d+(?:\.\d+)?)%/g)].map((match) => Number(match[1]));
}

const plain = (html: string) => html.replace(/<!-- -->/g, "");

function renderReport(sponsorRows: SponsorRow[], sponsor = "all"): string {
  const report = build(sponsorRows, sponsor);
  return plain(
    renderToStaticMarkup(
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
    ),
  );
}

function renderTable(sponsorRows: SponsorRow[], variant: "screen" | "print" = "screen"): string {
  return plain(renderToStaticMarkup(<SponsorTable summary={sponsorSummary(build(sponsorRows), LISTED)} caption="Sponsors" variant={variant} />));
}

describe("sponsorClickRate and sponsorClickRule", () => {
  it("is the true rate under the current rule when clicks are within logo views", () => {
    expect(sponsorClickRate(1, 4, "current")).toEqual({ rate: 0.25, reason: null });
    expect(sponsorClickRate(0, 10, "current")).toEqual({ rate: 0, reason: null });
    expect(sponsorClickRate(7, 7, "current")).toEqual({ rate: 1, reason: null });
  });
  it("has no rate without logo views", () => {
    expect(sponsorClickRate(0, 0, "current")).toEqual({ rate: null, reason: "no-logo-views" });
    expect(sponsorClickRate(5, 0, "current")).toEqual({ rate: null, reason: "no-logo-views" });
  });
  it("has no rate, never a capped one, when the stored clicks exceed logo views", () => {
    expect(sponsorClickRate(131, 100, "current")).toEqual({ rate: null, reason: "not-enough-data" });
    expect(clickRate(131, 100, "current")).toBeNull();
    expect(formatRate(clickRate(131, 100, "current"))).toBe("—");
  });
  it("has no rate at all under the older rule, whatever the numbers", () => {
    for (const [clicks, views] of [[1, 4], [0, 10], [0, 0], [131, 100]]) {
      expect(sponsorClickRate(clicks, views, "older")).toEqual({ rate: null, reason: "older-method" });
    }
  });
  it("is current only when every row is rule_version 2; missing or unknown is older", () => {
    expect(sponsorClickRule([])).toBe("current");
    expect(sponsorClickRule([{ rule_version: 2 }, { rule_version: 2 }])).toBe("current");
    expect(sponsorClickRule([{ rule_version: 2 }, { rule_version: 1 }])).toBe("older");
    for (const rule_version of [undefined, null, 0, 3, "", "two"]) {
      expect(sponsorClickRule([{ rule_version: 2 }, { rule_version }]), String(rule_version)).toBe("older");
    }
    expect(sponsorClickRule([{}])).toBe("older");
  });
});

describe("an all-v2 month shows the normal rate", () => {
  const CURRENT: SponsorRow[] = [row("2026-12-02", SPONSOR_A, 40, 1), row("2026-12-02", SPONSOR_B, 20, 3)];

  it("on the printable sponsor page, the summary page, the table rows and total, and the phone list", () => {
    expect(build(CURRENT).clickRule).toBe("current");
    const page = renderReport(CURRENT, SPONSOR_A);
    expect(page).toMatch(/data-stat="click-rate"><dt>Click rate<\/dt><dd[^>]*>2\.5%<\/dd><\/div>/);
    expect(page).not.toContain(CLICK_RATE_OLDER_METHOD);
    const all = renderReport(CURRENT);
    expect(all).toContain(SPONSOR_CLICKS_RULE);
    expect(all).not.toContain(CLICK_RATE_OLDER_METHOD);
    for (const variant of ["screen", "print"] as const) {
      const html = renderTable(CURRENT, variant);
      expect(html).toContain(">2.5%<");
      expect(html).toContain(">15%<");
      expect(html.match(/<tfoot>[\s\S]*?<\/tfoot>/)?.[0]).toContain(">6.7%<");
      expect(html).not.toContain(CLICK_RATE_OLDER_METHOD);
    }
    const phone = renderTable(CURRENT);
    expect(phone).toContain("1 click from a viewer · 2.5% click rate");
    expect(phone).toContain("4 clicks from viewers · 6.7% click rate");
  });

  it("a month of rollup days with clicks <= logo views has a rate of at most 100%", () => {
    // Deterministic pseudo-random days; each day obeys the rollup guarantee.
    let seed = 7;
    const next = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const rows: SponsorRow[] = [];
    for (let day = 1; day <= 19; day += 1) {
      for (const sponsor_id of [SPONSOR_A, SPONSOR_B]) {
        const logo_views = Math.floor(next() * 40);
        rows.push(row(`2026-12-${String(day).padStart(2, "0")}`, sponsor_id, logo_views, Math.floor(next() * (logo_views + 1))));
      }
    }
    const report = build(rows);
    const summary = sponsorSummary(report, LISTED);
    for (const page of report.pages) {
      expect(page.totals.clicks).toBeLessThanOrEqual(page.totals.logoViews);
      expect(page.totals.clickRate ?? 0).toBeLessThanOrEqual(1);
    }
    expect(summary.clickRate ?? 0).toBeLessThanOrEqual(1);
    const html = renderReport(rows);
    expect(Math.max(...percents(html))).toBeLessThanOrEqual(100);
    expect(html).not.toContain(CLICK_RATE_NOT_ENOUGH_DATA);
    expect(html).not.toContain(CLICK_RATE_OLDER_METHOD);
  });
});

describe("a month with older-method (rule_version 1) rows hides every click rate", () => {
  // Sponsor A: older-rule days, 100 logo views and 131 clicks. Sponsor B: a current-rule day, 4 of 40.
  const MIXED: SponsorRow[] = [
    row("2026-12-02", SPONSOR_A, 60, 90, 1),
    row("2026-12-03", SPONSOR_A, 40, 41, 1),
    row("2026-12-19", SPONSOR_B, 40, 4),
  ];
  // Every row of Sponsor B is current, and Sponsor A has no row at all: the month is still older.
  const B_ONLY_CURRENT: SponsorRow[] = [row("2026-12-02", SPONSOR_A, 0, 0, 1), row("2026-12-19", SPONSOR_B, 40, 4)];

  it("gives no click rate to any sponsor or the total, and keeps the raw counts", () => {
    const report = build(MIXED);
    expect(report.clickRule).toBe("older");
    expect(build(MIXED, SPONSOR_A).pages[0].totals).toMatchObject({ logoViews: 100, clicks: 131, clickRate: null });
    // Sponsor B's own rows are all current, but the month is not: no rate on its page either.
    expect(build(MIXED, SPONSOR_B).clickRule).toBe("older");
    expect(build(MIXED, SPONSOR_B).pages[0].totals).toMatchObject({ logoViews: 40, clicks: 4, clickRate: null });
    const summary = sponsorSummary(report, LISTED);
    expect(summary).toMatchObject({ logoViews: 140, clicks: 135, clickRate: null, clickRule: "older" });
    expect(summary.lines.every((line) => line.clickRate === null)).toBe(true);
  });

  it("the printable sponsor page shows a dash, screen-reader text and the note, and older click wording", () => {
    for (const [sponsor, sentence] of [
      // Sponsor B's own rows are all current, so neither page says its own clicks used the older method.
      [SPONSOR_A, "Your logo was seen 100 times on the Test club website, with 131 clicks. Some clicks this month were counted with the older method."],
      [SPONSOR_B, "Your logo was seen 40 times on the Test club website, with 4 clicks. Some clicks this month were counted with the older method."],
    ] as const) {
      const html = renderReport(MIXED, sponsor);
      expect(percents(html), sponsor).toEqual([]);
      expect(html).toMatch(
        /data-stat="click-rate"><dt>Click rate<\/dt><dd[^>]*><span aria-hidden="true">—<\/span><span class="sr-only">No click rate<\/span><\/dd><dd[^>]*>Counted with the older method<\/dd>/,
      );
      expect(html).toMatch(/data-stat="clicks"><dt>Clicks<\/dt><dd[^>]*>\d+<\/dd><dd[^>]*>older method used this month<\/dd>/);
      expect(html).not.toMatch(/clicks?, counted with/);
      expect(html).toContain(sentence);
      expect(html).not.toMatch(/from (a )?visitors? who saw|once per visit|Clicks from viewers/);
    }
    const sponsorB = renderReport(B_ONLY_CURRENT, SPONSOR_B);
    expect(sponsorB).toContain(CLICK_RATE_OLDER_METHOD);
    expect(percents(sponsorB)).toEqual([]);
  });

  it("the summary page says so instead of the current rule and shows no rate", () => {
    const html = renderReport(MIXED);
    expect(html).toContain("data-report-summary");
    expect(html).toContain("140 logo views, 135 clicks");
    expect(html).not.toContain("135 clicks from viewers");
    expect(html).toContain(SPONSOR_CLICKS_OLDER_NOTE);
    expect(html).not.toContain(SPONSOR_CLICKS_RULE);
    expect(html).toContain("Sponsor logo views, clicks and click rate, December 2026");
    expect(percents(html)).toEqual([]);
  });

  it("the insights table rows and total (screen and print) show the note with screen-reader text, never a rate", () => {
    for (const rows of [MIXED, B_ONLY_CURRENT]) {
      for (const variant of ["screen", "print"] as const) {
        const html = renderTable(rows, variant);
        expect(percents(html), variant).toEqual([]);
        expect(html).toContain(">Clicks</th>");
        expect(html).not.toContain(`>${SPONSOR_CLICKS_LABEL}</th>`);
        for (const sponsor of [SPONSOR_A, SPONSOR_B]) {
          const line = html.match(new RegExp(`<tr[^>]*data-sponsor-row="${sponsor}"[\\s\\S]*?</tr>`))?.[0] ?? "";
          expect(line, sponsor).toContain('data-click-rate="older-method"');
          expect(line).toContain('<span class="sr-only">No click rate: </span>');
          expect(line).toContain(CLICK_RATE_OLDER_METHOD);
        }
        const total = html.match(/<tfoot>[\s\S]*?<\/tfoot>/)?.[0] ?? "";
        expect(total).toContain('data-click-rate="older-method"');
        expect(total).toContain(CLICK_RATE_OLDER_METHOD);
      }
    }
  });

  it("the phone list says so on every line, the total too", () => {
    const html = renderTable(MIXED);
    const list = html.slice(html.indexOf('<div class="sm:hidden">'));
    expect(list).toContain("131 clicks · no click rate (counted with the older method)");
    expect(list).toContain("4 clicks · no click rate (counted with the older method)");
    expect(list).toContain("135 clicks · no click rate (counted with the older method)");
    expect(list).not.toMatch(/clicks? from (a )?viewers?|click rate<|\d%/);
  });
});

describe("click copy under the current rule: clicks come only from visitors who saw the logo, once per visit", () => {
  const sentence = (logoViews: number, clicks: number, rule: "current" | "older" = "current") =>
    sponsorSentence(logoViews, clicks, "Test club", "December 2026", rule);

  it("the sponsor sentence says where the clicks came from, singular and plural", () => {
    expect(sentence(1204, 12)).toBe("Your logo was seen 1,204 times on the Test club website, with 12 clicks from visitors who saw it.");
    expect(sentence(1, 1)).toBe("Your logo was seen 1 time on the Test club website, with 1 click from a visitor who saw it.");
    expect(sentence(40, 0)).toBe("Your logo was seen 40 times on the Test club website, with no clicks from visitors who saw it.");
    expect(sentence(0, 0)).toBe("Your logo was not seen on the Test club website in December 2026.");
  });

  it("never claims clicks from viewers for an older-method month, or for numbers the current rule cannot give", () => {
    const site = "Your logo was seen 40 times on the Test club website";
    const notSeen = "Your logo was not seen on the Test club website in December 2026.";
    const some = "Some clicks this month were counted with the older method.";
    expect(sentence(40, 3, "older")).toBe(`${site}, with 3 clicks. ${some}`);
    expect(sentence(1, 1, "older")).toBe(`Your logo was seen 1 time on the Test club website, with 1 click. ${some}`);
    expect(sentence(40, 0, "older")).toBe(`${site}, with no clicks.`);
    expect(sentence(0, 0, "older")).toBe(notSeen);
    expect(sentence(0, 1, "older")).toBe(`${notSeen} 1 click was recorded. ${some}`);
    // A current month has no older rows, so impossible numbers are stated without naming a method.
    expect(sentence(0, 5)).toBe(`${notSeen} 5 clicks were recorded.`);
    expect(sentence(100, 131)).toBe("Your logo was seen 100 times on the Test club website, with 131 clicks.");
    for (const [views, clicks, rule] of [[0, 1, "older"], [40, 3, "older"], [0, 5, "current"], [100, 131, "current"]] as const) {
      expect(sentence(views, clicks, rule)).not.toMatch(/from (a )?visitors? who saw/);
    }
  });

  it("a current month whose stored numbers still have more clicks than views shows no rate, with Not enough data", () => {
    const rows = [row("2026-12-02", SPONSOR_A, 100, 131), row("2026-12-02", SPONSOR_B, 40, 4)];
    const html = renderTable(rows, "print");
    const line = html.match(new RegExp(`<tr[^>]*data-sponsor-row="${SPONSOR_A}"[\\s\\S]*?</tr>`))?.[0] ?? "";
    expect(line).toContain('data-click-rate="not-enough-data"');
    expect(line).toContain(CLICK_RATE_NOT_ENOUGH_DATA);
    expect(Math.max(...percents(html))).toBeLessThanOrEqual(100);
    expect(renderReport(rows, SPONSOR_A)).toMatch(/data-stat="click-rate"><dt>Click rate<\/dt><dd[^>]*>—<\/dd><dd[^>]*>Not enough data<\/dd>/);
  });

  it("labels the sponsor page figure, the summary heading and every table variant the same way", () => {
    const rows: SponsorRow[] = [row("2026-12-02", SPONSOR_A, 40, 1), row("2026-12-02", SPONSOR_B, 20, 3)];
    const page = renderReport(rows, SPONSOR_A);
    expect(page).toMatch(/data-stat="clicks"><dt>Clicks from viewers<\/dt><dd[^>]*>1<\/dd><dd[^>]*>once per visit<\/dd>/);
    expect(page).toContain("with 1 click from a visitor who saw it.");
    expect(page).not.toContain("clicked");

    const all = renderReport(rows);
    expect(all).toContain("60 logo views, 4 clicks from viewers");
    expect(all).toContain(SPONSOR_CLICKS_RULE);
    expect(all).toContain("Sponsor logo views, clicks from viewers and click rate, December 2026");

    for (const variant of ["screen", "print"] as const) {
      const html = renderTable(rows, variant);
      expect(html).toContain(`>${SPONSOR_CLICKS_LABEL}</th>`);
      expect(html).not.toMatch(/>Clicks<\/th>/);
      if (variant === "screen") {
        expect(html).toContain("1 click from a viewer · 2.5% click rate");
        expect(html).toContain("3 clicks from viewers · 15% click rate");
        expect(html).toContain("4 clicks from viewers · 6.7% click rate");
      }
    }
    expect(clicksFromViewers(0)).toBe("0 clicks from viewers");
    expect(clicksFromViewers(1234)).toBe("1,234 clicks from viewers");
  });
});
