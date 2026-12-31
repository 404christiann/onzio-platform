"use client";

import { useId, useRef, useState, useTransition, type FormEvent } from "react";

import { AdminPage, AdminPageHeader, AdminPanel } from "@/components/admin/AdminPage";
import { AdminConfirmDialog } from "@/components/admin/ui/AdminConfirmDialog";
import { AdminDialog, AdminDialogFooter } from "@/components/admin/ui/AdminDialog";
import { createOperationTracker } from "@/components/admin/signups/forms/signups-request";
import { Button } from "@/components/ui/button";
import {
  WAIVER_BODY_MAX,
  WAIVER_TITLE_MAX,
  type PublishWaiverResult,
  type WaiverListItem,
  type WaiverRequestItem,
  type WaiverSignatureItem,
  type WaiverVersionItem,
} from "@/lib/waiver-contracts";

import { WaiverVersionHistoryDialog } from "./WaiverVersionHistoryDialog";
import {
  WaiverRequestDialog,
  errorMessage,
  formatWaiverDate,
  shortSha,
  WaiverApiError,
  waiverApi,
  type WaiverRequestDialogTab,
} from "./WaiverRequestDialog";

export type WaiversManagerClientProps = {
  clubName: string;
  initialWaivers: WaiverListItem[];
  starterBody: string;
  legalHint: string;
  loadError?: string | null;
  /** SIGNUPS P8: rendered inside the Sign-ups shell, which supplies the page frame. */
  embedded?: boolean;
};

type Filter = "active" | "archived";

type EditorState = {
  waiverId: string | null;
  /** The waiver's revision when its text was loaded; null for a new waiver. */
  revision: number | null;
  nextVersion: number;
  /** The saved title when the editor opened, to tell an edited title from an old one. */
  savedTitle: string;
  title: string;
  body: string;
};

type HistoryState = {
  title: string;
  versions: WaiverVersionItem[];
  loading: boolean;
  error: string | null;
};

type RequestsState = {
  key: number;
  waiver: { id: string; title: string; archived: boolean };
  requests: WaiverRequestItem[];
  signatures: WaiverSignatureItem[];
  error: string | null;
  tab: WaiverRequestDialogTab;
};

const inputClass =
  "w-full rounded-md border border-input bg-background px-3 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50";

const isRevisionConflict = (error: unknown) => error instanceof WaiverApiError && error.code === "REVISION_CONFLICT";

const versionsUrl = (waiverId: string) => `/api/admin/waivers/${encodeURIComponent(waiverId)}/versions`;

