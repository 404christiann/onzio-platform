"use client";

import { useState } from "react";

import { AdminConfirmDialog } from "@/components/admin/ui/AdminConfirmDialog";
import { AdminDialog } from "@/components/admin/ui/AdminDialog";
import { Button } from "@/components/ui/button";
import type { FormSnapshotSummary } from "@/lib/signups/forms-service";

import { InlineNotice, Pill } from "./builder-ui";
import { signupsRequest } from "./signups-request";

const REASON_LABELS: Record<string, string> = {
  save: "Saved",
  publish: "Published",
  close: "Closed",
  close_by_date: "Closed by date",
  archive: "Archived",
  restore: "Restored",
};

function formatWhen(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short" }).format(date);
}

/** Restoring a version that was open can open the form to families, now or on its open date. */
const versionWasOpen = (version: Pick<FormSnapshotSummary, "status" | "archived">) => version.status === "open" && !version.archived;

const REOPEN_WARNING = "Sign-ups were open in this version, so restoring it can let families sign up again, now or from its open date.";

/**
 * Version history for one form: its last 50 revisions, each with "Restore this version". The list
 * loads when the dialog opens. Restoring puts the form settings back; sign-ups are never touched.
 */
export function SnapshotHistory({
  formId,
  currentRevision,
  restoreBlockedReason,
  onRestore,
}: {
  formId: string;
  currentRevision: number;
  /** Why restoring is not possible right now (unsaved changes, read-only), or null. */
  restoreBlockedReason: string | null;
  onRestore: (targetRevision: number) => Promise<boolean>;
}) {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [snapshots, setSnapshots] = useState<FormSnapshotSummary[] | null>(null);
  const [target, setTarget] = useState<FormSnapshotSummary | null>(null);
  const [busy, setBusy] = useState(false);

  async function load() {
    setLoading(true);
    setError(null);
    const result = await signupsRequest<{ snapshots: FormSnapshotSummary[] }>(`/api/admin/signups/forms/${formId}/snapshots`);
    setLoading(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    setSnapshots(result.data.snapshots);
  }

  async function restore() {
    if (!target) return;
    setBusy(true);
    const restored = await onRestore(target.revision);
    setBusy(false);
    setTarget(null);
    if (restored) setOpen(false);
  }

  return (
    <>
      <Button
        type="button"
        variant="outline"
        className="min-h-11"
        onClick={() => {
          setOpen(true);
          void load();
        }}
      >
        Version history
      </Button>
      <AdminDialog open={open} onClose={() => setOpen(false)} title="Version history" size="lg" busy={busy} analyticsName="signups-form-history">
        <div className="flex flex-col gap-3">
          <p className="text-sm text-muted-foreground">
            Every save, publish, close, archive and restore keeps a version. Restoring puts the form&apos;s settings back as
            they were; existing sign-ups and payments stay as they are.
          </p>
          {restoreBlockedReason && <InlineNotice tone="warning">{restoreBlockedReason}</InlineNotice>}
          {loading && <p role="status" className="text-sm text-muted-foreground">Loading versions…</p>}
          {error && (
            <InlineNotice tone="error">
              {error}{" "}
              <button type="button" className="font-medium underline" onClick={() => void load()}>
                Try again
              </button>
            </InlineNotice>
          )}
          {snapshots && snapshots.length === 0 && <p className="text-sm text-muted-foreground">No earlier versions yet.</p>}
          {snapshots && snapshots.length > 0 && (
            <ol className="divide-y divide-border rounded-xl border border-border">
              {snapshots.map((snapshot) => (
                <li key={snapshot.revision} className="flex flex-wrap items-center gap-3 px-4 py-3">
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center gap-2 text-sm font-medium text-foreground">
                      Version {snapshot.revision}
                      <Pill>{REASON_LABELS[snapshot.reason] ?? snapshot.reason}</Pill>
                      {snapshot.revision === currentRevision && <Pill tone="info">Current</Pill>}
                    </span>
                    <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                      {formatWhen(snapshot.createdAt)} · {snapshot.title} · {snapshot.archived ? "archived" : snapshot.status} ·{" "}
                      {snapshot.fieldCount} {snapshot.fieldCount === 1 ? "question" : "questions"} · {snapshot.priceCount}{" "}
                      {snapshot.priceCount === 1 ? "price" : "prices"}
                    </span>
                  </span>
                  {snapshot.revision !== currentRevision && (
                    <Button
                      type="button"
                      variant="outline"
                      className="min-h-11"
                      disabled={restoreBlockedReason !== null || busy}
                      onClick={() => setTarget(snapshot)}
                    >
                      Restore this version
                    </Button>
                  )}
                </li>
              ))}
            </ol>
          )}
        </div>
      </AdminDialog>
      <AdminConfirmDialog
        open={target !== null}
        title={`Restore version ${target?.revision ?? ""}?`}
        confirmLabel="Restore this version"
        busy={busy}
        onCancel={() => setTarget(null)}
        onConfirm={() => void restore()}
      >
        The form&apos;s title, questions, prices, ways to pay, waivers, open and close dates and status go back to version{" "}
        {target?.revision}. {target && versionWasOpen(target) && <strong>{REOPEN_WARNING} </strong>}
        A version whose close date has passed comes back closed. This is saved as a new version, so you can
        undo it the same way.
      </AdminConfirmDialog>
    </>
  );
}
