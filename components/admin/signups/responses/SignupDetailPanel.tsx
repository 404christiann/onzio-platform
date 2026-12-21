"use client";

import Link from "next/link";
import { useMemo, useState, type ReactNode } from "react";

import { AdminPanel } from "@/components/admin/AdminPage";
import { ADMIN_INPUT_CLASS, ADMIN_LABEL_CLASS } from "@/components/admin/form-styles";
import { Button } from "@/components/ui/button";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { formatCents, parseDollarsToCents } from "@/lib/signups/forms-schema";
import {
  SIGNUP_LIST_LIMITS,
  isStaffConfirmedPayment,
  participantNameFromAnswers,
  paymentReminderApplies,
  type SignupListRow,
  type SignupResponseDetail,
} from "@/lib/signups/responses-schema";

import { CheckboxRow, InlineNotice, Pill } from "../forms/builder-ui";
import { createOperationTracker, signupsRequest } from "../forms/signups-request";

// SIGNUPS P7: one sign-up in full (answers with their question labels, waivers, payment history)
// and the owner/admin actions. Every action calls /api/admin/signups/responses/[id]/** with an
// operation id, shows the server's own message on failure, then reloads this sign-up and tells the
// list to refresh. Badges here are shared with the list.

// ---- Shared formatting and badges -------------------------------------------------------------

export function formatDateTime(value: string | null, timeZone: string): string {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short", timeZone });
}

export function SpotPaymentBadges({ row, timeZone }: { row: SignupListRow; timeZone: string }) {
  const badges: ReactNode[] = [];
  if (row.cancelled_at) badges.push(<Pill key="cancelled" tone="muted">Canceled</Pill>);
  else if (row.spot_confirmed) badges.push(<Pill key="confirmed" tone="success">Confirmed</Pill>);

  if (row.has_active_hold) {
    badges.push(
      <Pill key="hold" tone="info">
        Hold in progress
        {row.active_hold_capture_before ? ` · until ${formatDateTime(row.active_hold_capture_before, timeZone)}` : ""}
      </Pill>,
    );
  } else if (row.payment_status === "unpaid" && !row.cancelled_at) {
    badges.push(<Pill key="pending" tone="warning">Pending payment (no spot held)</Pill>);
  }
  if (row.payment_status === "paid") {
    badges.push(
      <Pill key="paid" tone="success">Paid{row.payment_method_label ? ` · ${row.payment_method_label}` : ""}</Pill>,
    );
  } else if (row.payment_status === "waived") {
    badges.push(<Pill key="waived" tone="info">Waived</Pill>);
  } else if (row.payment_status === "refunded") {
    const partial = row.amount_refunded_cents < row.amount_cents;
    badges.push(
      <Pill key="refunded" tone="muted">
        Refunded{partial ? ` ${formatCents(row.amount_refunded_cents)} / ${formatCents(row.amount_cents)}` : ""}
      </Pill>,
    );
  } else if (row.payment_status === null) {
    badges.push(<Pill key="free" tone="muted">Free</Pill>);
  }
  return <span className="flex flex-wrap gap-1.5">{badges}</span>;
}

function signedForNames(row: SignupListRow): string[] {
  const names = row.waiver_statuses
    .filter((status) => status.signed)
    .map((status) => status.signed_for_name || status.typed_name || "")
    .filter((name) => name.trim() !== "");
  return [...new Set(names)];
}

export function WaiverBadges({ row }: { row: SignupListRow }) {
  if (row.waivers_required_count === 0) return <Pill tone="muted">No waiver</Pill>;
  const names = signedForNames(row);
  return (
    <span className="flex flex-col gap-1">
      {row.all_waivers_signed ? (
        <Pill tone="success">✓ Signed{names.length > 0 ? ` · ${names.join(", ")}` : ""}</Pill>
      ) : (
        <Pill tone="warning">
          {row.waivers_signed_count} / {row.waivers_required_count} signed
        </Pill>
      )}
      {row.has_email_matched_waiver && (
        <span className="text-xs text-muted-foreground" data-signup-email-match="">
          Matched by email
          {row.email_matched_signed_for_names.length > 0
            ? ` — signed for: ${row.email_matched_signed_for_names.join(", ")}`
            : ""}
        </span>
      )}
    </span>
  );
}