export function WaiversManagerClient({
  clubName,
  initialWaivers,
  starterBody,
  legalHint,
  loadError = null,
  embedded = false,
}: WaiversManagerClientProps) {
  const ids = useId();
  const titleId = `${ids}-title`;
  const bodyId = `${ids}-body`;
  const bodyCountId = `${ids}-body-count`;

  const [waivers, setWaivers] = useState(initialWaivers);
  const [filter, setFilter] = useState<Filter>("active");
  const [message, setMessage] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const [editor, setEditor] = useState<EditorState | null>(null);
  const [editorError, setEditorError] = useState<string | null>(null);
  const [publishing, startPublish] = useTransition();
  // A retry of the same request keeps its id and is applied once; edited text is a new request.
  const [operations] = useState(createOperationTracker);

  const [history, setHistory] = useState<HistoryState | null>(null);
  const [requests, setRequests] = useState<RequestsState | null>(null);
  const requestKey = useRef(0);

  const [archiveTarget, setArchiveTarget] = useState<WaiverListItem | null>(null);
  const [archiving, startArchive] = useTransition();

  const [loadingAction, setLoadingAction] = useState<string | null>(null);
  const [, startLoading] = useTransition();

  const active = waivers.filter((waiver) => !waiver.archivedAt);
  const archived = waivers.filter((waiver) => waiver.archivedAt);
  const visible = filter === "active" ? active : archived;

  function openEditor(next: EditorState) {
    setEditorError(null);
    setMessage(null);
    setEditor(next);
  }

  function openCreate() {
    openEditor({ waiverId: null, revision: null, nextVersion: 1, savedTitle: "", title: "", body: starterBody });
  }

  async function reloadWaivers(): Promise<WaiverListItem[]> {
    const { waivers: latest } = await waiverApi<{ waivers: WaiverListItem[] }>("/api/admin/waivers");
    setWaivers(latest);
    return latest;
  }

  /** Keeps what was typed and moves the editor on to the latest version, so publishing again replaces it knowingly. */
  async function recoverFromConflict(waiverId: string) {
    const latest = await reloadWaivers().catch(() => null);
    const waiver = latest?.find((item) => item.id === waiverId);
    if (!waiver) {
      setEditorError("Someone else changed this waiver, and we could not load the latest version. Your text is still here. Try again.");
      return;
    }
    if (waiver.archivedAt) {
      setEditorError("Someone else archived this waiver while you were editing, so it can't get a new version. Copy your text if you need it.");
      return;
    }
    const version = waiver.currentVersion?.versionNumber ?? 0;
    setEditor((open) => open && {
      ...open,
      revision: waiver.revision,
      nextVersion: version + 1,
      // A title this admin did not touch must not undo someone else's rename.
      title: open.title === open.savedTitle ? waiver.title : open.title,
      savedTitle: waiver.title,
    });
    setEditorError(
      `Someone else changed this waiver while you were editing. The latest version is now v${version}. Your text is still here. Publish again to replace v${version} with it.`,
    );
  }

  function openNewVersion(waiver: WaiverListItem) {
    const actionKey = `publish:${waiver.id}`;
    setLoadingAction(actionKey);
    setActionError(null);
    startLoading(async () => {
      try {
        // The revision first, then the text: the text can then only be as new as the revision or newer, and a
        // change in between is refused on publish instead of overwritten.
        const latest = (await reloadWaivers()).find((item) => item.id === waiver.id) ?? waiver;
        if (latest.archivedAt) {
          setActionError(`"${latest.title}" was archived by someone else, so it can't get a new version.`);
          return;
        }
        const { versions } = await waiverApi<{ versions: WaiverVersionItem[] }>(versionsUrl(waiver.id));
        const current = versions.find((version) => version.isCurrent) ?? versions[0];
        openEditor({
          waiverId: waiver.id,
          revision: latest.revision,
          nextVersion: (current?.versionNumber ?? latest.currentVersion?.versionNumber ?? 0) + 1,
          savedTitle: latest.title,
          title: latest.title,
          body: current?.body ?? "",
        });
      } catch (error) {
        setActionError(`Could not load the current version: ${errorMessage(error)}`);
      } finally {
        setLoadingAction(null);
      }
    });
  }

  function openHistory(waiver: WaiverListItem) {
    setHistory({ title: waiver.title, versions: [], loading: true, error: null });
    startLoading(async () => {
      try {
        const { versions } = await waiverApi<{ versions: WaiverVersionItem[] }>(versionsUrl(waiver.id));
        setHistory({ title: waiver.title, versions, loading: false, error: null });
      } catch (error) {
        setHistory({ title: waiver.title, versions: [], loading: false, error: errorMessage(error) });
      }
    });
  }

  function openRequests(waiver: WaiverListItem, tab: WaiverRequestDialogTab) {
    const actionKey = `requests:${tab}:${waiver.id}`;
    const base = `/api/admin/waivers/${encodeURIComponent(waiver.id)}`;
    setLoadingAction(actionKey);
    setActionError(null);
    startLoading(async () => {
      const [requestResult, signatureResult] = await Promise.allSettled([
        waiverApi<{ requests: WaiverRequestItem[] }>(`${base}/requests`),
        waiverApi<{ signatures: WaiverSignatureItem[] }>(`${base}/signatures`),
      ]);
      const errors = [requestResult, signatureResult]
        .filter((result): result is PromiseRejectedResult => result.status === "rejected")
        .map((result) => errorMessage(result.reason));
      requestKey.current += 1;
      setRequests({
        key: requestKey.current,
        waiver: { id: waiver.id, title: waiver.title, archived: Boolean(waiver.archivedAt) },
        requests: requestResult.status === "fulfilled" ? requestResult.value.requests : [],
        signatures: signatureResult.status === "fulfilled" ? signatureResult.value.signatures : [],
        error: errors.length ? `Some records could not be loaded: ${[...new Set(errors)].join(" ")}` : null,
        tab,
      });
      setLoadingAction(null);
    });
  }

  function onRequestsChanged(waiverId: string, next: WaiverRequestItem[]) {
    setWaivers((current) =>
      current.map((waiver) => (waiver.id === waiverId ? { ...waiver, requestCount: next.length } : waiver)),
    );
  }

  function closeEditor() {
    if (publishing) return;
    setEditor(null);
  }

  function publish(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editor || publishing) return;
    const title = editor.title.trim();
    if (!title) return setEditorError("Enter a waiver title.");
    if (!editor.body.trim()) return setEditorError("Enter the waiver text.");
    const content = {
      action: "publish" as const,
      ...(editor.waiverId ? { waiverId: editor.waiverId, expectedRevision: editor.revision } : {}),
      title,
      body: editor.body,
    };
    const body = { ...content, operationId: operations.idFor("publish", content) };
    setEditorError(null);
    startPublish(async () => {
      try {
        const result = await waiverApi<{ version: PublishWaiverResult; waivers: WaiverListItem[] }>(
          "/api/admin/waivers",
          { method: "POST", body },
        );
        operations.settle();
        setWaivers(result.waivers);
        setFilter("active");
        setEditor(null);
        setMessage(`Published "${title}" as v${result.version.versionNumber}.`);
      } catch (error) {
        if (editor.waiverId && isRevisionConflict(error)) return recoverFromConflict(editor.waiverId);
        setEditorError(errorMessage(error));
      }
    });
  }

  function archive() {
    const target = archiveTarget;
    if (!target || archiving) return;
    const content = { action: "archive" as const, waiverId: target.id, expectedRevision: target.revision };
    const body = { ...content, operationId: operations.idFor("archive", content) };
    startArchive(async () => {
      try {
        const result = await waiverApi<{ waivers: WaiverListItem[] }>("/api/admin/waivers", {
          method: "POST",
          body,
        });
        operations.settle();
        setWaivers(result.waivers);
        setArchiveTarget(null);
        setMessage(`Archived "${target.title}".`);
      } catch (error) {
        setArchiveTarget(null);
        const reloaded = isRevisionConflict(error) && (await reloadWaivers().then(() => true, () => false));
        setActionError(
          reloaded
            ? "Someone else changed this waiver, so it was not archived. The list now shows the latest version."
            : errorMessage(error),
        );
      }
    });
  }

  const description =
    "Publish waiver text as immutable versions and send standalone signing links. Every signature stays tied to the exact version and fingerprint it was signed against.";
  const createAction = <Button type="button" variant="brand" onClick={openCreate}>Create waiver</Button>;

  const content = (
    <>
      {embedded ? (
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-lg font-semibold text-foreground">Waivers</h2>
            <p className="mt-1 text-sm text-muted-foreground">{description}</p>
          </div>
          {createAction}
        </div>
      ) : (
        <AdminPageHeader
          eyebrow={clubName}
          title="Waivers"
          description={description}
          actions={createAction}
        />
      )}

      {loadError && (
        <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">{loadError}</p>
      )}
      {actionError && (
        <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">{actionError}</p>
      )}
      <p role="status" className={message ? "text-sm text-muted-foreground" : "sr-only"}>{message ?? ""}</p>

      <AdminPanel>
        <div role="group" aria-label="Filter waivers" className="inline-flex rounded-lg border border-border p-0.5">
          {(["active", "archived"] as const).map((value) => (
            <button
              key={value}
              type="button"
              aria-pressed={filter === value}
              className={`admin-press rounded-md px-3 py-1.5 text-sm font-medium ${filter === value ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground"}`}
              onClick={() => setFilter(value)}
            >
              {value === "active" ? `Active (${active.length})` : `Archived (${archived.length})`}
            </button>
          ))}
        </div>

        {visible.length === 0 ? (
          <p className="mt-4 text-sm text-muted-foreground">
            {filter === "active" ? "No active waivers yet. Create one to start collecting signatures." : "No archived waivers."}
          </p>
        ) : (
          <ul className="mt-4 grid gap-3">
            {visible.map((waiver) => {
              const isArchived = Boolean(waiver.archivedAt);
              const busyKey = loadingAction;
              return (
                <li key={waiver.id} className="grid gap-3 rounded-lg border border-border bg-card p-4">
                  <div className="flex flex-wrap items-start gap-2">
                    <h2 className="min-w-0 flex-1 text-base font-semibold [overflow-wrap:anywhere]">{waiver.title}</h2>
                    {waiver.currentVersion ? (
                      <span className="rounded-md bg-muted px-2 py-0.5 text-sm font-semibold">v{waiver.currentVersion.versionNumber}</span>
                    ) : (
                      <span className="rounded-md bg-amber-100 px-2 py-0.5 text-sm font-medium text-amber-900 dark:bg-amber-900/40 dark:text-amber-200">Not published</span>
                    )}
                  </div>
                  <dl className="flex flex-wrap gap-x-6 gap-y-1 text-sm">
                    {waiver.currentVersion && (
                      <div className="flex gap-1">
                        <dt className="text-muted-foreground">SHA-256</dt>
                        <dd className="font-mono" title={waiver.currentVersion.contentSha256}>{shortSha(waiver.currentVersion.contentSha256)}</dd>
                      </div>
                    )}
                    <div className="flex gap-1">
                      <dt className="text-muted-foreground">Requests</dt>
                      <dd>{waiver.requestCount}</dd>
                    </div>
                    <div className="flex gap-1">
                      <dt className="text-muted-foreground">Signatures</dt>
                      <dd>{waiver.signatureCount}</dd>
                    </div>
                    {waiver.archivedAt && (
                      <div className="flex gap-1">
                        <dt className="text-muted-foreground">Archived</dt>
                        <dd>{formatWaiverDate(waiver.archivedAt)}</dd>
                      </div>
                    )}
                  </dl>
                  <div className="flex flex-wrap gap-2">
                    {!isArchived && waiver.currentVersion && (
                      <Button type="button" size="sm" variant="brand" disabled={busyKey !== null} onClick={() => openRequests(waiver, "requests")}>
                        {busyKey === `requests:requests:${waiver.id}` ? "Loading…" : "Send standalone link"}
                      </Button>
                    )}
                    <Button type="button" size="sm" variant="outline" onClick={() => openHistory(waiver)}>Version history</Button>
                    <Button type="button" size="sm" variant="outline" disabled={busyKey !== null} onClick={() => openRequests(waiver, "signatures")}>
                      {busyKey === `requests:signatures:${waiver.id}` ? "Loading…" : "Requests & signatures"}
                    </Button>
                    {!isArchived && (
                      <>
                        <Button type="button" size="sm" variant="outline" disabled={busyKey !== null} onClick={() => openNewVersion(waiver)}>
                          {busyKey === `publish:${waiver.id}` ? "Loading…" : "Publish new version"}
                        </Button>
                        <Button type="button" size="sm" variant="ghost" className="text-destructive" onClick={() => setArchiveTarget(waiver)}>
                          Archive
                        </Button>
                      </>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </AdminPanel>

      <AdminDialog
        open={editor !== null}
        onClose={closeEditor}
        size="lg"
        busy={publishing}
        eyebrow={editor?.waiverId ? "Publish new version" : "Create waiver"}
        title={editor?.waiverId ? editor.title || "Waiver" : "New waiver"}
        analyticsName="waivers:editor"
        footer={(
          <AdminDialogFooter
            primary={(
              <Button type="submit" form={`${ids}-editor`} variant="brand" disabled={publishing} focusableWhenDisabled>
                {publishing ? "Publishing…" : `Publish v${editor?.nextVersion ?? 1}`}
              </Button>
            )}
            status={editorError ? <span role="alert" className="text-sm text-destructive">{editorError}</span> : null}
          >
            <Button type="button" variant="outline" disabled={publishing} onClick={closeEditor}>Cancel</Button>
          </AdminDialogFooter>
        )}
      >
        {editor && (
          <form id={`${ids}-editor`} className="grid gap-4" onSubmit={publish}>
            <p className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-950 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-100">
              Publishing creates an immutable version v{editor.nextVersion}. Existing signatures stay tied to the version they signed.
            </p>
            {legalHint && (
              <p className="rounded-md border border-border bg-muted/50 px-3 py-2 text-sm text-muted-foreground">{legalHint}</p>
            )}
            <div className="grid gap-1">
              <label htmlFor={titleId} className="text-sm font-medium">Title</label>
              <input
                id={titleId}
                required
                maxLength={WAIVER_TITLE_MAX}
                className={`${inputClass} h-9`}
                value={editor.title}
                disabled={publishing}
                onChange={(event) => setEditor({ ...editor, title: event.target.value })}
              />
            </div>
            <div className="grid gap-1">
              <label htmlFor={bodyId} className="text-sm font-medium">Waiver text</label>
              <textarea
                id={bodyId}
                required
                maxLength={WAIVER_BODY_MAX}
                rows={18}
                aria-describedby={bodyCountId}
                className={`${inputClass} min-h-80 py-2 font-mono text-[13px] leading-relaxed`}
                value={editor.body}
                disabled={publishing}
                onChange={(event) => setEditor({ ...editor, body: event.target.value })}
              />
              <p id={bodyCountId} className="text-right text-xs text-muted-foreground">
                {editor.body.length.toLocaleString()} / {WAIVER_BODY_MAX.toLocaleString()} characters
              </p>
            </div>
          </form>
        )}
      </AdminDialog>

      <WaiverVersionHistoryDialog
        open={history !== null}
        onClose={() => setHistory(null)}
        waiverTitle={history?.title ?? ""}
        versions={history?.versions ?? []}
        loading={history?.loading ?? false}
        error={history?.error ?? null}
      />

      {requests && (
        <WaiverRequestDialog
          key={requests.key}
          open
          onClose={() => setRequests(null)}
          waiver={requests.waiver}
          initialRequests={requests.requests}
          initialSignatures={requests.signatures}
          loadError={requests.error}
          initialTab={requests.tab}
          onRequestsChanged={(next) => onRequestsChanged(requests.waiver.id, next)}
        />
      )}

      <AdminConfirmDialog
        open={archiveTarget !== null}
        title={`Archive "${archiveTarget?.title ?? ""}"?`}
        confirmLabel={archiving ? "Archiving…" : "Archive waiver"}
        destructive
        busy={archiving}
        onCancel={() => setArchiveTarget(null)}
        onConfirm={archive}
      >
        Pending signing links for this waiver stop working immediately. Signed records and version history are kept and stay viewable under Archived.
      </AdminConfirmDialog>
    </>
  );

  // SIGNUPS P8: inside the Sign-ups shell the shell owns the page frame and its h1, so the manager
  // drops its own AdminPage and shows a section heading instead. Standalone output is unchanged.
  if (embedded) {
    return (
      <div className="flex min-w-0 flex-col gap-6" data-admin-waivers-embedded="">
        {content}
      </div>
    );
  }
  return <AdminPage>{content}</AdminPage>;
}

export default WaiversManagerClient;
