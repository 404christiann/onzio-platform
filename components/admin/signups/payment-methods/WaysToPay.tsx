"use client";

import { useState } from "react";

import { AdminSwitch } from "@/components/admin/ui/AdminSwitch";
import { Button } from "@/components/ui/button";
import {
  draftFromMethod,
  stripeProviderDraft,
  type ClubPaymentMethod,
  type PaymentMethodDraft,
} from "@/lib/signups/payment-methods-schema";
import type { StripeConnectStatus } from "@/lib/signups/payment-methods-service";

import { BuilderSection, ICON_BUTTON_CLASS, InlineNotice, Pill } from "../forms/builder-ui";
import { createOperationTracker, signupsRequest } from "../forms/signups-request";
import { ManualMethodDialog } from "./ManualMethodDialog";
import { StripeConnectCard } from "./StripeConnectCard";

type SaveResponse = { paymentMethod: ClubPaymentMethod };
type ListResponse = { paymentMethods: ClubPaymentMethod[]; stripeConnect: StripeConnectStatus };

const CHANGED_ELSEWHERE =
  "Someone else changed this way to pay, so your change was not saved. Check the latest version in the list, then try again.";
const CHANGED_WHILE_EDITING =
  "Someone else changed this way to pay while you were editing. Your changes are still here. Save again to replace theirs.";
const HALF_MOVED = "The new order was only partly saved. Check the list, then move it again.";

/**
 * The club's ways to pay for sign-up forms: card payments through Stripe and any number of manual
 * methods. Every change goes through onzio.save_club_payment_method (owners and admins only);
 * after each change the list is read again.
 */
