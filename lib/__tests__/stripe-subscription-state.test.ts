import { describe, expect, it } from "vitest";
import { accessFor, publicAccessFor, type AccessRpcClient } from "@/lib/club-access";
import {
  resolvePaymentsUiState,
  type SubscriptionMirrorRow,
} from "@/lib/stripe-subscription-state";

const NOW = new Date("2026-08-10T00:00:00.000Z");
const FUTURE = "2026-09-01T00:00:00.000Z";
const PAID_THROUGH = "2026-08-01T00:00:00.000Z";
const GRACE_END = "2026-08-21T00:00:00.000Z";

function row(
  overrides: Partial<NonNullable<SubscriptionMirrorRow>> = {},
): SubscriptionMirrorRow {
  return {
    stripe_customer_id: "cus_test",
    stripe_subscription_id: "sub_test",
    status: "active",
    cancel_at_period_end: false,
    current_period_end: FUTURE,
    grace_ends_at: null,
    ...overrides,
  };
}

describe("PLAT-102 payment UI state", () => {
  it("returns no subscription for a missing projection", () => {
    expect(resolvePaymentsUiState(null, NOW)).toEqual({ state: "no_subscription" });
  });

  it("keeps active and future-canceling subscriptions available", () => {
    expect(resolvePaymentsUiState(row(), NOW)).toEqual({
      state: "active",
      periodEndsAt: FUTURE,
    });
    expect(
      resolvePaymentsUiState(row({ cancel_at_period_end: true }), NOW),
    ).toEqual({ state: "active_canceling", periodEndsAt: FUTURE });
  });

  it("shows the stored 20-day past-due grace deadline", () => {
    expect(
      resolvePaymentsUiState(
        row({
          status: "past_due",
          current_period_end: PAID_THROUGH,
          grace_ends_at: GRACE_END,
        }),
        NOW,
      ),
    ).toEqual({
      state: "grace",
      graceEndsAt: GRACE_END,
      daysRemaining: 11,
    });
  });

  it("never calls a past-due subscription paid when its stored period is in the future", () => {
    for (const cancel_at_period_end of [false, true]) {
      expect(resolvePaymentsUiState(row({ status: "past_due", cancel_at_period_end }), NOW))
        .toEqual({ state: "payment_failed" });
    }
  });

  it("shows failed payment when no paid service period can be verified", () => {
    expect(resolvePaymentsUiState(row({ status: "past_due", current_period_end: null }), NOW))
      .toEqual({ state: "payment_failed" });
  });

  it("suspends after grace and rejects trialing", () => {
    expect(
      resolvePaymentsUiState(
        row({
          status: "past_due",
          current_period_end: PAID_THROUGH,
          grace_ends_at: "2026-08-09T00:00:00.000Z",
        }),
        NOW,
      ),
    ).toEqual({ state: "terminal" });
    expect(resolvePaymentsUiState(row({ status: "trialing" }), NOW)).toEqual({
      state: "terminal",
    });
  });

  it("keeps content and the public site available through grace, then locks both", async () => {
    // The payments UI only describes the mirror row; it gates nothing. The lock
    // itself is the stored public_access the cron moves grace -> suspended, read
    // back through the SQL decider (onzio.club_access / onzio.club_public_access).
    const grace = row({
      status: "past_due",
      current_period_end: PAID_THROUGH,
      grace_ends_at: GRACE_END,
    });
    expect(resolvePaymentsUiState(grace, NOW).state).toBe("grace");
    const suspended = row({
      status: "past_due",
      current_period_end: PAID_THROUGH,
      grace_ends_at: "2026-08-09T00:00:00.000Z",
    });
    expect(resolvePaymentsUiState(suspended, NOW).state).toBe("terminal");

    const club = { id: "11111111-1111-4111-8111-111111111111" };
    const graceAccess = await accessFor(club, rpcRows([{ public_site: "open", admin: "edit", reason: "grace" }]));
    expect(graceAccess?.admin).toBe("edit");
    expect(graceAccess?.publicSite).toBe("open");
    const gracePublic = await publicAccessFor(club, rpcRows([{ public_site: "open", indexable: false, billing_locked: false }]));
    expect(gracePublic.billingLocked).toBe(false);
    expect(gracePublic.publicSite).toBe("open");

    const suspendedAccess = await accessFor(club, rpcRows([{ public_site: "closed", admin: "billing_only", reason: "suspended" }]));
    expect(suspendedAccess?.admin).toBe("billing_only");
    expect(suspendedAccess?.publicSite).toBe("closed");
    const suspendedPublic = await publicAccessFor(club, rpcRows([{ public_site: "closed", indexable: false, billing_locked: true }]));
    expect(suspendedPublic.billingLocked).toBe(true);
    expect(suspendedPublic.publicSite).toBe("closed");
  });
});

function rpcRows(data: Record<string, unknown>[]): AccessRpcClient {
  return { rpc: async () => ({ data, error: null }) };
}
