"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import { ADMIN_INPUT_CLASS, ADMIN_LABEL_CLASS } from "@/components/admin/form-styles";
import { AdminConfirmDialog } from "@/components/admin/ui/AdminConfirmDialog";
import { useUnsavedGuard } from "@/components/admin/ui/useUnsavedGuard";
import { Button } from "@/components/ui/button";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import {
  EMPTY_FORM_DRAFT,
  FORM_KIND_LABELS,
  FORM_KINDS,
  FORM_LIMITS,
  PARTICIPANT_MODE_LABELS,
  PARTICIPANT_MODES,
  effectivePaymentMethodIds,
  enforceCappedFormMethods,
  isPublishReady,
  publishChecklist,
  slugifyTitle,
  validateFormDraft,
  type FormDraft,
  type FormDraftIssue,
  type FormKind,
  type FormStatus,
  type ParticipantMode,
  type PaymentMethodOption,
  type WaiverOption,
} from "@/lib/signups/forms-schema";
import { formatFormDate } from "@/lib/signups/form-dates";
import type { FormDetail } from "@/lib/signups/forms-service";
import { isPublicFormLinkLive, publicSignupFormPath, publicSignupFormUrl } from "@/lib/signups/public-form-link";

import { BuilderSection, CheckboxRow, InlineNotice } from "./builder-ui";
import { FieldsEditor } from "./FieldsEditor";
import { FormDatesEditor } from "./FormDatesEditor";
import { FormStatusBadge } from "./FormStatusBadge";
import { PaymentMethodsSelector } from "./PaymentMethodsSelector";
import { PricesEditor } from "./PricesEditor";
import { PublicFormLinkActions } from "./PublicFormLinkActions";
import { PublishChecklist } from "./PublishChecklist";
import { createOperationTracker, signupsRequest, type SignupsRequestResult } from "./signups-request";
import { SnapshotHistory } from "./SnapshotHistory";
import { WaiverPicker } from "./WaiverPicker";

/** "conflict" is REVISION_CONFLICT: shown with a "Reload latest version" button. */
type Banner = { tone: "success" | "error" | "warning" | "conflict"; message: string };

type LifecycleAction = "publish" | "close" | "archive";

type FormMutationResponse = { formId: string; revision: number; status: FormStatus };
type FormDetailResponse = { form: FormDetail; paymentMethods: PaymentMethodOption[]; waivers: WaiverOption[]; timeZone: string };

const LIFECYCLE_COPY: Record<LifecycleAction, { done: string }> = {
  publish: { done: "Published. Families can sign up now." },
  close: { done: "Closed. The form no longer takes sign-ups." },
  archive: { done: "Archived." },
};

const same = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right);

/**
 * The Sign-ups v2 form builder, for a new form or an existing one. Every change goes through the
 * sign-ups API (onzio.save_form and the lifecycle RPCs) at the revision this screen loaded; a
 * newer revision elsewhere answers REVISION_CONFLICT and the screen offers to reload. After every
 * successful change the screen reloads the form, so new prices get their database ids.
 */