export function WaysToPay({
  initialMethods,
  initialStripeConnect,
  canEdit,
}: {
  initialMethods: readonly ClubPaymentMethod[];
  initialStripeConnect: StripeConnectStatus;
  canEdit: boolean;
}) {
  const [methods, setMethods] = useState<readonly ClubPaymentMethod[]>(initialMethods);
  const [stripeConnect, setStripeConnect] = useState(initialStripeConnect);
  const [busy, setBusy] = useState(false);
  const [banner, setBanner] = useState<{ tone: "success" | "error"; message: string } | null>(null);
  const [editing, setEditing] = useState<{ key: number; draft: PaymentMethodDraft } | null>(null);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [tracker] = useState(createOperationTracker);

  const stripeMethod = methods.find((method) => method.kind === "provider" && method.provider === "stripe") ?? null;
  const manual = methods.filter((method) => method.kind === "manual");
  const nextPosition = methods.reduce((max, method) => Math.max(max, method.position + 1), 0);

  async function refresh(): Promise<ClubPaymentMethod[] | null> {
    const result = await signupsRequest<ListResponse>("/api/admin/signups/payment-methods");
    if (result.ok) {
      setMethods(result.data.paymentMethods);
      setStripeConnect(result.data.stripeConnect);
      return result.data.paymentMethods;
    }
    return null;
  }

  /** Saves one method; returns the error, or null on success. */
  async function saveMethod(draft: PaymentMethodDraft, successMessage: string): Promise<{ code: string; message: string } | null> {
    const operationId = tracker.idFor("save_club_payment_method", draft);
    const result = await signupsRequest<SaveResponse>("/api/admin/signups/payment-methods", {
      method: "POST",
      body: { operationId, method: draft },
    });
    if (!result.ok) {
      return { code: result.code, message: result.code === "REVISION_CONFLICT" ? CHANGED_ELSEWHERE : result.message };
    }
    tracker.settle();
    setBanner({ tone: "success", message: successMessage });
    return null;
  }

  async function run(draft: PaymentMethodDraft, successMessage: string) {
    setBusy(true);
    setBanner(null);
    const error = await saveMethod(draft, successMessage);
    if (error) setBanner({ tone: "error", message: error.message });
    await refresh();
    setBusy(false);
  }

  async function saveFromDialog(draft: PaymentMethodDraft) {
    setBusy(true);
    setDialogError(null);
    const error = await saveMethod(draft, draft.id ? "Saved." : `Added ${draft.label}.`);
    if (!error) setEditing(null);
    const latest = await refresh();
    if (error) {
      const current = error.code === "REVISION_CONFLICT" ? latest?.find((method) => method.id === draft.id) : undefined;
      // The dialog keeps what was typed; saving again then replaces the version just loaded, knowingly.
      if (current) {
        setEditing((open) => open && { ...open, draft: { ...open.draft, expected_revision: current.revision } });
      }
      setDialogError(current ? CHANGED_WHILE_EDITING : error.message);
    }
    setBusy(false);
  }

  /** Swaps two neighbouring manual methods by saving each with the other's place in the list. */
  async function move(index: number, direction: -1 | 1) {
    const current = manual[index];
    const other = manual[index + direction];
    if (!current || !other) return;
    setBusy(true);
    setBanner(null);
    // Distinct positions even when both rows share one (every new row starts at the next free spot).
    const [first, second] = current.position === other.position
      ? direction === -1 ? [other.position, other.position + 1] : [other.position + 1, other.position]
      : [other.position, current.position];
    const firstError = await saveMethod({ ...draftFromMethod(current), position: first }, "Order saved.");
    const secondError = firstError ? null : await saveMethod({ ...draftFromMethod(other), position: second }, "Order saved.");
    if (firstError) setBanner({ tone: "error", message: firstError.message });
    else if (secondError) setBanner({ tone: "error", message: HALF_MOVED });
    await refresh();
    setBusy(false);
  }

  const disabled = !canEdit;

  return (
    <div className="flex flex-col gap-4" data-signups-ways-to-pay="">
      {banner && <InlineNotice tone={banner.tone}>{banner.message}</InlineNotice>}

      <StripeConnectCard
        status={stripeConnect}
        method={stripeMethod}
        disabled={disabled}
        busy={busy}
        onAdd={() => void run(stripeProviderDraft(nextPosition), "Card payments are now offered on sign-up forms.")}
        onToggle={(enabled) =>
          stripeMethod &&
          void run(
            { ...draftFromMethod(stripeMethod), enabled },
            enabled ? "Card payments turned on." : "Card payments turned off.",
          )
        }
      />

      <BuilderSection
        title="Other ways to pay"
        description="Zelle, cash, checks or a payment link. Families see your instructions and you mark the sign-up paid yourself."
        actions={
          <Button
            type="button"
            variant="outline"
            className="min-h-11"
            disabled={disabled || busy}
            onClick={() => {
              setDialogError(null);
              setEditing({
                key: Date.now(),
                draft: { id: null, expected_revision: null, kind: "manual", provider: null, label: "", instructions: null, link_url: null, enabled: true, position: nextPosition },
              });
            }}
          >
            Add a way to pay
          </Button>
        }
      >
        {manual.length === 0 ? (
          <p className="text-sm text-muted-foreground">No other ways to pay yet.</p>
        ) : (
          <ul className="divide-y divide-border rounded-xl border border-border">
            {manual.map((method, index) => (
              <li key={method.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-2 text-sm font-medium text-foreground">
                    {method.label}
                    {!method.enabled && <Pill tone="warning">Turned off</Pill>}
                  </span>
                  {method.instructions && <span className="mt-0.5 block truncate text-xs text-muted-foreground">{method.instructions}</span>}
                  {method.link_url && <span className="mt-0.5 block truncate text-xs text-muted-foreground">{method.link_url}</span>}
                </span>
                <AdminSwitch
                  checked={method.enabled}
                  label={`Offer ${method.label}`}
                  disabled={disabled || busy}
                  onCheckedChange={(enabled) =>
                    void run({ ...draftFromMethod(method), enabled }, enabled ? `${method.label} turned on.` : `${method.label} turned off.`)
                  }
                />
                <button type="button" className={ICON_BUTTON_CLASS} aria-label={`Move ${method.label} up`} disabled={disabled || busy || index === 0} onClick={() => void move(index, -1)}>
                  ↑
                </button>
                <button type="button" className={ICON_BUTTON_CLASS} aria-label={`Move ${method.label} down`} disabled={disabled || busy || index === manual.length - 1} onClick={() => void move(index, 1)}>
                  ↓
                </button>
                <Button
                  type="button"
                  variant="outline"
                  className="min-h-11"
                  disabled={disabled || busy}
                  onClick={() => {
                    setDialogError(null);
                    setEditing({ key: Date.now(), draft: draftFromMethod(method) });
                  }}
                >
                  Edit
                </Button>
              </li>
            ))}
          </ul>
        )}
      </BuilderSection>

      {editing && (
        <ManualMethodDialog
          key={editing.key}
          initial={editing.draft}
          busy={busy}
          error={dialogError}
          onCancel={() => setEditing(null)}
          onSave={(draft) => void saveFromDialog(draft)}
        />
      )}
    </div>
  );
}
