import { describe, expect, it } from "vitest";

import { buildSignupStatusSummaryRows } from "@/components/signups/PublicSignupStatusView";
import type { PublicSignupStatusView } from "@/lib/signups/public-contracts";

const view: PublicSignupStatusView = {
  signupId: "signup-1",
  formTitle: "Spring Registration",
  collectPayment: true,
  participantType: "adult",
  submittedAt: "2026-01-02T03:04:05Z",
  contactEmail: "person@example.com",
  priceLabel: "Season",
  amountCents: 5000,
  answers: [
    { key: "contact_email_2", label: "Contact email", value: "other@example.com" },
    { key: "phone_home", label: "Phone", value: "555-0100" },
    { key: "phone_work", label: "Phone", value: "555-0101" },
  ],
  spotStatus: "pending_payment",
  payment: null,
  manualMethods: [],
  highlightedMethodId: null,
  isFull: false,
  onlinePayment: null,
  waivers: [],
};

describe("buildSignupStatusSummaryRows", () => {
  it("gives every row a distinct id even when labels collide", () => {
    const ids = buildSignupStatusSummaryRows("Example Club", view).map((row) => row.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toEqual(
      expect.arrayContaining(["meta:contact_email", "answer:contact_email_2", "answer:phone_home", "answer:phone_work"]),
    );
  });

  it("keeps label and value for each row", () => {
    const rows = buildSignupStatusSummaryRows("Example Club", view);
    expect(rows.filter((row) => row.label === "Phone").map((row) => row.value)).toEqual(["555-0100", "555-0101"]);
    expect(rows.find((row) => row.id === "answer:contact_email_2")).toMatchObject({
      label: "Contact email",
      value: "other@example.com",
    });
    expect(rows.find((row) => row.id === "meta:club")).toMatchObject({ label: "Club", value: "Example Club" });
  });
});
