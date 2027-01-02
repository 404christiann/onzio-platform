import { describe, expect, it } from "vitest";
import {
  MANUAL_METHOD_PRESETS,
  SAVE_PAYMENT_METHOD_REQUEST_KEYS,
  buildSavePaymentMethodRequest,
  isHttpsUrl,
  stripeProviderDraft,
  validatePaymentMethodDraft,
  type PaymentMethodDraft,
} from "@/lib/signups/payment-methods-schema";

const METHOD_ID = "66666666-6666-4666-8666-666666666666";

function manual(overrides: Record<string, unknown> = {}) {
  return { kind: "manual", provider: null, label: "Zelle", instructions: null, link_url: null, enabled: true, position: 0, ...overrides };
}

function paths(input: unknown): string[] {
  const result = validatePaymentMethodDraft(input);
  return result.ok ? [] : result.issues.map((issue) => issue.path);
}

function valid(input: unknown): PaymentMethodDraft {
  const result = validatePaymentMethodDraft(input);
  if (!result.ok) throw new Error(JSON.stringify(result.issues));
  return result.draft;
}

describe("provider is required exactly for provider methods", () => {
  it("requires a provider when kind is provider", () => {
    expect(paths({ ...manual(), kind: "provider", provider: null })).toContain("provider");
    expect(validatePaymentMethodDraft({ ...manual(), kind: "provider", provider: "stripe" }).ok).toBe(true);
  });

  it("refuses a provider on a manual method", () => {
    expect(paths(manual({ provider: "stripe" }))).toContain("provider");
  });

  it("refuses unknown kinds and providers", () => {
    expect(paths(manual({ kind: "cash" }))).toContain("kind");
    expect(paths({ ...manual(), kind: "provider", provider: "venmo" })).toContain("provider");
  });

  it("always serializes a manual method with no provider", () => {
    expect(buildSavePaymentMethodRequest(valid(manual())).provider).toBeNull();
  });
});

describe("manual method details", () => {
  it("allows optional instructions and treats blank text as none", () => {
    expect(valid(manual({ instructions: "  Pay at practice  " })).instructions).toBe("Pay at practice");
    expect(valid(manual({ instructions: "   " })).instructions).toBeNull();
    expect(valid(manual({ instructions: undefined })).instructions).toBeNull();
    expect(paths(manual({ instructions: "x".repeat(2001) }))).toContain("instructions");
  });

  it.each([
    "https://pay.example.com/club",
    "https://example.org/pay?team=u12&season=fall",
  ])("accepts https link %s", (link) => {
    expect(isHttpsUrl(link)).toBe(true);
    expect(valid(manual({ link_url: link })).link_url).toBe(link);
  });

  it.each([
    "http://pay.example.com",
    "javascript:alert(1)",
    "JAVASCRIPT:alert(1)",
    "data:text/html,hi",
    "mailto:club@example.com",
    "//pay.example.com",
    "pay.example.com",
    "https://",
    "https://localhost/pay",
    "https://exa mple.com",
    "HTTPS://pay.example.com",
    `https://example.com/${"a".repeat(2048)}`,
  ])("rejects link %j", (link) => {
    expect(isHttpsUrl(link)).toBe(false);
    expect(paths(manual({ link_url: link }))).toContain("link_url");
  });

  it("treats a blank link as none", () => {
    expect(valid(manual({ link_url: "" })).link_url).toBeNull();
  });

  it("checks label and position", () => {
    expect(paths(manual({ label: "" }))).toContain("label");
    expect(paths(manual({ label: "l".repeat(161) }))).toContain("label");
    expect(paths(manual({ position: -1 }))).toContain("position");
    expect(paths(manual({ position: 1.5 }))).toContain("position");
  });

  it("every preset saves as a manual method with no provider", () => {
    for (const preset of MANUAL_METHOD_PRESETS) {
      const draft = valid(manual({ label: preset.label, instructions: preset.instructions, link_url: preset.needsLink ? "https://pay.example.com" : null }));
      const request = buildSavePaymentMethodRequest(draft);
      expect(request.kind).toBe("manual");
      expect(request.provider).toBeNull();
    }
  });
});

describe("save_club_payment_method request", () => {
  it("sends only the allowlisted keys and no id when creating", () => {
    const request = buildSavePaymentMethodRequest(valid({ ...manual(), club_id: "other", created_at: "now" }));
    expect(Object.keys(request).every((key) => (SAVE_PAYMENT_METHOD_REQUEST_KEYS as readonly string[]).includes(key))).toBe(true);
    expect(request).not.toHaveProperty("id");
    expect(request).not.toHaveProperty("expected_revision");
    expect(request).not.toHaveProperty("club_id");
  });

  it("sends the id when updating", () => {
    expect(buildSavePaymentMethodRequest(valid(manual({ id: METHOD_ID, expected_revision: 4 })))).toMatchObject({ id: METHOD_ID, expected_revision: 4 });
    expect(paths(manual({ id: METHOD_ID }))).toEqual(["expected_revision"]);
    expect(paths(manual({ expected_revision: 4 }))).toEqual(["expected_revision"]);
    expect(paths(manual({ id: "nope" }))).toContain("id");
  });

  it("builds the Stripe provider row", () => {
    const request = buildSavePaymentMethodRequest(valid(stripeProviderDraft(3)));
    expect(request).toEqual({ kind: "provider", provider: "stripe", label: "Card (Stripe)", instructions: null, link_url: null, enabled: true, position: 3 });
  });
});
