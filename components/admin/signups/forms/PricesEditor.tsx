"use client";

import { useState } from "react";

import { ADMIN_INPUT_CLASS, ADMIN_LABEL_CLASS } from "@/components/admin/form-styles";
import { Button } from "@/components/ui/button";
import {
  FORM_LIMITS,
  formatCents,
  isPriceReferenced,
  parseDollarsToCents,
  partitionPrices,
  priceAmountText,
  removePriceFromDraft,
  type FormPriceDraft,
} from "@/lib/signups/forms-schema";

import { BuilderSection, ICON_BUTTON_CLASS, Pill } from "./builder-ui";

function PriceRow({
  price,
  referenced,
  disabled,
  onChange,
  onRemove,
}: {
  price: FormPriceDraft;
  referenced: boolean;
  disabled: boolean;
  onChange: (price: FormPriceDraft) => void;
  onRemove: () => void;
}) {
  // The typed text is kept only while the field is focused; otherwise the input shows the draft's
  // amount, so Discard, Reload latest and Restore always display what the draft holds.
  const [editingText, setEditingText] = useState<string | null>(null);
  const amountText = priceAmountText(editingText, price.amount_cents);
  const invalidAmount = amountText.trim() !== "" && parseDollarsToCents(amountText) === null;
  return (
    <li className="rounded-xl border border-border p-4" data-signups-price={price.id ?? "new"}>
      <div className="flex flex-wrap items-center gap-2">
        {referenced && <Pill tone="warning">In use by existing sign-ups — removing deactivates it</Pill>}
        <span className="ml-auto">
          <button type="button" className={ICON_BUTTON_CLASS} aria-label={`Remove price ${price.label || "option"}`} disabled={disabled} onClick={onRemove}>
            ✕
          </button>
        </span>
      </div>
      <div className="mt-3 grid gap-3 sm:grid-cols-[1fr_12rem]">
        <label>
          <span className={ADMIN_LABEL_CLASS}>Price name</span>
          <input
            className={ADMIN_INPUT_CLASS}
            value={price.label}
            maxLength={FORM_LIMITS.label}
            disabled={disabled}
            placeholder="For example: Full season"
            onChange={(event) => onChange({ ...price, label: event.target.value })}
          />
        </label>
        <label>
          <span className={ADMIN_LABEL_CLASS}>Amount (USD)</span>
          <input
            className={ADMIN_INPUT_CLASS}
            inputMode="decimal"
            value={amountText}
            disabled={disabled}
            placeholder="0.00"
            aria-invalid={invalidAmount || undefined}
            onBlur={() => setEditingText(null)}
            onChange={(event) => {
              setEditingText(event.target.value);
              onChange({ ...price, amount_cents: parseDollarsToCents(event.target.value) ?? 0 });
            }}
          />
          {invalidAmount && <span className="mt-1 block text-xs text-destructive">Enter an amount like 25 or 25.50.</span>}
        </label>
      </div>
    </li>
  );
}

/**
 * Price options for a paid form. New prices carry no id until the database gives them one. A price
 * a sign-up already points at is never deleted: removing it moves it to the inactive list.
 */
export function PricesEditor({
  prices,
  referencedPriceIds,
  disabled,
  onChange,
}: {
  prices: readonly FormPriceDraft[];
  referencedPriceIds: readonly string[];
  disabled: boolean;
  onChange: (prices: FormPriceDraft[]) => void;
}) {
  const { active, inactive } = partitionPrices(prices);
  const replace = (index: number, price: FormPriceDraft) =>
    onChange(prices.map((candidate, position) => (position === index ? price : candidate)));

  return (
    <BuilderSection
      title="Prices"
      description="Families pick one price when they sign up. Every price must be at least $0.01; for a free form, turn off payment."
      actions={
        <Button
          type="button"
          variant="outline"
          className="min-h-11"
          disabled={disabled || prices.length >= FORM_LIMITS.prices}
          onClick={() => onChange([...prices, { id: null, label: "", amount_cents: 0, active: true }])}
        >
          Add price
        </Button>
      }
    >
      {active.length === 0 && <p className="text-sm text-muted-foreground">No active prices. Add one before publishing this paid form.</p>}
      <ul className="flex flex-col gap-3">
        {active.map(({ price, index }) => (
          <PriceRow
            // Remounts when the list changes length so the typed amount follows the right row.
            key={`${price.id ?? "new"}:${index}:${prices.length}`}
            price={price}
            referenced={isPriceReferenced(price, referencedPriceIds)}
            disabled={disabled}
            onChange={(next) => replace(index, next)}
            onRemove={() => onChange(removePriceFromDraft(prices, index, referencedPriceIds))}
          />
        ))}
      </ul>
      {inactive.length > 0 && (
        <div className="flex flex-col gap-2 border-t border-border pt-4">
          <h3 className="text-sm font-semibold text-foreground">Inactive price options</h3>
          <p className="text-xs text-muted-foreground">
            Families can no longer pick these. They stay because existing sign-ups use them.
          </p>
          <ul className="divide-y divide-border rounded-xl border border-border">
            {inactive.map(({ price, index }) => (
              <li key={`${price.id ?? "new"}:${index}`} className="flex flex-wrap items-center gap-3 px-4 py-2">
                <span className="min-w-0 flex-1 text-sm text-foreground">
                  {price.label} · {formatCents(price.amount_cents)}
                </span>
                {isPriceReferenced(price, referencedPriceIds) && <Pill>In use by existing sign-ups</Pill>}
                <Button type="button" variant="outline" className="min-h-11" disabled={disabled} onClick={() => replace(index, { ...price, active: true })}>
                  Reactivate
                </Button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </BuilderSection>
  );
}
