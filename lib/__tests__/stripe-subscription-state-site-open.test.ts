import { describe, expect, it } from "vitest";
import {
  isAdminLocked,
  isPublicSiteLocked,
  resolvePaymentsUiState,
  type SubscriptionMirrorRow,
} from "@/lib/stripe-subscription-state";

// G1.5 round 1 (Low 1): an operator grace extension lives in a private table
// the payments card cannot see. The page passes the decider's public_site as
// siteOpen, so an extended club whose subscription facts read "terminal" does
// not show "Ended" while its site is open.

const NOW = new Date("2026-12-03T12:00:00.000Z");
const PAID_THROUGH = "2026-11-01T00:00:00.000Z"; // grace (paid_through + 20 days) ended Nov 21
const FUTURE = "2027-01-01T00:00:00.000Z";

function row(overrides: Partial<NonNullable<SubscriptionMirrorRow>> = {}): SubscriptionMirrorRow {
  return {
    stripe_customer_id: "cus_test",
    stripe_subscription_id: "sub_test",
    status: "canceled",
    cancel_at_period_end: false,
    current_period_end: PAID_THROUGH,
    grace_ends_at: null,
    ...overrides,
  };
}

const TERMINAL_ROWS: Array<[string, SubscriptionMirrorRow]> = [
  ["canceled past grace", row()],
  ["unpaid past grace", row({ status: "unpaid" })],
  ["past_due past grace", row({ status: "past_due", grace_ends_at: "2026-11-21T00:00:00.000Z" })],
  ["incomplete_expired past grace", row({ status: "incomplete_expired" })],
  ["trialing", row({ status: "trialing", current_period_end: FUTURE })],
  ["unknown status", row({ status: "paused" })],
];

describe("resolvePaymentsUiState with siteOpen", () => {
  it.each(TERMINAL_ROWS)("%s: terminal without siteOpen, payment_failed with siteOpen true", (_label, mirror) => {
    expect(resolvePaymentsUiState(mirror, NOW)).toEqual({ state: "terminal" });
    expect(resolvePaymentsUiState(mirror, NOW, {})).toEqual({ state: "terminal" });
    expect(resolvePaymentsUiState(mirror, NOW, { siteOpen: false })).toEqual({ state: "terminal" });
    expect(resolvePaymentsUiState(mirror, NOW, { siteOpen: undefined })).toEqual({ state: "terminal" });
    expect(resolvePaymentsUiState(mirror, NOW, { siteOpen: true })).toEqual({ state: "payment_failed" });
  });

  it("does not change any non-terminal state, whatever siteOpen says", () => {
    const rows: SubscriptionMirrorRow[] = [
      null,
      row({ status: null }),
      row({ status: "active", current_period_end: FUTURE }),
      row({ status: "active", current_period_end: FUTURE, cancel_at_period_end: true }),
      row({ status: "past_due", current_period_end: FUTURE }),
      row({ status: "canceled", current_period_end: "2026-11-20T00:00:00.000Z" }), // in grace until Dec 10
    ];
    for (const mirror of rows) {
      const base = resolvePaymentsUiState(mirror, NOW);
      expect(base.state).not.toBe("terminal");
      expect(resolvePaymentsUiState(mirror, NOW, { siteOpen: true })).toEqual(base);
      expect(resolvePaymentsUiState(mirror, NOW, { siteOpen: false })).toEqual(base);
    }
  });

  it("leaves isAdminLocked and isPublicSiteLocked unchanged (they never pass siteOpen)", () => {
    for (const [, mirror] of TERMINAL_ROWS) {
      expect(isAdminLocked(mirror, NOW)).toBe(true);
      expect(isPublicSiteLocked(mirror, NOW)).toBe(true);
    }
    const open = row({ status: "active", current_period_end: FUTURE });
    expect(isAdminLocked(open, NOW)).toBe(false);
    expect(isPublicSiteLocked(open, NOW)).toBe(false);
  });
});
