"use client";

import { Button } from "@/components/ui/button";
import { AdminDialog, AdminDialogFooter } from "@/components/admin/ui/AdminDialog";
import type { WaiverVersionItem } from "@/lib/waiver-contracts";

export type WaiverVersionHistoryDialogProps = {
  open: boolean;
  onClose: () => void;
  waiverTitle: string;
  versions: WaiverVersionItem[];
  loading: boolean;
  error: string | null;
};

function formatDate(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

export function WaiverVersionHistoryDialog({
  open,
  onClose,
  waiverTitle,
  versions,
  loading,
  error,
}: WaiverVersionHistoryDialogProps) {
  return (
    <AdminDialog
      open={open}
      onClose={onClose}
      size="lg"
      eyebrow="Version history"
      title={waiverTitle}
      analyticsName="waivers:version-history"
      footer={(
        <AdminDialogFooter
          primary={<Button type="button" variant="outline" onClick={onClose}>Close</Button>}
        />
      )}
    >
      <p className="text-sm text-muted-foreground">
        Published versions are immutable. Each signature stays tied to the exact version and fingerprint it was signed against.
      </p>
      {loading && <p role="status" className="mt-4 text-sm text-muted-foreground">Loading versions…</p>}
      {error && <p role="alert" className="mt-4 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">{error}</p>}
      {!loading && !error && versions.length === 0 && (
        <p className="mt-4 text-sm text-muted-foreground">No versions have been published yet.</p>
      )}
      {!loading && versions.length > 0 && (
        <ol className="mt-4 grid gap-3">
          {versions.map((version) => (
            <li key={version.id} className="rounded-lg border border-border bg-card p-4">
              <div className="flex flex-wrap items-center gap-2">
                <span className="rounded-md bg-muted px-2 py-0.5 text-sm font-semibold">v{version.versionNumber}</span>
                {version.isCurrent && (
                  <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-medium text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200">
                    Current
                  </span>
                )}
                <span className="text-sm text-muted-foreground">
                  Published <time dateTime={version.publishedAt}>{formatDate(version.publishedAt)}</time>
                </span>
                <span className="ml-auto text-sm text-muted-foreground">
                  {version.signatureCount} {version.signatureCount === 1 ? "signature" : "signatures"}
                </span>
              </div>
              <dl className="mt-3 grid gap-1 text-sm">
                <dt className="text-muted-foreground">Content SHA-256</dt>
                <dd className="font-mono text-xs break-all">{version.contentSha256}</dd>
              </dl>
              <details className="mt-3">
                <summary className="admin-press cursor-pointer text-sm font-medium">Show immutable text</summary>
                <div className="mt-2 max-h-80 overflow-auto rounded-md border border-border bg-muted/40 p-3 text-sm whitespace-pre-wrap">
                  {version.body}
                </div>
              </details>
            </li>
          ))}
        </ol>
      )}
    </AdminDialog>
  );
}

export default WaiverVersionHistoryDialog;