export function participantLabel(row: SignupListRow): string {
  return participantNameFromAnswers(row.answers) || row.contact_email;
}

// ---- Detail -----------------------------------------------------------------------------------

type ActionKind = "mark-paid" | "undo-mark-paid" | "waive" | "mark-refunded" | "cancel";

const ACTION_LABELS: Record<ActionKind, string> = {
  "mark-paid": "Mark paid",
  "undo-mark-paid": "Undo mark paid",
  waive: "Waive payment",
  "mark-refunded": "Mark refunded",
  cancel: "Cancel sign-up",
};

const SUCCESS_COPY: Record<ActionKind, string> = {
  "mark-paid": "Marked paid. The spot is confirmed.",
  "undo-mark-paid": "Mark paid was undone. The payment is unpaid again.",
  waive: "Payment waived. The spot is confirmed.",
  "mark-refunded": "Refund recorded.",
  cancel: "Sign-up canceled.",
};

const EVENT_STATUS_TEXT: Record<string, string> = {
  unpaid: "Unpaid",
  paid: "Paid",
  waived: "Waived",
  refunded: "Refunded",
};

const ACTOR_TEXT: Record<string, string> = { user: "Staff", provider: "Payment provider", system: "Onzio" };

function answerText(value: unknown): string {
  if (value === null || value === undefined || value === "") return "—";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "string" || typeof value === "number") return String(value);
  return JSON.stringify(value);
}

type Notice = { tone: "success" | "error" | "warning"; text: string };

