"use client";

import { AdminSwitch } from "@/components/admin/ui/AdminSwitch";
import { Button } from "@/components/ui/button";
import type { ClubPaymentMethod } from "@/lib/signups/payment-methods-schema";
import type { StripeConnectStatus } from "@/lib/signups/payment-methods-service";

import { BuilderSection, InlineNotice, Pill } from "../forms/builder-ui";

/**
 * Card payments through the club's own Stripe account. Onboarding stays on the existing
 * /api/stripe/connect flow; this card only reads its status and turns the club's Stripe way to pay
 * on or off for sign-up forms.
 */
export function StripeConnectCard({
  status,
  method,
  disabled,
  busy,
  onAdd,
  onToggle,
}: {
  status: StripeConnectStatus;
  method: ClubPaymentMethod | null;
  disabled: boolean;
  busy: boolean;
  onAdd: () => void;
  onToggle: (enabled: boolean) => void;
}) {
  const steps = [
    { label: "Account connected", done: status.connected },
    { label: "Details submitted", done: status.detailsSubmitted },
    { label: "Charges enabled", done: status.chargesEnabled },
    { label: "Payouts enabled", done: status.payoutsEnabled },
  ];
  const ready = status.connected && status.chargesEnabled;
  return (
    <BuilderSection
      title="Card payments (Stripe)"
      description="Families pay by card and the money goes to the club's own Stripe account. Paid forms with a spot cap need this."
      actions={ready ? <Pill tone="success">Ready</Pill> : <Pill tone="warning">Not ready</Pill>}
    >
      <ul className="grid gap-2 sm:grid-cols-2">
        {steps.map((step) => (
          <li key={step.label} className="flex items-center gap-2 text-sm">
            <span
              aria-hidden="true"
              className={step.done ? "grid size-5 place-items-center rounded-full bg-success/10 text-xs text-success" : "grid size-5 place-items-center rounded-full bg-warning/10 text-xs text-warning-ink"}
            >
              {step.done ? "✓" : "!"}
            </span>
            {step.label}
            <span className="sr-only">{step.done ? " (done)" : " (pending)"}</span>
          </li>
        ))}
      </ul>
      {!ready && (
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
          <p className="flex-1 text-sm text-muted-foreground">
            {status.connected
              ? "Stripe still needs a few details before it can take payments. Continue onboarding to finish."
              : "Connect the club's Stripe account to take card payments."}
          </p>
          <form action="/api/stripe/connect" method="post">
            <Button type="submit" className="min-h-11" disabled={disabled}>
              {status.connected ? "Continue onboarding" : "Connect Stripe"}
            </Button>
          </form>
        </div>
      )}
      {method ? (
        <div className="flex flex-wrap items-center gap-3 border-t border-border pt-4">
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-medium text-foreground">Offer card payments on sign-up forms</span>
            <span className="block text-xs text-muted-foreground">Shown to families as &ldquo;{method.label}&rdquo;.</span>
          </span>
          <AdminSwitch
            checked={method.enabled}
            label="Offer card payments on sign-up forms"
            disabled={disabled || busy}
            disabledReason={disabled ? "Editing is paused for this club right now." : undefined}
            onCheckedChange={onToggle}
          />
        </div>
      ) : (
        <div className="flex flex-col gap-3 border-t border-border pt-4 sm:flex-row sm:items-center">
          <p className="flex-1 text-sm text-muted-foreground">Card payments are not offered on sign-up forms yet.</p>
          <Button type="button" variant="outline" className="min-h-11" disabled={disabled || busy} onClick={onAdd}>
            Offer card payments
          </Button>
        </div>
      )}
      {method?.enabled && !status.chargesEnabled && (
        <InlineNotice tone="warning">
          Card payments are turned on, but Stripe cannot take payments yet. Families will not be able to pay by card until
          onboarding is finished.
        </InlineNotice>
      )}
    </BuilderSection>
  );
}
