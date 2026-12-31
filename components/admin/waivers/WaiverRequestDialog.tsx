"use client";

import { useId, useState, useTransition, type FormEvent } from "react";

import { createOperationTracker } from "@/components/admin/signups/forms/signups-request";
import { Button } from "@/components/ui/button";
import { AdminDialog, AdminDialogFooter, AdminDialogSection } from "@/components/admin/ui/AdminDialog";
import {
  WAIVER_REQUEST_DEFAULT_EXPIRY_DAYS,
  WAIVER_REQUEST_MAX_EXPIRY_DAYS,
  type CreatedWaiverRequest,
  type WaiverEmailStatus,
  type WaiverRequestItem,
  type WaiverRequestStatus,
  type WaiverSignatureItem,
} from "@/lib/waiver-contracts";

// ---- Shared admin fetch helper ----------------------------------------------------------------

export class WaiverApiError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "WaiverApiError";
    this.code = code;
  }
}

function readApiError(payload: unknown): { code: string; message: string } | null {
  if (!payload || typeof payload !== "object" || !("error" in payload)) return null;
  const error = (payload as { error: unknown }).error;
  if (!error || typeof error !== "object") return null;
  const { code, message } = error as { code?: unknown; message?: unknown };
  return {
    code: typeof code === "string" ? code : "UNKNOWN",
    message: typeof message === "string" ? message : "The waiver action could not be completed.",
  };
}

/** JSON request against the waiver admin API; non-2xx responses throw WaiverApiError with the server message. */
export async function waiverApi<T>(url: string, init?: { method?: "GET" | "POST"; body?: unknown }): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, {
      method: init?.method ?? "GET",
      credentials: "same-origin",
      cache: "no-store",
      headers: init?.body === undefined ? undefined : { "Content-Type": "application/json" },
      body: init?.body === undefined ? undefined : JSON.stringify(init.body),
    });
  } catch {
    throw new WaiverApiError("NETWORK_ERROR", "Could not reach the server. Check your connection and try again.");
  }
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const error = readApiError(payload);
    throw new WaiverApiError(error?.code ?? "UNKNOWN", error?.message ?? "The waiver action could not be completed.");
  }
  return payload as T;
}

export function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : "The waiver action could not be completed.";
}

