"use client";

import Link from "next/link";

import {
  isMethodAllowedOnForm,
  requiresStripeOnly,
  type FormDraft,
  type PaymentMethodOption,
} from "@/lib/signups/forms-schema";

import { BuilderSection, CheckboxRow, InlineNotice, Pill } from "./builder-ui";

/**
 * Which of the club's ways to pay this form offers. A paid form with a spot cap can only use the
 * club's Stripe method (the spot is held while the card is authorized), so every other method is
 * locked with the reason next to it.
 */
export function PaymentMethodsSelector({
  form,
  methods,
  selectedIds,
  usingDefaults,
  notice,
  disabled,
  onChange,
}: {
  form: Pick<FormDraft, "capacity" | "collect_payment">;
  methods: readonly PaymentMethodOption[];
  selectedIds: readonly string[];
  usingDefaults: boolean;
  notice: string | null;
  disabled: boolean;
  onChange: (ids: string[]) => void;
}) {
  const stripeOnly = requiresStripeOnly(form);
  const selected = new Set(selectedIds);

  function toggle(id: string, checked: boolean) {
    const next = methods.map((method) => method.id).filter((candidate) => (candidate === id ? checked : selected.has(candidate)));
    onChange(next);
  }

  return (
    <BuilderSection
      title="Ways to pay"
      description={
        <>
          Choose how families can pay for this form. Manage the list under{" "}
          <Link className="font-medium text-primary underline-offset-4 hover:underline" href="/admin/signups/payment-methods">
            Ways to pay
          </Link>
          .
        </>
      }
    >
      {stripeOnly && (
        <InlineNotice tone="info">
          This paid form has a spot cap, so it can only take card payments through Stripe. The spot is held while the
          card is authorized, which manual ways to pay cannot do.
        </InlineNotice>
      )}
      {notice && <InlineNotice tone="warning">{notice}</InlineNotice>}
      {usingDefaults && methods.length > 0 && (
        <p className="text-xs text-muted-foreground">Every enabled way to pay this form can use is selected. Change any to choose your own.</p>
      )}
      {methods.length === 0 ? (
        <p className="text-sm text-muted-foreground">This club has no ways to pay yet. Add one under Ways to pay before publishing a paid form.</p>
      ) : (
        <div className="flex flex-col">
          {methods.map((method) => {
            const allowed = isMethodAllowedOnForm(method, form);
            return (
              <CheckboxRow
                key={method.id}
                checked={selected.has(method.id)}
                disabled={disabled || (!allowed && !selected.has(method.id))}
                onChange={(checked) => toggle(method.id, checked)}
                label={
                  <span className="flex flex-wrap items-center gap-2">
                    {method.label}
                    {method.kind === "provider" ? <Pill tone="info">Card</Pill> : <Pill>Manual</Pill>}
                    {!method.enabled && <Pill tone="warning">Turned off</Pill>}
                  </span>
                }
                description={
                  !allowed
                    ? "Not available on a paid form with a spot cap. Only Stripe can hold a spot while the card is authorized."
                    : !method.enabled
                      ? "Turned off under Ways to pay, so families will not see it."
                      : undefined
                }
              />
            );
          })}
        </div>
      )}
    </BuilderSection>
  );
}
