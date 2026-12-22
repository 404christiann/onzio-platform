import { describe, expect, it, vi } from "vitest";
import {
  createPaymentProviderRegistry,
  defaultPaymentProviderRegistry,
  isPaymentProviderId,
  PAYMENT_PROVIDER_IDS,
  type CreateProviderCheckoutInput,
  type PaymentProviderAdapter,
} from "@/lib/signups/payment-provider";

const input: CreateProviderCheckoutInput = {
  clubId: "11111111-1111-4111-8111-111111111111",
  signupId: "22222222-2222-4222-8222-222222222222",
  paymentId: "33333333-3333-4333-8333-333333333333",
  formId: "44444444-4444-4444-8444-444444444444",
  formTitle: "Spring camp",
  methodId: "55555555-5555-4555-8555-555555555555",
  amountCents: 12_500,
  currency: "usd",
  captureMode: "manual",
  contactEmail: "parent@example.com",
  successUrl: "https://alpha.example/signup/status/token?checkout=success",
  cancelUrl: "https://alpha.example/signup/status/token?checkout=cancelled",
  statusUrl: "https://alpha.example/signup/status/token",
};

describe("payment provider registry", () => {
  it.each(PAYMENT_PROVIDER_IDS)("the default %s adapter reports provider_not_configured", async (provider) => {
    const adapter = defaultPaymentProviderRegistry.get(provider);
    expect(adapter.provider).toBe(provider);
    await expect(adapter.createCheckout(input)).resolves.toEqual({
      kind: "unavailable",
      provider,
      reason: "provider_not_configured",
      statusUrl: input.statusUrl,
    });
  });

  it("uses an injected adapter and keeps the defaults for the others", async () => {
    const createCheckout = vi.fn<PaymentProviderAdapter["createCheckout"]>().mockResolvedValue({
      kind: "redirect",
      provider: "stripe",
      checkoutUrl: "https://checkout.example/session/abc",
      providerCheckoutId: "cs_test_abc",
    });
    const registry = createPaymentProviderRegistry({ stripe: { provider: "stripe", createCheckout, resumeCheckout: vi.fn() } });

    await expect(registry.get("stripe").createCheckout(input)).resolves.toMatchObject({
      kind: "redirect",
      checkoutUrl: "https://checkout.example/session/abc",
    });
    expect(createCheckout).toHaveBeenCalledWith(input);
    await expect(registry.get("square").createCheckout(input)).resolves.toMatchObject({ kind: "unavailable" });
    // The default registry is untouched by overrides.
    await expect(defaultPaymentProviderRegistry.get("stripe").createCheckout(input)).resolves.toMatchObject({
      kind: "unavailable",
    });
  });

  it("recognizes only the known provider ids", () => {
    expect(PAYMENT_PROVIDER_IDS.every(isPaymentProviderId)).toBe(true);
    for (const value of ["manual", "STRIPE", "", null, undefined, 1]) {
      expect(isPaymentProviderId(value)).toBe(false);
    }
  });
});
