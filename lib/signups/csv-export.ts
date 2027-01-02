import { participantNameFromAnswers, type SignupListRow } from "@/lib/signups/responses-schema";

// Sign-ups CSV export. Pure module. Every cell is RFC 4180 quoted when needed, and any text a
// spreadsheet would run as a formula (=, +, -, @, tab or carriage return first, after optional
// spaces) is prefixed with a single quote. Only the columns below are written: never a token hash,
// a payment id or a club id.

// Spaces first, then one of = + - @ tab CR.
const FORMULA_START = /^ *[=+\-@\t\r]/;
const NEEDS_QUOTES = /[",\n\r]/;

export function escapeCsvCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  let text = typeof value === "string" ? value : typeof value === "object" ? JSON.stringify(value) : String(value);
  if (text !== "" && FORMULA_START.test(text)) text = `'${text}`;
  return NEEDS_QUOTES.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function dollars(cents: number): string {
  return (cents / 100).toFixed(2);
}

const PAYMENT_STATUS_TEXT: Record<string, string> = {
  unpaid: "Unpaid",
  paid: "Paid",
  waived: "Waived",
  refunded: "Refunded",
};

function spotStatus(row: SignupListRow): string {
  if (row.cancelled_at) return "Canceled";
  if (row.spot_confirmed) return "Confirmed";
  if (row.has_active_hold) return "Hold in progress";
  if (row.payment_status === "unpaid") return "Pending payment";
  return "Not confirmed";
}

function paymentStatus(row: SignupListRow): string {
  if (row.payment_status === null) return "Free";
  if (row.has_active_hold && row.payment_status === "unpaid") return "Card hold in progress";
  return PAYMENT_STATUS_TEXT[row.payment_status] ?? row.payment_status;
}

function waiverSignedFor(row: SignupListRow): string {
  const names = row.waiver_statuses
    .filter((status) => status.signed)
    .map((status) => status.signed_for_name || status.typed_name)
    .filter((name): name is string => typeof name === "string" && name.trim() !== "");
  return [...new Set(names)].join("; ");
}

export const SIGNUPS_CSV_COLUMNS: ReadonlyArray<readonly [header: string, value: (row: SignupListRow) => unknown]> = [
  ["Submitted At", (row) => row.submitted_at],
  ["Form", (row) => row.form_title],
  ["Form Kind", (row) => row.form_kind],
  ["Participant Name", (row) => participantNameFromAnswers(row.answers)],
  ["Contact Email", (row) => row.contact_email],
  ["Participant Type", (row) => row.participant_type],
  ["Spot Status", spotStatus],
  ["Payment Status", paymentStatus],
  ["Price Label", (row) => row.price_label],
  ["Amount (USD)", (row) => (row.amount_cents > 0 ? dollars(row.amount_cents) : "")],
  ["Refunded (USD)", (row) => (row.amount_refunded_cents > 0 ? dollars(row.amount_refunded_cents) : "")],
  ["Payment Method", (row) => row.payment_method_label],
  ["Waivers Signed", (row) => (row.waivers_required_count > 0 ? `${row.waivers_signed_count}/${row.waivers_required_count}` : "")],
  ["Waiver Signed For", waiverSignedFor],
  ["Email-Matched Waiver Names", (row) => row.email_matched_signed_for_names.join("; ")],
  ["Cancelled At", (row) => row.cancelled_at],
  ["Answers JSON", (row) => JSON.stringify(row.answers ?? {})],
];

export function buildSignupsCsv(rows: readonly SignupListRow[]): string {
  const lines = [SIGNUPS_CSV_COLUMNS.map(([header]) => escapeCsvCell(header)).join(",")];
  for (const row of rows) lines.push(SIGNUPS_CSV_COLUMNS.map(([, value]) => escapeCsvCell(value(row))).join(","));
  return lines.join("\r\n");
}

/** The download name for an export made at `now` (UTC date). */
export function signupsCsvFilename(now = new Date()): string {
  return `signups-${now.toISOString().slice(0, 10)}.csv`;
}
