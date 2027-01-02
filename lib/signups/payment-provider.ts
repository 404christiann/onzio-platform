// Payment provider seam for public sign-ups. Every provider starts unconfigured: the submit flow
// records the signup, then asks the provider's adapter for a checkout. An unconfigured adapter
// answers "unavailable" and the participant is sent to the status page instead. A real adapter
// (for example Stripe Checkout) registers here without touching the submit route or the form UI.
// "Pay now" on the status page asks the same adapter to resume.

export const PAYMENT_PROVIDER_IDS = ["stripe", "square", "paypal"] as const;

export type PaymentProviderId = (typeof PAYMENT_PROVIDER_IDS)[number];
export type PaymentCaptureMode = "automatic" | "manual";

export type CreateProviderCheckoutInput = {
  clubId: string;
  signupId: string;
  paymentId: string;
  formId: string;
  formTitle: string;
  methodId: string;
  amountCents: number;
  currency: "usd";
  /** "manual" when the form has a capacity (authorize first, capture once the spot is held). */
  captureMode: PaymentCaptureMode;
  contactEmail: string;
  successUrl: string;
  cancelUrl: string;
  statusUrl: string;
};

export type CreateProviderCheckoutResult =
  | {
      kind: "redirect";
      provider: PaymentProviderId;
      checkoutUrl: string;
      providerCheckoutId: string;
    }
  | {
      kind: "unavailable";
      provider: PaymentProviderId;
      reason: "provider_not_configured";
      statusUrl: string;
    };

export type ResumeProviderCheckoutResult =
  | CreateProviderCheckoutResult
  /** The provider already has a payment for this sign-up that is not confirmed here yet. */
  | { kind: "processing"; provider: PaymentProviderId }
  /** The form's last spot was taken while the checkout was opening. */
  | { kind: "full"; provider: PaymentProviderId }
  /** Staff cancelled the sign-up while the checkout was opening. */
  | { kind: "not_due"; provider: PaymentProviderId };

export interface PaymentProviderAdapter {
  readonly provider: PaymentProviderId;
  /** The first checkout, opened right after the sign-up is recorded. */
  createCheckout(input: CreateProviderCheckoutInput): Promise<CreateProviderCheckoutResult>;
  /** "Pay now" on the status page: the checkout still open for this payment, or a new one. */
  resumeCheckout(input: CreateProviderCheckoutInput): Promise<ResumeProviderCheckoutResult>;
}

export type PaymentProviderRegistry = {
  get(provider: PaymentProviderId): PaymentProviderAdapter;
};

export function isPaymentProviderId(value: unknown): value is PaymentProviderId {
  return typeof value === "string" && (PAYMENT_PROVIDER_IDS as readonly string[]).includes(value);
}

function unconfiguredAdapter(provider: PaymentProviderId): PaymentProviderAdapter {
  const unavailable = async (input: CreateProviderCheckoutInput) =>
    ({ kind: "unavailable", provider, reason: "provider_not_configured", statusUrl: input.statusUrl }) as const;
  return { provider, createCheckout: unavailable, resumeCheckout: unavailable };
}

export function createPaymentProviderRegistry(
  overrides: Partial<Record<PaymentProviderId, PaymentProviderAdapter>> = {},
): PaymentProviderRegistry {
  const adapters = Object.fromEntries(
    PAYMENT_PROVIDER_IDS.map((provider) => [provider, overrides[provider] ?? unconfiguredAdapter(provider)]),
  ) as Record<PaymentProviderId, PaymentProviderAdapter>;
  return {
    get(provider) {
      return adapters[provider];
    },
  };
}

export const defaultPaymentProviderRegistry: PaymentProviderRegistry = createPaymentProviderRegistry();
