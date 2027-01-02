import { describe, expect, it } from "vitest";
import { SIGNUPS_CSV_COLUMNS, buildSignupsCsv, escapeCsvCell, signupsCsvFilename } from "@/lib/signups/csv-export";
import type { SignupListRow } from "@/lib/signups/responses-schema";

function row(overrides: Partial<SignupListRow> = {}): SignupListRow {
  return {
    signup_id: "11111111-1111-4111-8111-111111111111",
    form_id: "22222222-2222-4222-8222-222222222222",
    form_slug: "fall",
    form_title: "Fall registration",
    form_kind: "registration",
    form_capacity: null,
    form_collect_payment: true,
    participant_type: "minor",
    answers: { participant_name: "Sam Rivera", contact_email: "parent@example.com" },
    contact_email: "parent@example.com",
    contact_email_normalized: "parent@example.com",
    price_option_id: "33333333-3333-4333-8333-333333333333",
    price_label: "Season",
    amount_cents: 12500,
    spot_confirmed_at: "2026-12-01T10:00:00.000Z",
    spot_confirmed: true,
    cancelled_at: null,
    cancelled_by: null,
    submitted_at: "2026-12-01T09:00:00.000Z",
    payment_id: "44444444-4444-4444-8444-444444444444",
    payment_status: "paid",
    payment_method_id: null,
    payment_method_label: "Zelle",
    payment_method_kind: "manual",
    payment_provider: "manual",
    amount_refunded_cents: 0,
    payment_confirmed_at: "2026-12-01T10:00:00.000Z",
    payment_confirmed_via: "staff",
    has_active_hold: false,
    active_hold_capture_before: null,
    waivers_required_count: 1,
    waivers_signed_count: 1,
    all_waivers_signed: true,
    waiver_statuses: [{
      waiver_id: "55555555-5555-4555-8555-555555555555",
      waiver_title: "Liability",
      signed: true,
      match_kind: "email",
      signature_id: "66666666-6666-4666-8666-666666666666",
      waiver_version_id: "77777777-7777-4777-8777-777777777777",
      signed_at: "2026-11-30T09:00:00.000Z",
      typed_name: "Pat Rivera",
      signed_for_name: "Sam Rivera",
    }],
    has_email_matched_waiver: true,
    email_matched_signed_for_names: ["Sam Rivera"],
    ...overrides,
  };
}

describe("escapeCsvCell", () => {
  it("writes null and undefined as empty cells", () => {
    expect(escapeCsvCell(null)).toBe("");
    expect(escapeCsvCell(undefined)).toBe("");
    expect(escapeCsvCell("")).toBe("");
  });

  it.each(["=SUM(A1:A2)", "+1", "-1", "@cmd", "\tx", "\rx"])("prefixes formula-like text %j with a quote", (value) => {
    expect(escapeCsvCell(value).replace(/^"/, "").startsWith("'")).toBe(true);
  });

  it.each(["  =HYPERLINK(\"x\")", " +1", "   -2", " @a"])("prefixes formula-like text after leading spaces %j", (value) => {
    const cell = escapeCsvCell(value);
    expect(cell.replace(/^"/, "").startsWith("'")).toBe(true);
  });

  it("leaves ordinary text alone", () => {
    expect(escapeCsvCell("Sam Rivera")).toBe("Sam Rivera");
    expect(escapeCsvCell("a-b")).toBe("a-b");
    expect(escapeCsvCell(42)).toBe("42");
    expect(escapeCsvCell(false)).toBe("false");
  });

  it("quotes commas, quotes and line breaks per RFC 4180", () => {
    expect(escapeCsvCell("a,b")).toBe('"a,b"');
    expect(escapeCsvCell('say "hi"')).toBe('"say ""hi"""');
    expect(escapeCsvCell("line1\nline2")).toBe('"line1\nline2"');
    expect(escapeCsvCell("a\r\nb")).toBe('"a\r\nb"');
  });

  it("prefixes and then quotes a formula containing a comma", () => {
    expect(escapeCsvCell('=HYPERLINK("http://x","y")')).toBe('"\'=HYPERLINK(""http://x"",""y"")"');
    expect(escapeCsvCell("\r=1")).toBe('"\'\r=1"');
  });
});

describe("buildSignupsCsv", () => {
  it("writes the header and one CRLF-joined line per sign-up", () => {
    const csv = buildSignupsCsv([row(), row({ signup_id: "x" })]);
    const lines = csv.split("\r\n");
    expect(lines[0]).toBe(SIGNUPS_CSV_COLUMNS.map(([header]) => header).join(","));
    expect(lines).toHaveLength(3);
    expect(lines[0]).toBe(
      "Submitted At,Form,Form Kind,Participant Name,Contact Email,Participant Type,Spot Status,Payment Status,Price Label,Amount (USD),Refunded (USD),Payment Method,Waivers Signed,Waiver Signed For,Email-Matched Waiver Names,Cancelled At,Answers JSON",
    );
  });

  it("writes the derived values", () => {
    const [, line] = buildSignupsCsv([row({ amount_refunded_cents: 2500, payment_status: "refunded" })]).split("\r\n");
    expect(line).toContain("Sam Rivera");
    expect(line).toContain(",125.00,25.00,Zelle,1/1,Sam Rivera,Sam Rivera,");
    expect(line).toContain(",Refunded,");
  });

  it("hardens answers typed by families", () => {
    const csv = buildSignupsCsv([row({ answers: { participant_name: "=cmd|' /C calc'!A0" } })]);
    const line = csv.split("\r\n")[1];
    expect(line).toContain(",'=cmd|' /C calc'!A0,");
  });

  it("never writes token hashes, payment ids or club ids", () => {
    const tainted = {
      ...row(),
      status_token_hash: "a".repeat(64),
      token_hash: "b".repeat(64),
      club_id: "99999999-9999-4999-8999-999999999999",
    } as SignupListRow;
    const csv = buildSignupsCsv([tainted]);
    expect(csv).not.toContain("a".repeat(64));
    expect(csv).not.toContain("b".repeat(64));
    expect(csv).not.toContain("99999999-9999-4999-8999-999999999999");
    expect(csv).not.toContain("44444444-4444-4444-8444-444444444444");
    expect(csv.toLowerCase()).not.toMatch(/token|club_id|payment_id/);
  });

  it("names the file by UTC date", () => {
    expect(signupsCsvFilename(new Date("2026-12-21T23:30:00Z"))).toBe("signups-2026-12-21.csv");
  });
});
