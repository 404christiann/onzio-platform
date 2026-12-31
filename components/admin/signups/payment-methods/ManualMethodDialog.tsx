"use client";

import { useState } from "react";

import { ADMIN_INPUT_CLASS, ADMIN_LABEL_CLASS } from "@/components/admin/form-styles";
import { AdminDialog, AdminDialogFooter } from "@/components/admin/ui/AdminDialog";
import { Button } from "@/components/ui/button";
import {
  MANUAL_METHOD_PRESETS,
  PAYMENT_METHOD_LIMITS,
  isHttpsUrl,
  validatePaymentMethodDraft,
  type PaymentMethodDraft,
} from "@/lib/signups/payment-methods-schema";

import { InlineNotice } from "../forms/builder-ui";

/**
 * Create or edit one manual way to pay (Zelle, cash, check, a payment link, ...). Manual methods
 * always save with kind "manual" and no provider; a link must be a full https:// address.
 */
export function ManualMethodDialog({
  initial,
  busy,
  error,
  onCancel,
  onSave,
}: {
  /** The draft to edit; the dialog is open while this is set. Remount (key) per opening. */
  initial: PaymentMethodDraft;
  busy: boolean;
  error: string | null;
  onCancel: () => void;
  onSave: (draft: PaymentMethodDraft) => void;
}) {
  const [draft, setDraft] = useState<PaymentMethodDraft>(initial);
  const [issues, setIssues] = useState<string[]>([]);
  const creating = initial.id === null;
  const linkText = draft.link_url ?? "";
  const linkInvalid = linkText.trim() !== "" && !isHttpsUrl(linkText.trim());

  function submit() {
    const validation = validatePaymentMethodDraft({
      ...draft,
      kind: "manual",
      provider: null,
      // Moves on after a conflict, while the rest of the draft stays as typed.
      expected_revision: initial.expected_revision,
    });
    if (!validation.ok) {
      setIssues(validation.issues.map((issue) => issue.message));
      return;
    }
    setIssues([]);
    onSave(validation.draft);
  }

  return (
    <AdminDialog
      open
      onClose={onCancel}
      title={creating ? "Add a way to pay" : "Edit way to pay"}
      size="md"
      busy={busy}
      analyticsName="signups-manual-payment-method"
      footer={
        <AdminDialogFooter
          primary={
            <Button type="button" className="min-h-11" disabled={busy} onClick={submit}>
              {busy ? "Saving…" : creating ? "Add way to pay" : "Save"}
            </Button>
          }
        >
          <Button type="button" variant="outline" className="min-h-11" disabled={busy} onClick={onCancel}>
            Cancel
          </Button>
        </AdminDialogFooter>
      }
    >
      <div className="flex flex-col gap-4">
        {creating && (
          <div>
            <span className={ADMIN_LABEL_CLASS}>Start from</span>
            <div className="flex flex-wrap gap-2">
              {MANUAL_METHOD_PRESETS.map((preset) => (
                <Button
                  key={preset.id}
                  type="button"
                  variant="outline"
                  className="min-h-11"
                  onClick={() =>
                    setDraft({
                      ...draft,
                      label: preset.label,
                      instructions: preset.instructions || null,
                      link_url: preset.needsLink ? draft.link_url ?? "https://" : null,
                    })
                  }
                >
                  {preset.label}
                </Button>
              ))}
            </div>
          </div>
        )}
        <label>
          <span className={ADMIN_LABEL_CLASS}>Name families see</span>
          <input
            className={ADMIN_INPUT_CLASS}
            value={draft.label}
            maxLength={PAYMENT_METHOD_LIMITS.label}
            placeholder="For example: Zelle"
            onChange={(event) => setDraft({ ...draft, label: event.target.value })}
          />
        </label>
        <label>
          <span className={ADMIN_LABEL_CLASS}>Instructions (optional)</span>
          <textarea
            className={`${ADMIN_INPUT_CLASS} min-h-24`}
            value={draft.instructions ?? ""}
            maxLength={PAYMENT_METHOD_LIMITS.instructions}
            placeholder="Tell families exactly how to pay."
            onChange={(event) => setDraft({ ...draft, instructions: event.target.value })}
          />
        </label>
        <label>
          <span className={ADMIN_LABEL_CLASS}>Payment link (optional)</span>
          <input
            className={ADMIN_INPUT_CLASS}
            type="url"
            inputMode="url"
            value={linkText}
            maxLength={PAYMENT_METHOD_LIMITS.linkUrl}
            placeholder="https://"
            aria-invalid={linkInvalid || undefined}
            onChange={(event) => setDraft({ ...draft, link_url: event.target.value })}
          />
          <span className={linkInvalid ? "mt-1 block text-xs text-destructive" : "mt-1 block text-xs text-muted-foreground"}>
            Must start with https://
          </span>
        </label>
        {issues.length > 0 && (
          <InlineNotice tone="error">
            <ul className="list-disc pl-5">
              {issues.map((issue) => <li key={issue}>{issue}</li>)}
            </ul>
          </InlineNotice>
        )}
        {error && <InlineNotice tone="error">{error}</InlineNotice>}
      </div>
    </AdminDialog>
  );
}