export function FormBuilder({
  mode,
  initial,
  paymentMethods: initialMethods,
  waivers: initialWaivers,
  canEdit,
  publicOrigin,
  timeZone: initialTimeZone,
}: {
  mode: "create" | "edit";
  initial: FormDetail | null;
  paymentMethods: readonly PaymentMethodOption[];
  waivers: readonly WaiverOption[];
  canEdit: boolean;
  /** The club's verified public origin, computed on the server. */
  publicOrigin: string;
  /** The club's time zone, for the open and close dates. */
  timeZone: string;
}) {
  const router = useRouter();
  const [server, setServer] = useState<FormDetail | null>(initial);
  const [methods, setMethods] = useState<readonly PaymentMethodOption[]>(initialMethods);
  const [waivers, setWaivers] = useState<readonly WaiverOption[]>(initialWaivers);
  const [timeZone, setTimeZone] = useState(initialTimeZone);
  const [baseline, setBaseline] = useState<FormDraft>(initial?.draft ?? EMPTY_FORM_DRAFT);
  const [draft, setDraft] = useState<FormDraft>(initial?.draft ?? EMPTY_FORM_DRAFT);
  const [slugEdited, setSlugEdited] = useState(mode === "edit");
  const [busy, setBusy] = useState<"save" | LifecycleAction | "restore" | "reload" | null>(null);
  const [banner, setBanner] = useState<Banner | null>(null);
  const [issues, setIssues] = useState<FormDraftIssue[]>([]);
  const [methodNotice, setMethodNotice] = useState<string | null>(null);
  const [pendingLifecycle, setPendingLifecycle] = useState<"close" | "archive" | null>(null);
  const [tracker] = useState(createOperationTracker);

  const formId = server?.id ?? null;
  const archived = server?.archived ?? false;
  const editable = canEdit && !archived;
  const dirty = !same(draft, baseline);
  const availability = server?.availability ?? "draft";
  const status: FormStatus = availability === "closed_by_date" ? "closed" : server?.status ?? "draft";
  const checks = publishChecklist(draft, methods, waivers);
  const selectedMethodIds = effectivePaymentMethodIds(draft, methods);

  useUnsavedGuard({
    dirty: dirty && editable,
    edited: draft.title.trim() || "this form",
    onSave: () => save(),
  });

  function update(next: FormDraft) {
    const { draft: enforced, removed } = enforceCappedFormMethods(next, methods);
    if (removed.length > 0) {
      setMethodNotice(
        `A paid form with a spot cap can only take card payments through Stripe, so we turned off: ${removed.map((method) => method.label).join(", ")}.`,
      );
    }
    setDraft(enforced);
  }

  function issueFor(path: string): string | undefined {
    return issues.find((issue) => issue.path === path)?.message;
  }

  function fail(result: Extract<SignupsRequestResult<unknown>, { ok: false }>) {
    setIssues(result.issues);
    if (result.code === "REVISION_CONFLICT") {
      setBanner({ tone: "conflict", message: result.message });
    } else {
      setBanner({ tone: "error", message: result.message });
    }
  }

  function reset(detail: FormDetailResponse) {
    setServer(detail.form);
    setMethods(detail.paymentMethods);
    setWaivers(detail.waivers);
    setTimeZone(detail.timeZone);
    setBaseline(detail.form.draft);
    setDraft(detail.form.draft);
    setIssues([]);
    setMethodNotice(null);
  }

  async function reloadLatest(message: Banner | null): Promise<boolean> {
    if (!formId) return false;
    setBusy("reload");
    const result = await signupsRequest<FormDetailResponse>(`/api/admin/signups/forms/${formId}`);
    setBusy(null);
    if (!result.ok) {
      fail(result);
      return false;
    }
    reset(result.data);
    setBanner(message);
    return true;
  }

  async function save(): Promise<boolean> {
    const validation = validateFormDraft(draft);
    if (!validation.ok) {
      setIssues(validation.issues);
      setBanner({ tone: "error", message: "Fix the details marked below before saving." });
      return false;
    }
    const form: FormDraft =
      mode === "edit" ? { ...validation.draft, payment_method_ids: effectivePaymentMethodIds(validation.draft, methods) } : validation.draft;
    const payload = mode === "edit" ? { expectedRevision: server?.revision, form } : { form };
    const operationId = tracker.idFor("save", payload);
    setBusy("save");
    const result =
      mode === "edit" && formId
        ? await signupsRequest<FormMutationResponse>(`/api/admin/signups/forms/${formId}`, { method: "PUT", body: { ...payload, operationId } })
        : await signupsRequest<FormMutationResponse>("/api/admin/signups/forms", { method: "POST", body: { ...payload, operationId } });
    setBusy(null);
    if (!result.ok) {
      fail(result);
      return false;
    }
    tracker.settle();
    setBaseline(form);
    setDraft(form);
    setIssues([]);
    if (mode === "create") {
      router.push(`/admin/signups/forms/${result.data.formId}`);
      return true;
    }
    await reloadLatest({ tone: "success", message: "Saved." });
    return true;
  }

  async function runLifecycle(action: LifecycleAction) {
    if (!formId || !server) return;
    const payload = { expectedRevision: server.revision };
    const operationId = tracker.idFor(action, { formId, ...payload });
    setBusy(action);
    const result = await signupsRequest<FormMutationResponse>(`/api/admin/signups/forms/${formId}/${action}`, {
      method: "POST",
      body: { ...payload, operationId },
    });
    setBusy(null);
    setPendingLifecycle(null);
    if (!result.ok) {
      fail(result);
      return;
    }
    tracker.settle();
    const opensLater = action === "publish" && server.opensAt !== null && Date.parse(server.opensAt) > Date.now() ? server.opensAt : null;
    await reloadLatest({
      tone: "success",
      message: opensLater
        ? `Published. Sign-ups open on ${formatFormDate(opensLater, "open", timeZone)}.`
        : LIFECYCLE_COPY[action].done,
    });
  }

  async function restore(targetRevision: number): Promise<boolean> {
    if (!formId || !server) return false;
    const payload = { expectedRevision: server.revision, targetRevision };
    const operationId = tracker.idFor("restore", { formId, ...payload });
    setBusy("restore");
    const result = await signupsRequest<FormMutationResponse>(`/api/admin/signups/forms/${formId}/restore`, {
      method: "POST",
      body: { ...payload, operationId },
    });
    setBusy(null);
    if (!result.ok) {
      fail(result);
      return false;
    }
    tracker.settle();
    return reloadLatest({ tone: "success", message: `Restored version ${targetRevision}.` });
  }

  const savedKeys = server ? server.draft.fields.map((field) => field.field_key) : [];
  const working = busy !== null;
  const lifecycleBlocked = !editable ? "This form cannot be changed right now." : dirty ? "Save your changes first." : null;
  const closeDatePassed = server?.closeDatePassed ?? false;
  // The public route resolves the saved slug, so the link is built from the saved form only.
  const publicUrl =
    mode === "edit" && server && isPublicFormLinkLive(server) ? publicSignupFormUrl(publicOrigin, server.draft.slug) : null;

  return (
    <div className="flex flex-col gap-4 pb-24" data-signups-form-builder={mode}>
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="min-w-0 flex-1 truncate font-body text-lg font-semibold text-foreground">
          {mode === "create" ? "New form" : draft.title || "Untitled form"}
        </h2>
        {mode === "edit" && <FormStatusBadge availability={availability} />}
        {mode === "edit" && formId && server && (
          <SnapshotHistory
            formId={formId}
            currentRevision={server.revision}
            restoreBlockedReason={
              !canEdit
                ? "Editing is paused for this club right now."
                : dirty
                  ? "Save or discard your changes before restoring a version."
                  : null
            }
            onRestore={restore}
          />
        )}
      </div>

      {publicUrl && server && (
        <div className="grid gap-2 rounded-xl border border-border bg-card px-4 py-3" data-signups-public-link-card="">
          <span className="text-sm font-medium text-foreground">Public link</span>
          <PublicFormLinkActions url={publicUrl} />
          {draft.slug !== server.draft.slug && (
            <p className="text-xs text-muted-foreground">Save your changes to update the public link.</p>
          )}
        </div>
      )}

      {banner && banner.tone === "conflict" ? (
        <InlineNotice tone="warning">
          <span className="block">{banner.message}</span>
          <Button
            type="button"
            variant="outline"
            className="mt-2 min-h-11"
            disabled={working}
            onClick={() => void reloadLatest({ tone: "success", message: "Loaded the latest version." })}
          >
            Reload latest version
          </Button>
          <span className="mt-1 block text-xs">Reloading replaces your unsaved changes on this screen.</span>
        </InlineNotice>
      ) : (
        banner && <InlineNotice tone={banner.tone === "conflict" ? "warning" : banner.tone}>{banner.message}</InlineNotice>
      )}
      {archived && <InlineNotice tone="info">This form is archived. You can look at it or restore an earlier version.</InlineNotice>}
      {issues.length > 0 && (
        <InlineNotice tone="error">
          <span className="block font-medium">Check these details:</span>
          <ul className="mt-1 list-disc pl-5">
            {issues.map((issue) => (
              <li key={`${issue.path}:${issue.message}`}>{issue.message}</li>
            ))}
          </ul>
        </InlineNotice>
      )}

      <BuilderSection title="Form details">
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="sm:col-span-2">
            <span className={ADMIN_LABEL_CLASS}>Title</span>
            <input
              className={ADMIN_INPUT_CLASS}
              value={draft.title}
              maxLength={FORM_LIMITS.title}
              disabled={!editable}
              placeholder="For example: Fall 2027 registration"
              aria-invalid={issueFor("title") ? true : undefined}
              onChange={(event) => {
                const title = event.target.value;
                update({ ...draft, title, slug: slugEdited ? draft.slug : slugifyTitle(title) });
              }}
            />
          </label>
          <label className="sm:col-span-2">
            <span className={ADMIN_LABEL_CLASS}>Web address</span>
            <input
              className={ADMIN_INPUT_CLASS}
              value={draft.slug}
              maxLength={FORM_LIMITS.slug}
              disabled={!editable}
              placeholder="fall-2027-registration"
              aria-invalid={issueFor("slug") ? true : undefined}
              onChange={(event) => {
                setSlugEdited(true);
                update({ ...draft, slug: event.target.value.toLowerCase() });
              }}
            />
            <span className="mt-1 block text-xs text-muted-foreground">
              Public link: <span className="font-mono">{publicSignupFormPath(draft.slug)}</span>
            </span>
            <span className="block text-xs text-muted-foreground">Lowercase letters, numbers and hyphens.</span>
          </label>
          <label className="sm:col-span-2">
            <span className={ADMIN_LABEL_CLASS}>Description</span>
            <textarea
              className={`${ADMIN_INPUT_CLASS} min-h-28`}
              value={draft.description}
              maxLength={FORM_LIMITS.description}
              disabled={!editable}
              onChange={(event) => update({ ...draft, description: event.target.value })}
            />
          </label>
          <label>
            <span className={ADMIN_LABEL_CLASS}>Kind of form</span>
            <NativeSelect
              className="min-h-11"
              value={draft.kind}
              disabled={!editable}
              onChange={(event) => update({ ...draft, kind: event.target.value as FormKind })}
            >
              {FORM_KINDS.map((kind) => (
                <NativeSelectOption key={kind} value={kind}>{FORM_KIND_LABELS[kind]}</NativeSelectOption>
              ))}
            </NativeSelect>
          </label>
          <label>
            <span className={ADMIN_LABEL_CLASS}>Who signs up</span>
            <NativeSelect
              className="min-h-11"
              value={draft.participant_mode}
              disabled={!editable}
              onChange={(event) => update({ ...draft, participant_mode: event.target.value as ParticipantMode })}
            >
              {PARTICIPANT_MODES.map((participantMode) => (
                <NativeSelectOption key={participantMode} value={participantMode}>{PARTICIPANT_MODE_LABELS[participantMode]}</NativeSelectOption>
              ))}
            </NativeSelect>
          </label>
        </div>
      </BuilderSection>

      <FormDatesEditor
        draft={draft}
        stored={{ opensAt: server?.opensAt ?? null, closesAt: server?.closesAt ?? null }}
        availability={availability}
        timeZone={timeZone}
        disabled={!editable}
        issueFor={issueFor}
        onChange={(dates) => update({ ...draft, ...dates })}
      />

      <FieldsEditor
        fields={draft.fields}
        savedKeys={savedKeys}
        disabled={!editable}
        onChange={(fields) => update({ ...draft, fields })}
      />

      <BuilderSection title="Spots and payment">
        <CheckboxRow
          checked={draft.capacity !== null}
          disabled={!editable}
          label="Spot cap"
          description="Stop taking sign-ups once this many spots are taken."
          onChange={(capped) => update({ ...draft, capacity: capped ? draft.capacity ?? 20 : null })}
        />
        {draft.capacity !== null && (
          <label className="max-w-xs">
            <span className={ADMIN_LABEL_CLASS}>Spots</span>
            <input
              className={ADMIN_INPUT_CLASS}
              type="number"
              inputMode="numeric"
              min={1}
              max={FORM_LIMITS.maxCapacity}
              value={draft.capacity}
              disabled={!editable}
              aria-invalid={issueFor("capacity") ? true : undefined}
              onChange={(event) => {
                const value = Number.parseInt(event.target.value, 10);
                update({ ...draft, capacity: Number.isFinite(value) ? value : 0 });
              }}
            />
          </label>
        )}
        <CheckboxRow
          checked={draft.collect_payment}
          disabled={!editable}
          label="Collect payment"
          description="Families pick a price and pay with one of your ways to pay. Turn off for a free form (its prices are removed when you save)."
          onChange={(collect) => update({ ...draft, collect_payment: collect })}
        />
      </BuilderSection>

      {draft.collect_payment && (
        <>
          <PricesEditor
            prices={draft.prices}
            referencedPriceIds={server?.referencedPriceIds ?? []}
            disabled={!editable}
            onChange={(prices) => update({ ...draft, prices })}
          />
          <PaymentMethodsSelector
            form={draft}
            methods={methods}
            selectedIds={selectedMethodIds}
            usingDefaults={draft.payment_method_ids === null}
            notice={methodNotice}
            disabled={!editable}
            onChange={(ids) => {
              setMethodNotice(null);
              update({ ...draft, payment_method_ids: ids });
            }}
          />
        </>
      )}

      <WaiverPicker
        waivers={waivers}
        selectedIds={draft.waiver_ids}
        disabled={!editable}
        onChange={(waiverIds) => update({ ...draft, waiver_ids: waiverIds })}
      />

      {mode === "edit" && (
        <BuilderSection
          title="Publish"
          description={
            availability === "scheduled" && server?.opensAt
              ? `This form is published. Sign-ups open on ${formatFormDate(server.opensAt, "open", timeZone)}.`
              : status === "open"
                ? "This form is open for sign-ups. Saved changes stay live."
                : "Families can sign up once the form is published. Every item below must be done first."
          }
        >
          <PublishChecklist checks={checks} />
          {lifecycleBlocked && <p className="text-sm text-muted-foreground">{lifecycleBlocked}</p>}
          {closeDatePassed && <p className="text-sm text-muted-foreground">Move or clear the close date first. It has already passed.</p>}
          <div className="flex flex-wrap gap-2">
            {status !== "open" && (
              <Button
                type="button"
                className="min-h-11"
                disabled={working || lifecycleBlocked !== null || closeDatePassed || !isPublishReady(checks)}
                onClick={() => void runLifecycle("publish")}
              >
                {busy === "publish" ? "Publishing…" : "Publish form"}
              </Button>
            )}
            {status !== "closed" && (
              <Button
                type="button"
                variant="outline"
                className="min-h-11"
                disabled={working || lifecycleBlocked !== null}
                onClick={() => setPendingLifecycle("close")}
              >
                Close form
              </Button>
            )}
            <Button
              type="button"
              variant="outline"
              className="min-h-11 border-destructive text-destructive hover:bg-destructive/10 hover:text-destructive"
              disabled={working || lifecycleBlocked !== null}
              onClick={() => setPendingLifecycle("archive")}
            >
              Archive form
            </Button>
          </div>
        </BuilderSection>
      )}

      {editable && (
        <div className="sticky bottom-0 z-10 -mx-1 flex flex-wrap items-center justify-end gap-3 rounded-xl border border-border bg-card/95 px-4 py-3 shadow-sm backdrop-blur">
          <span className="mr-auto text-sm text-muted-foreground" role="status">
            {busy === "save" ? "Saving…" : dirty ? "Unsaved changes" : mode === "edit" ? "No unsaved changes" : ""}
          </span>
          {mode === "edit" && dirty && (
            <Button
              type="button"
              variant="outline"
              className="min-h-11"
              disabled={working}
              onClick={() => {
                setDraft(baseline);
                setIssues([]);
                setMethodNotice(null);
                setBanner(null);
              }}
            >
              Discard changes
            </Button>
          )}
          <Button type="button" className="min-h-11" disabled={working || (mode === "edit" && !dirty)} onClick={() => void save()}>
            {busy === "save" ? "Saving…" : mode === "create" ? "Create draft" : "Save changes"}
          </Button>
        </div>
      )}

      <AdminConfirmDialog
        open={pendingLifecycle === "close"}
        title="Close this form?"
        confirmLabel="Close form"
        busy={busy === "close"}
        onCancel={() => setPendingLifecycle(null)}
        onConfirm={() => void runLifecycle("close")}
      >
        Families will no longer be able to sign up. Existing sign-ups stay as they are, and you can publish the form again later.
      </AdminConfirmDialog>
      <AdminConfirmDialog
        open={pendingLifecycle === "archive"}
        title="Archive this form?"
        confirmLabel="Archive form"
        destructive
        busy={busy === "archive"}
        onCancel={() => setPendingLifecycle(null)}
        onConfirm={() => void runLifecycle("archive")}
      >
        The form closes and can no longer be edited or published. Existing sign-ups stay as they are. You can bring it back
        from Version history.
      </AdminConfirmDialog>
    </div>
  );
}
