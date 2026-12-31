import { z } from "zod";
import { normalizeLinkDestination, PROFILE_LINK } from "@/lib/link-destination";

// Club ways to pay and the exact onzio.save_club_payment_method request (M1b). The database
// refuses unknown keys, so the request is built key by key from a validated draft. Pure module:
// the Ways to pay editor runs the same rules in the browser.

export const PAYMENT_METHOD_KINDS = ["provider", "manual"] as const;
export const PAYMENT_PROVIDERS = ["stripe", "square", "paypal"] as const;

export type PaymentMethodKind = (typeof PAYMENT_METHOD_KINDS)[number];
export type PaymentProvider = (typeof PAYMENT_PROVIDERS)[number];

export const PAYMENT_METHOD_LIMITS = {
  label: 160,
  instructions: 2000,
  linkUrl: 2048,
  maxPosition: 10_000,
} as const;

export type ClubPaymentMethod = {
  id: string;
  revision: number;
  kind: PaymentMethodKind;
  provider: PaymentProvider | null;
  label: string;
  instructions: string | null;
  link_url: string | null;
  enabled: boolean;
  position: number;
};

export type PaymentMethodDraft = {
  /** Null creates a new way to pay. */
  id: string | null;
  /** The revision being changed. Null only for a new way to pay. */
  expected_revision: number | null;
  kind: PaymentMethodKind;
  provider: PaymentProvider | null;
  label: string;
  instructions: string | null;
  link_url: string | null;
  enabled: boolean;
  position: number;
};

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Strictly a full https:// address (at most 2048 characters) that the shared link rule
 * (lib/link-destination.ts) accepts unchanged. http://, bare domains, mailto: and javascript: are
 * refused rather than upgraded: the database requires the stored value to start with https://.
 */
export function isHttpsUrl(value: string): boolean {
  if (value.length > PAYMENT_METHOD_LIMITS.linkUrl || !value.startsWith("https://")) return false;
  return normalizeLinkDestination(value, PROFILE_LINK) === value;
}

/** Empty or blank text is no value at all. */
const optionalText = (max: number) =>
  z
    .string()
    .nullable()
    .default(null)
    .transform((value) => (value === null || value.trim() === "" ? null : value.trim()))
    .refine((value) => value === null || value.length <= max, { message: `At most ${max} characters.` });

export const paymentMethodDraftSchema = z
  .object({
    id: z
      .string()
      .regex(UUID_PATTERN)
      .transform((value) => value.toLowerCase())
      .nullable()
      .default(null),
    expected_revision: z.number().int().min(1).nullable().default(null),
    kind: z.enum(PAYMENT_METHOD_KINDS),
    provider: z.enum(PAYMENT_PROVIDERS).nullable().default(null),
    label: z.string().trim().min(1).max(PAYMENT_METHOD_LIMITS.label),
    instructions: optionalText(PAYMENT_METHOD_LIMITS.instructions),
    link_url: optionalText(PAYMENT_METHOD_LIMITS.linkUrl).refine((value) => value === null || isHttpsUrl(value), {
      message: "Use a full https:// link.",
    }),
    enabled: z.boolean().default(true),
    position: z.number().int().min(0).max(PAYMENT_METHOD_LIMITS.maxPosition).default(0),
  })
  .superRefine((draft, context) => {
    if (draft.id !== null && draft.expected_revision === null) {
      context.addIssue({ code: "custom", path: ["expected_revision"], message: "Reload the page and try again." });
    }
    // club_payment_methods_kind_provider_check: (kind = 'provider') = (provider is not null).
    if (draft.kind === "provider" && draft.provider === null) {
      context.addIssue({ code: "custom", path: ["provider"], message: "Choose the payment provider." });
    }
    if (draft.kind === "manual" && draft.provider !== null) {
      context.addIssue({ code: "custom", path: ["provider"], message: "A manual way to pay has no provider." });
    }
  });

export type PaymentMethodValidation =
  | { ok: true; draft: PaymentMethodDraft }
  | { ok: false; issues: { path: string; message: string }[] };

export function validatePaymentMethodDraft(input: unknown): PaymentMethodValidation {
  const parsed = paymentMethodDraftSchema.safeParse(input);
  if (parsed.success) return { ok: true, draft: parsed.data };
  return {
    ok: false,
    issues: parsed.error.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message })),
  };
}

export const SAVE_PAYMENT_METHOD_REQUEST_KEYS = [
  "id", "expected_revision", "kind", "provider", "label", "instructions", "link_url", "enabled", "position",
] as const;

export type SavePaymentMethodRequest = {
  id?: string;
  expected_revision?: number;
  kind: PaymentMethodKind;
  provider: PaymentProvider | null;
  label: string;
  instructions: string | null;
  link_url: string | null;
  enabled: boolean;
  position: number;
};

/** The exact save_club_payment_method request for a validated draft. A new method sends no id. */
export function buildSavePaymentMethodRequest(draft: PaymentMethodDraft): SavePaymentMethodRequest {
  return {
    ...(draft.id && draft.expected_revision !== null
      ? { id: draft.id, expected_revision: draft.expected_revision }
      : {}),
    kind: draft.kind,
    provider: draft.kind === "provider" ? draft.provider : null,
    label: draft.label,
    instructions: draft.instructions,
    link_url: draft.link_url,
    enabled: draft.enabled,
    position: draft.position,
  };
}

export type ManualMethodPreset = {
  id: "zelle" | "cash" | "check" | "link";
  label: string;
  instructions: string;
  needsLink: boolean;
};

/** Quick starts for manual ways to pay. Every preset saves as kind "manual" with no provider. */
export const MANUAL_METHOD_PRESETS: readonly ManualMethodPreset[] = [
  { id: "zelle", label: "Zelle", instructions: "Send payment with Zelle to the club. Put the participant's name in the memo.", needsLink: false },
  { id: "cash", label: "Cash", instructions: "Pay in cash at the first session.", needsLink: false },
  { id: "check", label: "Check", instructions: "Make checks payable to the club and bring them to the first session.", needsLink: false },
  { id: "link", label: "Payment link", instructions: "", needsLink: true },
];

/** The Stripe provider row a club adds to take card payments on its forms. */
export function stripeProviderDraft(position: number): PaymentMethodDraft {
  return {
    id: null,
    expected_revision: null,
    kind: "provider",
    provider: "stripe",
    label: "Card (Stripe)",
    instructions: null,
    link_url: null,
    enabled: true,
    position,
  };
}

export function draftFromMethod(method: ClubPaymentMethod): PaymentMethodDraft {
  return {
    id: method.id,
    expected_revision: method.revision,
    kind: method.kind,
    provider: method.provider,
    label: method.label,
    instructions: method.instructions,
    link_url: method.link_url,
    enabled: method.enabled,
    position: method.position,
  };
}