export function formatWaiverDate(value: string | null | undefined) {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

export function shortSha(value: string) {
  return value.slice(0, 12);
}

// ---- Presentational bits ----------------------------------------------------------------------

const badgeBase = "inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium";
const tone = {
  green: "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200",
  amber: "bg-amber-100 text-amber-900 dark:bg-amber-900/40 dark:text-amber-200",
  gray: "bg-muted text-muted-foreground",
  red: "bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-200",
} as const;

const STATUS_BADGE: Record<WaiverRequestStatus, { label: string; tone: keyof typeof tone }> = {
  signed: { label: "Signed", tone: "green" },
  pending: { label: "Pending", tone: "amber" },
  expired: { label: "Expired", tone: "gray" },
  revoked: { label: "Revoked", tone: "red" },
};

function EmailStatusBadge({ status }: { status: WaiverEmailStatus }) {
  if (status.status === "sent") return <span className={`${badgeBase} ${tone.green}`}>Email sent</span>;
  if (status.status === "skipped") {
    return (
      <span className="flex flex-wrap items-center gap-2 text-sm">
        <span className={`${badgeBase} ${tone.gray}`}>Email skipped</span>
        <span className="text-muted-foreground">{status.reason}</span>
      </span>
    );
  }
  return (
    <span className="flex flex-wrap items-center gap-2 text-sm">
      <span className={`${badgeBase} ${tone.red}`}>Email failed</span>
      <span className="text-destructive">{status.error}</span>
    </span>
  );
}

const inputClass =
  "h-9 w-full rounded-md border border-input bg-background px-3 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50";

// ---- Dialog -----------------------------------------------------------------------------------

export type WaiverRequestDialogTab = "requests" | "signatures";

export type WaiverRequestDialogProps = {
  open: boolean;
  onClose: () => void;
  waiver: { id: string; title: string; archived: boolean };
  /** Loaded by the parent's open handler; remount with a new `key` per open to reseed. */
  initialRequests?: WaiverRequestItem[];
  initialSignatures?: WaiverSignatureItem[];
  loading?: boolean;
  loadError?: string | null;
  initialTab?: WaiverRequestDialogTab;
  /** Called with the refreshed request list after a link is created. */
  onRequestsChanged?: (requests: WaiverRequestItem[]) => void;
};

export function WaiverRequestDialog({
  open,
  onClose,
  waiver,
  initialRequests = [],
  initialSignatures = [],
  loading = false,
  loadError = null,
  initialTab = "requests",
  onRequestsChanged,
}: WaiverRequestDialogProps) {
  const ids = useId();
  const emailId = `${ids}-email`;
  const expiryId = `${ids}-expiry`;
  const sendId = `${ids}-send`;
  const linkId = `${ids}-link`;

  const [requests, setRequests] = useState(initialRequests);
  const [signatures] = useState(initialSignatures);
  const [tab, setTab] = useState<WaiverRequestDialogTab>(initialTab);
  const [recipientEmail, setRecipientEmail] = useState("");
  const [expiresInDays, setExpiresInDays] = useState(String(WAIVER_REQUEST_DEFAULT_EXPIRY_DAYS));
  const [sendEmail, setSendEmail] = useState(true);
  const [created, setCreated] = useState<CreatedWaiverRequest | null>(null);
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">("idle");
  const [formError, setFormError] = useState<string | null>(null);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const [operations] = useState(createOperationTracker);

  const base = `/api/admin/waivers/${encodeURIComponent(waiver.id)}`;

  function submit(email: string, freshOperation: boolean) {
    const days = Number(expiresInDays);
    if (!Number.isInteger(days) || days < 1 || days > WAIVER_REQUEST_MAX_EXPIRY_DAYS) {
      setFormError(`Expiry must be a whole number of days between 1 and ${WAIVER_REQUEST_MAX_EXPIRY_DAYS}.`);
      return;
    }
    if (freshOperation) operations.settle();
    const content = {
      recipientEmail: email.trim(),
      expiresInDays: days,
      sendEmail,
      signupId: null,
    };
    const body = { ...content, operationId: operations.idFor("request", content) };
    setFormError(null);
    setRefreshError(null);
    startTransition(async () => {
      try {
        const result = await waiverApi<{ request: CreatedWaiverRequest }>(`${base}/requests`, { method: "POST", body });
        operations.settle();
        setCreated(result.request);
        setCopyState("idle");
        setRecipientEmail("");
      } catch (error) {
        // The first try did go through, but its link cannot be shown again: the next one is a new link.
        if (error instanceof WaiverApiError && error.code === "WAIVER_REQUEST_REPLAYED") operations.settle();
        setFormError(errorMessage(error));
        return;
      }
      try {
        const refreshed = await waiverApi<{ requests: WaiverRequestItem[] }>(`${base}/requests`);
        setRequests(refreshed.requests);
        onRequestsChanged?.(refreshed.requests);
      } catch (error) {
        setRefreshError(`The link was created, but the list could not be refreshed: ${errorMessage(error)}`);
      }
    });
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    submit(recipientEmail, false);
  }

  function resend(request: WaiverRequestItem) {
    if (pending) return;
    setRecipientEmail(request.recipientEmail);
    submit(request.recipientEmail, true);
  }

  async function copyLink() {
    if (!created) return;
    try {
      await navigator.clipboard.writeText(created.signingUrl);
      setCopyState("copied");
    } catch {
      setCopyState("failed");
    }
  }

  const canSend = !waiver.archived;

  return (
    <AdminDialog
      open={open}
      onClose={onClose}
      size="lg"
      busy={pending}
      eyebrow={canSend ? "Standalone links" : "Archived waiver"}
      title={waiver.title}
      analyticsName="waivers:requests"
      footer={(
        <AdminDialogFooter
          primary={<Button type="button" variant="outline" disabled={pending} onClick={onClose}>Close</Button>}
          status={pending ? <span role="status">Working…</span> : null}
        />
      )}
    >
      {canSend ? (
        <AdminDialogSection title="Send a standalone signing link">
          <form className="grid gap-3" onSubmit={onSubmit}>
            <div className="grid gap-1">
              <label htmlFor={emailId} className="text-sm font-medium">Recipient email</label>
              <input
                id={emailId}
                type="email"
                required
                autoComplete="off"
                maxLength={320}
                placeholder="parent@example.com"
                className={`${inputClass} ph-no-capture`}
                value={recipientEmail}
                disabled={pending}
                onChange={(event) => setRecipientEmail(event.target.value)}
              />
            </div>
            <div className="flex flex-wrap items-end gap-4">
              <div className="grid gap-1">
                <label htmlFor={expiryId} className="text-sm font-medium">Link expires after (days)</label>
                <input
                  id={expiryId}
                  type="number"
                  min={1}
                  max={WAIVER_REQUEST_MAX_EXPIRY_DAYS}
                  step={1}
                  required
                  className={`${inputClass} w-28`}
                  value={expiresInDays}
                  disabled={pending}
                  onChange={(event) => setExpiresInDays(event.target.value)}
                />
              </div>
              <label htmlFor={sendId} className="flex h-9 items-center gap-2 text-sm">
                <input
                  id={sendId}
                  type="checkbox"
                  className="size-4"
                  checked={sendEmail}
                  disabled={pending}
                  onChange={(event) => setSendEmail(event.target.checked)}
                />
                Send email via Resend
              </label>
              <Button type="submit" variant="brand" disabled={pending} focusableWhenDisabled>
                {pending ? "Creating…" : "Create link"}
              </Button>
            </div>
            {formError && (
              <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
                {formError}
              </p>
            )}
          </form>

          {created && (
            <div role="status" className="mt-4 grid gap-2 rounded-lg border border-emerald-300 bg-emerald-50/60 p-3 dark:border-emerald-800 dark:bg-emerald-950/30">
              <p className="text-sm font-medium">
                Link created for <span className="ph-no-capture">{created.recipientEmail}</span>, expires {formatWaiverDate(created.expiresAt)}.
              </p>
              <label htmlFor={linkId} className="text-sm font-medium">Signing link</label>
              <div className="flex flex-wrap gap-2">
                <input
                  id={linkId}
                  readOnly
                  className={`${inputClass} ph-no-capture min-w-0 flex-1 font-mono text-xs`}
                  value={created.signingUrl}
                  onFocus={(event) => event.currentTarget.select()}
                />
                <Button type="button" variant="outline" onClick={() => void copyLink()}>
                  {copyState === "copied" ? "Copied" : "Copy link"}
                </Button>
              </div>
              {copyState === "failed" && (
                <p className="text-sm text-destructive">Copy failed. Select the link and copy it manually.</p>
              )}
              <p className="text-xs text-muted-foreground">
                This link is shown only once. The full link cannot be retrieved later; issue a new link if it is lost.
              </p>
              <EmailStatusBadge status={created.emailStatus} />
            </div>
          )}
          {refreshError && <p role="alert" className="mt-2 text-sm text-destructive">{refreshError}</p>}
        </AdminDialogSection>
      ) : (
        <p className="text-sm text-muted-foreground">
          This waiver is archived. Existing requests and signed records are kept for reference; new links cannot be sent.
        </p>
      )}

      <div role="tablist" aria-label="Waiver records" className="mt-5 inline-flex rounded-lg border border-border p-0.5">
        {(["requests", "signatures"] as const).map((value) => (
          <button
            key={value}
            type="button"
            role="tab"
            aria-selected={tab === value}
            className={`admin-press rounded-md px-3 py-1.5 text-sm font-medium ${tab === value ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground"}`}
            onClick={() => setTab(value)}
          >
            {value === "requests" ? `Requests (${requests.length})` : `Signatures (${signatures.length})`}
          </button>
        ))}
      </div>

      {loading && <p role="status" className="mt-3 text-sm text-muted-foreground">Loading records…</p>}
      {loadError && (
        <p role="alert" className="mt-3 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
          {loadError}
        </p>
      )}

      {!loading && tab === "requests" && (
        <div role="tabpanel" className="mt-3">
          {requests.length === 0 ? (
            <p className="text-sm text-muted-foreground">No signing links have been issued yet.</p>
          ) : (
            <ul className="grid gap-2">
              {requests.map((request) => {
                const badge = STATUS_BADGE[request.status];
                return (
                  <li key={request.id} className="grid gap-1 rounded-lg border border-border p-3 text-sm">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="ph-no-capture font-medium [overflow-wrap:anywhere]">{request.recipientEmail}</span>
                      <span className={`${badgeBase} ${tone[badge.tone]}`}>{badge.label}</span>
                      {canSend && request.status !== "signed" && (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          className="ml-auto"
                          disabled={pending}
                          focusableWhenDisabled
                          onClick={() => resend(request)}
                        >
                          Resend / issue new link
                        </Button>
                      )}
                    </div>
                    <p className="text-muted-foreground">
                      Sent {formatWaiverDate(request.sentAt)} · Expires {formatWaiverDate(request.expiresAt)}
                      {request.revokedAt && <> · Revoked {formatWaiverDate(request.revokedAt)}</>}
                    </p>
                    {request.reminderCount > 0 && (
                      <p className="text-muted-foreground">
                        {request.reminderCount} {request.reminderCount === 1 ? "reminder" : "reminders"} · last {formatWaiverDate(request.lastRemindedAt)}
                      </p>
                    )}
                    {request.signature && (
                      <p className="ph-no-capture">
                        Signed by {request.signature.typedName}
                        {request.signature.signedForName && <> for {request.signature.signedForName}</>} on {formatWaiverDate(request.signature.signedAt)}
                      </p>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}

      {!loading && tab === "signatures" && (
        <div role="tabpanel" className="mt-3">
          {signatures.length === 0 ? (
            <p className="text-sm text-muted-foreground">No signatures yet.</p>
          ) : (
            <ul className="grid gap-2">
              {signatures.map((signature) => (
                <li key={signature.id} className="grid gap-1 rounded-lg border border-border p-3 text-sm">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="ph-no-capture font-medium">{signature.typedName}</span>
                    <span className="rounded-md bg-muted px-2 py-0.5 text-xs font-semibold">
                      {signature.versionNumber === null ? "v?" : `v${signature.versionNumber}`}
                    </span>
                    <span className="ml-auto text-muted-foreground">{formatWaiverDate(signature.signedAt)}</span>
                  </div>
                  <p className="ph-no-capture text-muted-foreground [overflow-wrap:anywhere]">
                    {signature.signedForName ? <>For {signature.signedForName} · </> : null}
                    {signature.signerEmail}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    SHA-256 <span className="font-mono" title={signature.contentSha256}>{shortSha(signature.contentSha256)}</span>
                  </p>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </AdminDialog>
  );
}

export default WaiverRequestDialog;