export function SignupDetailPanel({
  initial,
  canEdit,
  timeZone,
  onChanged,
  showPageLink = false,
}: {
  initial: SignupResponseDetail;
  /** Content editing allowed: waiver reminders need it; money buttons do not. */
  canEdit: boolean;
  timeZone: string;
  /** Called after every successful action, so the list can refresh. */
  onChanged?: () => void;
  showPageLink?: boolean;
}) {
  const [detail, setDetail] = useState(initial);
  const [active, setActive] = useState<ActionKind | null>(null);
  const [note, setNote] = useState("");
  const [methodId, setMethodId] = useState("");
  const [refundText, setRefundText] = useState("");
  const [releaseSpot, setReleaseSpot] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [tracker] = useState(createOperationTracker);

  const row = detail.signup;
  const base = `/api/admin/signups/responses/${row.signup_id}` as const;
  const holdOrCancelled = row.has_active_hold || row.cancelled_at !== null;
  const canMarkPaid = row.payment_status === "unpaid" && !holdOrCancelled;
  const canUndo = isStaffConfirmedPayment(row);
  const canRefund =
    (row.payment_status === "paid" || row.payment_status === "refunded") && row.amount_refunded_cents < row.amount_cents;
  const canRemindPayment = paymentReminderApplies(row);

  const answerRows = useMemo(() => {
    const labelled = detail.fields.map((field) => ({ key: field.key, label: field.label, value: row.answers[field.key] }));
    const known = new Set(detail.fields.map((field) => field.key));
    const extra = Object.keys(row.answers)
      .filter((key) => !known.has(key))
      .map((key) => ({ key, label: key, value: row.answers[key] }));
    return [...labelled, ...extra];
  }, [detail.fields, row.answers]);

  function openAction(kind: ActionKind) {
    setActive(kind);
    setNote("");
    setMethodId("");
    setReleaseSpot(true);
    setRefundText(kind === "mark-refunded" ? (row.amount_cents / 100).toFixed(2) : "");
    setNotice(null);
  }

  async function reload() {
    const result = await signupsRequest<SignupResponseDetail>(base);
    if (result.ok) setDetail(result.data);
  }

  async function runAction(kind: ActionKind) {
    let payload: Record<string, unknown>;
    if (kind === "mark-refunded") {
      const cents = parseDollarsToCents(refundText);
      if (cents === null || cents < 1) {
        setNotice({ tone: "error", text: "Enter the total refunded so far, in dollars." });
        return;
      }
      payload = { amountRefundedCents: cents, releaseSpot, reason: note.trim() || null };
    } else if (kind === "cancel") {
      payload = {};
    } else if (kind === "mark-paid") {
      payload = { methodId: methodId || null, reason: note.trim() || null };
    } else {
      payload = { reason: note.trim() || null };
    }
    setBusy(kind);
    setNotice(null);
    const result = await signupsRequest<{ hasActiveHold?: boolean }>(`${base}/${kind}` as const, {
      method: "POST",
      body: { ...payload, operationId: tracker.idFor(kind, payload) },
    });
    setBusy(null);
    if (!result.ok) {
      setNotice({ tone: "error", text: result.message });
      return;
    }
    tracker.settle();
    setActive(null);
    setNotice(
      kind === "cancel" && result.data.hasActiveHold
        ? {
            tone: "warning",
            text: "Sign-up canceled. A card authorization is still on hold; Onzio releases it automatically, so the family is not charged.",
          }
        : { tone: "success", text: SUCCESS_COPY[kind] },
    );
    await reload();
    onChanged?.();
  }

  async function remind(body: { kind: "payment" } | { kind: "waiver"; waiverId: string }) {
    const key = body.kind === "payment" ? "remind-payment" : `remind-${body.waiverId}`;
    setBusy(key);
    setNotice(null);
    const result = await signupsRequest<{ emailStatus?: { status?: string } }>(`${base}/remind` as const, {
      method: "POST",
      body: { ...body, operationId: tracker.idFor(key, body) },
    });
    setBusy(null);
    if (!result.ok) {
      setNotice({ tone: "error", text: result.message });
      return;
    }
    tracker.settle();
    const status = result.data.emailStatus?.status;
    setNotice(
      status === "sent"
        ? { tone: "success", text: `Reminder sent to ${row.contact_email}.` }
        : status === "skipped"
          ? { tone: "warning", text: "Email is not set up for this club yet, so no reminder was emailed." }
          : { tone: "error", text: "The reminder email could not be delivered. Try again in a few minutes." },
    );
    if (body.kind === "waiver") await reload();
    onChanged?.();
  }

  return (
    <div className="flex flex-col gap-4" data-signup-detail={row.signup_id}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="truncate font-body text-lg font-semibold text-foreground">{participantLabel(row)}</h2>
          <p className="text-sm text-muted-foreground">
            {row.contact_email} · {row.participant_type === "minor" ? "Kid" : "Adult"} · {row.form_title}
          </p>
          <p className="text-xs text-muted-foreground">Submitted {formatDateTime(row.submitted_at, timeZone)}</p>
        </div>
        {showPageLink && (
          <Link href={`/admin/signups/responses/${row.signup_id}`} className="text-sm font-medium text-primary underline-offset-4 hover:underline">
            Open full page
          </Link>
        )}
      </div>

      {notice && <InlineNotice tone={notice.tone}>{notice.text}</InlineNotice>}

      <AdminPanel>
        <h3 className="mb-3 font-body text-sm font-semibold text-foreground">Spot and payment</h3>
        <SpotPaymentBadges row={row} timeZone={timeZone} />
        <dl className="mt-3 grid grid-cols-1 gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
          <div><dt className="inline text-muted-foreground">Price: </dt><dd className="inline">{row.price_label ?? "Free"}</dd></div>
          {row.amount_cents > 0 && (
            <div><dt className="inline text-muted-foreground">Amount: </dt><dd className="inline">{formatCents(row.amount_cents)}</dd></div>
          )}
          {row.amount_refunded_cents > 0 && (
            <div><dt className="inline text-muted-foreground">Refunded: </dt><dd className="inline">{formatCents(row.amount_refunded_cents)}</dd></div>
          )}
          {row.payment_method_label && (
            <div><dt className="inline text-muted-foreground">Paid by: </dt><dd className="inline">{row.payment_method_label}</dd></div>
          )}
          {row.cancelled_at && (
            <div><dt className="inline text-muted-foreground">Canceled: </dt><dd className="inline">{formatDateTime(row.cancelled_at, timeZone)}</dd></div>
          )}
        </dl>
        {row.has_active_hold && (
          <div className="mt-3">
            <InlineNotice tone="info">
              A card payment is on hold for this sign-up. It is settled automatically; you cannot mark it paid or waive it meanwhile.
            </InlineNotice>
          </div>
        )}

        <div className="mt-4 flex flex-wrap gap-2">
          {row.payment_status !== null && (
            <Button type="button" variant="outline" className="min-h-11" disabled={!canMarkPaid || busy !== null} onClick={() => openAction("mark-paid")}>
              Mark paid
            </Button>
          )}
          {canUndo && (
            <Button type="button" variant="outline" className="min-h-11" disabled={busy !== null} onClick={() => openAction("undo-mark-paid")}>
              Undo mark paid
            </Button>
          )}
          {canMarkPaid && (
            <Button type="button" variant="outline" className="min-h-11" disabled={busy !== null} onClick={() => openAction("waive")}>
              Waive
            </Button>
          )}
          {canRefund && (
            <Button type="button" variant="outline" className="min-h-11" disabled={busy !== null} onClick={() => openAction("mark-refunded")}>
              Mark refunded
            </Button>
          )}
          {canRemindPayment && (
            <Button type="button" variant="outline" className="min-h-11" disabled={busy !== null} onClick={() => remind({ kind: "payment" })}>
              {busy === "remind-payment" ? "Sending…" : "Send payment reminder"}
            </Button>
          )}
          {!row.cancelled_at && (
            <Button type="button" variant="outline" className="min-h-11 text-destructive" disabled={busy !== null} onClick={() => openAction("cancel")}>
              Cancel sign-up
            </Button>
          )}
        </div>

        {active && (
          <div className="mt-4 flex flex-col gap-3 rounded-xl border border-border p-4" data-signup-action={active}>
            <p className="font-body text-sm font-semibold text-foreground">{ACTION_LABELS[active]}</p>
            {active === "cancel" && (
              <p className="text-sm text-muted-foreground">
                This releases the spot. The family keeps their sign-up record.
                {row.has_active_hold ? " The card hold is released automatically, so they are not charged." : ""}
              </p>
            )}
            {active === "mark-paid" && (
              <label>
                <span className={ADMIN_LABEL_CLASS}>How they paid (optional)</span>
                <NativeSelect value={methodId} onChange={(event) => setMethodId(event.target.value)}>
                  <NativeSelectOption value="">Not specified</NativeSelectOption>
                  {detail.manualPaymentMethods.map((method) => (
                    <NativeSelectOption key={method.id} value={method.id}>{method.label}</NativeSelectOption>
                  ))}
                </NativeSelect>
              </label>
            )}
            {active === "mark-refunded" && (
              <>
                <label>
                  <span className={ADMIN_LABEL_CLASS}>Total refunded so far (USD)</span>
                  <input
                    className={ADMIN_INPUT_CLASS}
                    inputMode="decimal"
                    value={refundText}
                    onChange={(event) => setRefundText(event.target.value)}
                  />
                  <span className="mt-1 block text-xs text-muted-foreground">
                    Paid {formatCents(row.amount_cents)}
                    {row.amount_refunded_cents > 0 ? `, already refunded ${formatCents(row.amount_refunded_cents)}` : ""}.
                  </span>
                </label>
                <CheckboxRow
                  checked={releaseSpot}
                  onChange={setReleaseSpot}
                  label="Release spot"
                  description="Cancels the sign-up so someone else can take the spot."
                />
              </>
            )}
            {active !== "cancel" && (
              <label>
                <span className={ADMIN_LABEL_CLASS}>Note (optional)</span>
                <input
                  className={ADMIN_INPUT_CLASS}
                  value={note}
                  maxLength={SIGNUP_LIST_LIMITS.reason}
                  onChange={(event) => setNote(event.target.value)}
                />
              </label>
            )}
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                variant={active === "cancel" ? "destructive" : "default"}
                className="min-h-11"
                disabled={busy !== null}
                onClick={() => runAction(active)}
              >
                {busy === active ? "Working…" : active === "cancel" ? "Yes, cancel sign-up" : ACTION_LABELS[active]}
              </Button>
              <Button type="button" variant="outline" className="min-h-11" disabled={busy !== null} onClick={() => setActive(null)}>
                Back
              </Button>
            </div>
          </div>
        )}
      </AdminPanel>

      <AdminPanel>
        <h3 className="mb-3 font-body text-sm font-semibold text-foreground">Waivers</h3>
        {row.waiver_statuses.length === 0 ? (
          <p className="text-sm text-muted-foreground">This form has no waiver.</p>
        ) : (
          <ul className="flex flex-col gap-3">
            {row.waiver_statuses.map((status) => (
              <li key={status.waiver_id} className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0 text-sm">
                  <p className="font-medium text-foreground">{status.waiver_title}</p>
                  {status.signed ? (
                    <p className="text-muted-foreground">
                      Signed by {status.typed_name}
                      {status.signed_for_name ? ` for ${status.signed_for_name}` : ""}
                      {status.signed_at ? ` · ${formatDateTime(status.signed_at, timeZone)}` : ""}
                      {status.match_kind === "email" ? " · Matched by email (standalone link)" : ""}
                    </p>
                  ) : (
                    <p className="text-warning-ink">Not signed yet</p>
                  )}
                </div>
                {!status.signed && !row.cancelled_at && (
                  <Button
                    type="button"
                    variant="outline"
                    className="min-h-11"
                    disabled={!canEdit || busy !== null}
                    title={canEdit ? undefined : "Editing is paused for this club right now."}
                    onClick={() => remind({ kind: "waiver", waiverId: status.waiver_id })}
                  >
                    {busy === `remind-${status.waiver_id}` ? "Sending…" : "Send waiver reminder"}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
        {detail.waiverRequests.length > 0 && (
          <div className="mt-4">
            <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Links sent</p>
            <ul className="flex flex-col gap-1 text-sm text-muted-foreground">
              {detail.waiverRequests.map((request) => (
                <li key={request.id}>
                  {row.waiver_statuses.find((status) => status.waiver_id === request.waiverId)?.waiver_title ?? "Waiver"} ·
                  sent {formatDateTime(request.sentAt, timeZone)} to {request.recipientEmail} · expires {formatDateTime(request.expiresAt, timeZone)}
                </li>
              ))}
            </ul>
          </div>
        )}
      </AdminPanel>

      <AdminPanel>
        <h3 className="mb-3 font-body text-sm font-semibold text-foreground">Answers</h3>
        <dl className="flex flex-col gap-2 text-sm">
          {answerRows.map((answer) => (
            <div key={answer.key} className="grid grid-cols-1 gap-0.5 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)] sm:gap-4">
              <dt className="text-muted-foreground">{answer.label}</dt>
              <dd className="break-words text-foreground">{answerText(answer.value)}</dd>
            </div>
          ))}
        </dl>
      </AdminPanel>

      {(detail.paymentEvents.length > 0 || detail.paymentAttempts.length > 0) && (
        <AdminPanel>
          <h3 className="mb-3 font-body text-sm font-semibold text-foreground">Payment history</h3>
          {detail.paymentEvents.length > 0 && (
            <ol className="flex flex-col gap-2 text-sm">
              {detail.paymentEvents.map((event) => (
                <li key={event.id}>
                  <span className="text-foreground">
                    {event.fromStatus ? `${EVENT_STATUS_TEXT[event.fromStatus] ?? event.fromStatus} → ` : ""}
                    {EVENT_STATUS_TEXT[event.toStatus] ?? event.toStatus}
                  </span>
                  {event.amountCents !== null ? ` · ${formatCents(event.amountCents)}` : ""}
                  <span className="text-muted-foreground">
                    {" "}· {ACTOR_TEXT[event.actorType] ?? event.actorType} · {formatDateTime(event.createdAt, timeZone)}
                  </span>
                  {event.reason && <span className="block text-muted-foreground">Note: {event.reason}</span>}
                </li>
              ))}
            </ol>
          )}
          {detail.paymentAttempts.length > 0 && (
            <div className="mt-4">
              <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Card checkouts</p>
              <ul className="flex flex-col gap-1 text-sm text-muted-foreground">
                {detail.paymentAttempts.map((attempt) => (
                  <li key={attempt.id}>
                    {attempt.provider} · {attempt.outcome}
                    {attempt.captureMode === "manual" ? " · hold" : ""}
                    {attempt.environment === "test" ? " · test" : ""} · {formatDateTime(attempt.createdAt, timeZone)}
                    {attempt.captureBefore ? ` · capture by ${formatDateTime(attempt.captureBefore, timeZone)}` : ""}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </AdminPanel>
      )}
    </div>
  );
}
