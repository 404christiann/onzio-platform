"use client";

import { Check, X } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { FormStatusBadge } from "@/components/admin/signups/forms/FormStatusBadge";
import { createOperationTracker, signupsRequest } from "@/components/admin/signups/forms/signups-request";
import { OnzioMascot } from "@/components/onzio-mascot/OnzioMascot";
import { useLoaded } from "@/hooks/useLoaded";
import { trackAdminEvent } from "@/lib/admin-analytics";
import { failureMeaning } from "@/lib/assistant/answers";
import type { AssistantCard } from "@/lib/assistant/card";
import type { AssistantChange } from "@/lib/assistant/change-schema";
import type { HistoryItem } from "@/lib/assistant/service";
import {
  addPending,
  choicesFor,
  MAX_PENDING,
  pendingText,
  recheckPending,
  settingsChangeFor,
  statusChangeFor,
  subjectOf,
  type ChoiceId,
  type PendingItem,
  type PickerForm,
  type SettingChoice,
} from "@/lib/assistant/picker";
import type { FormSummary } from "@/lib/signups/forms-service";
import type { MascotKind, MascotMood } from "@/lib/onzio-mascot/moods";

import styles from "./assistant.module.css";
import { AssistantHistory } from "./AssistantHistory";
import { ChangeCard, type CardStatus } from "./ChangeCard";
import { ChangeEditor } from "./ChangeEditor";
import { OptionPicker } from "./OptionPicker";
import { UndoReopenDialog } from "./UndoReopenDialog";
import { undoInDoubt, useAssistantUndo } from "./useAssistantUndo";

// The Onzio assistant (docs/specs/onzio-assistant.md, package A3): pick a form, pick a change, see old and new side by
// side, Apply, Undo. Nothing changes before Apply. Every value on the card comes from the server.

type Preview = { actionId: string | null; card: AssistantCard };
type CardStep = Preview & {
  at: "card";
  /**
   * unconfirmed: no answer came, so the same card is sent again, and checking while it is. stuck: this card can't be
   * applied any more.
   */
  phase: "ready" | "applying" | "unconfirmed" | "checking" | "stuck" | "applied" | "undone";
  note: string | null;
  /** Its Undo was refused, so it is still applied. */
  undoRefused?: boolean;
};
type Step = { at: "form" } | { at: "choice" } | { at: "edit"; choice: SettingChoice } | CardStep;

const CHANGED = "This form changed while you were looking, so nothing was applied.";

type ConflictBody = { fresh?: Preview | null; reason?: { message?: string } | null } | null;

const CARD_STATUS: Record<CardStep["phase"], CardStatus> = {
  ready: "pending", applying: "working", unconfirmed: "unconfirmed", checking: "working", stuck: "pending", applied: "applied", undone: "undone",
};

function headline(step: Step, undoUnsure: boolean): string {
  switch (step.at) {
    case "form": return "Which form do you want to change?";
    case "choice": return "What do you want to change?";
    case "edit": return "What should it be?";
    case "card":
      if (undoUnsure || step.phase === "unconfirmed" || step.phase === "checking") return "Not sure that went through.";
      if (step.phase === "applied") return step.undoRefused ? "That wasn't undone." : "Done.";
      if (step.phase === "undone") return "Undone.";
      if (step.phase === "stuck") return "That can't be applied.";
      return step.card.blockers.length > 0 ? "Almost. Something needs a fix first." : "Here's what will change.";
  }
}

function moodFor(step: Step, working: boolean, failed: boolean, undoUnsure: boolean): MascotMood {
  if (working) return "thinking";
  if (step.at === "card") {
    if (undoUnsure) return "unsure";
    if (step.phase === "applied") return step.undoRefused ? "unsure" : "happy";
    if (step.phase === "undone") return "nod";
    if (step.phase !== "ready" || step.note || step.card.blockers.length > 0) return "unsure";
  }
  return failed ? "unsure" : "idle";
}

/**
 * The club's recent changes. Loaded from the browser, not while the page renders: reading them first adds any event the
 * log is missing, and a page render may not write.
 */
async function loadHistory() {
  const result = await signupsRequest<{ actions: HistoryItem[] }>("/api/admin/signups/assistant/actions");
  return result.ok ? { ok: true as const, data: result.data.actions } : result;
}

/** Each step starts at its heading, so a keyboard or a screen reader is never left on a button that is gone. */
const focusHeading = (heading: HTMLElement | null) => heading?.focus();

export function AssistantScreen({ forms, canEdit, userId, timeZone, mascot }: {
  /** Every form that is not archived. */
  forms: FormSummary[];
  canEdit: boolean;
  userId: string;
  timeZone: string;
  mascot: MascotKind;
}) {
  const router = useRouter();
  const history = useLoaded(loadHistory);
  const [data, setData] = useState<PickerForm | null>(null);
  const [pending, setPending] = useState<PendingItem[]>([]);
  const [step, setStep] = useState<Step>({ at: "form" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [started, setStarted] = useState(false);
  const [operations] = useState(createOperationTracker);

  // Changes whose Undo was never answered when staff moved on. The history as it was then can't say how they stand.
  const [left, setLeft] = useState<{ ids: string[]; history: HistoryItem[] | null }>({ ids: [], history: null });

  const undo = useAssistantUndo({
    onDone: (actionId) => {
      const undone = cardOf(actionId);
      if (undone) trackAdminEvent("admin_assistant_change", { kind: undone.kind, outcome: "undone" });
      setStep((now) => (now.at === "card" && now.actionId === actionId ? { ...now, phase: "undone", note: null } : now));
      formMoved(undone?.formId);
    },
    // Refused because the form changed again, most likely: show it, and the history, as they are now.
    onRefused: (actionId) => {
      setStep((now) => (now.at === "card" && now.actionId === actionId ? { ...now, undoRefused: true } : now));
      formMoved(cardOf(actionId)?.formId);
    },
    // Its card goes too: only the history, read again, knows how that change stands.
    onLeft: (actionId) => {
      setLeft((now) => ({ ids: now.history === history.data ? [...now.ids, actionId] : [actionId], history: history.data }));
      setStep((now) => (now.at === "card" && now.actionId === actionId ? startOver() : now));
      formMoved(cardOf(actionId)?.formId);
    },
  });

  /** Where to begin again: an archived form takes no more changes. */
  function startOver(): Step {
    return { at: data && !data.form.archived ? "choice" : "form" };
  }

  function cardOf(actionId: string): AssistantCard | undefined {
    return step.at === "card" && step.actionId === actionId ? step.card : history.data?.find((item) => item.id === actionId)?.card;
  }

  /** A form changed under the screen. An editor open on it starts over from the list of changes. */
  function formMoved(formId: string | undefined) {
    if (formId === data?.form.id) setStep((now) => (now.at === "edit" ? { at: "choice" } : now));
    void afterWrite(formId);
  }

  function go(next: Step) {
    setStarted(true);
    setError(null);
    setStep(next);
  }

  const fetchForm = (formId: string) => signupsRequest<PickerForm>(`/api/admin/signups/forms/${formId}`);

  async function readForm(formId: string) {
    const result = await fetchForm(formId);
    if (result.ok) setData(result.data);
    return result;
  }

  /** A form changed: the list, the history and the picker's copy of it follow. */
  async function afterWrite(formId: string | undefined) {
    router.refresh();
    await Promise.all([history.reload(), formId !== undefined && formId === data?.form.id ? readForm(formId) : null]);
  }

  async function pickForm(formId: string) {
    setBusy(true);
    setError(null);
    const result = await readForm(formId);
    setBusy(false);
    if (!result.ok) return setError(result.message);
    setPending([]);
    go({ at: "choice" });
  }

  /** Asks the server for the card of one change object. An error comes back as a sentence. */
  async function requestCard(change: AssistantChange): Promise<Preview | string> {
    const operationId = operations.idFor("preview", change);
    const result = await signupsRequest<Preview>("/api/admin/signups/assistant/preview", { method: "POST", body: { change, operationId } });
    if (!result.ok) return [result.message, ...result.issues.map((issue) => issue.message)].join(" ");
    operations.settle();
    return result.data;
  }

  function showCard(preview: Preview, note: string | null = null) {
    undo.clear();
    trackAdminEvent("admin_assistant_change", { kind: preview.card.kind, outcome: "previewed" });
    go({ at: "card", ...preview, phase: "ready", note });
  }

  async function previewStatus(change: AssistantChange) {
    setBusy(true);
    setError(null);
    const preview = await requestCard(change);
    setBusy(false);
    if (typeof preview === "string") setError(preview);
    else showCard(preview);
  }

  /**
   * The card for what staff picked, on the form as it is this moment. The change object holds whole lists and places, so
   * it is made from a fresh copy, and made again if the form changed before the server worked out the card.
   */
  async function previewPicks(picks: PendingItem[], seen: PickerForm, note: string | null = null) {
    setBusy(true);
    setError(null);
    const stop = (message: string) => {
      setBusy(false);
      // After a conflict the card on screen is out of date, so there is nothing to stay on.
      if (note) go({ at: "choice" });
      setError(note ? `${CHANGED} ${message}` : message);
    };
    let read = await fetchForm(seen.form.id);
    for (let turn = 0; turn < 3; turn += 1) {
      if (!read.ok) return stop(read.message);
      const now = read.data;
      const { kept, dropped } = recheckPending(seen, now, picks);
      if (dropped.length > 0) {
        setData(now);
        setPending(kept);
        go({ at: "choice" });
        return stop(`${note ? "" : "Someone changed this form. "}Pick this again. ${dropped.join(" ")}`);
      }
      const preview = await requestCard(settingsChangeFor(now, picks));
      if (typeof preview === "string") return stop(preview);
      read = await fetchForm(seen.form.id);
      if (read.ok && read.data.form.revision === now.form.revision) {
        setBusy(false);
        setData(now);
        setPending(picks);
        return showCard(preview, note);
      }
    }
    stop("Someone is changing this form right now. Try again in a moment.");
  }

  function pickChoice(id: ChoiceId) {
    if (!data) return;
    if (id === "open" || id === "close" || id === "archive") void previewStatus(statusChangeFor(data, id));
    else go({ at: "edit", choice: id });
  }

  function takePicks(picks: PendingItem[], next: "card" | "more") {
    if (!data) return;
    if (picks.length > MAX_PENDING) return setError(`One card takes up to ${MAX_PENDING} changes. Go back and apply those first, or remove one.`);
    if (next === "card" && picks.length > 0) return void previewPicks(picks, data);
    setPending(picks);
    go({ at: "choice" });
  }

  async function apply(from: CardStep) {
    if (from.actionId === null) return;
    setStep({ ...from, phase: from.phase === "unconfirmed" ? "checking" : "applying", note: null });
    const result = await signupsRequest<{ status: "applied" | "undone"; formId: string }>(
      `/api/admin/signups/assistant/actions/${from.actionId}/apply`,
      { method: "POST" },
    );
    if (result.ok) {
      setPending([]);
      setStep({ ...from, phase: result.data.status, note: null });
      trackAdminEvent("admin_assistant_change", { kind: from.card.kind, outcome: result.data.status });
      return afterWrite(from.card.formId);
    }
    const meaning = failureMeaning(result);
    if (meaning === "lost") {
      return setStep({ ...from, phase: "unconfirmed", note: "We couldn't confirm this. Check again to see if it went through. It won't be applied twice." });
    }
    if (meaning === "unheard") {
      return setStep(from.phase === "unconfirmed"
        ? { ...from, note: `We still can't tell if this went through. ${result.message}` }
        : { ...from, phase: "ready", note: `Nothing was applied. ${result.message}` });
    }
    if (result.code !== "ASSISTANT_CONFLICT") return setStep({ ...from, phase: "stuck", note: result.message });
    trackAdminEvent("admin_assistant_change", { kind: from.card.kind, outcome: "conflicted" });
    void afterWrite(from.card.formId);
    if (from.card.kind === "settings" && data) {
      // The server's fresh card repeats the old change object, whole lists included. Work it out again from the picks.
      return previewPicks(pending, data, `${CHANGED} Here is your change again, next to how the form is now.`);
    }
    const { fresh, reason } = (result.body as ConflictBody) ?? {};
    setStep(fresh
      ? { at: "card", ...fresh, phase: "ready", note: `${CHANGED} Here is your change again, next to how the form is now.` }
      : { ...from, phase: "stuck", note: `${CHANGED} ${reason?.message ?? ""}`.trim() });
  }

  function startAgain() {
    undo.clear();
    setPending([]);
    go(startOver());
  }

  const working = busy || (step.at === "card" && (step.phase === "applying" || step.phase === "checking")) || undo.state?.phase === "busy";
  const undoOfCard = step.at === "card" && undo.state?.actionId === step.actionId ? undo.state : null;
  const undoUnsure = undoOfCard?.phase === "unconfirmed" || (undoOfCard?.phase === "busy" && undoOfCard.checking);
  const title = headline(step, undoUnsure);

  return (
    <div className={styles.screen}>
      {canEdit && (
        <section className={styles.panel} aria-label="Onzio assistant">
          <div className={styles.hero}>
            <span className={styles.mascot} data-kind={mascot}>
              <OnzioMascot kind={mascot} mood={moodFor(step, working, error !== null || undo.state?.phase === "failed", undoUnsure)} />
            </span>
            <h2 key={title} tabIndex={-1} ref={started ? focusHeading : undefined}>{title}</h2>
          </div>

          {data && (step.at === "choice" || step.at === "edit") && (
            <div className={styles.picks}>
              <span className={styles.pick}>
                {data.form.draft.title}
                <button type="button" onClick={() => !busy && go({ at: "form" })}>Change form</button>
              </span>
              {pending.map((item, index) => (
                <span key={index} className={styles.pick}>
                  {pendingText(data, item)}
                  <button type="button" aria-label={`Remove: ${pendingText(data, item)}`} onClick={() => !busy && setPending(pending.filter((other) => other !== item))}>
                    <X aria-hidden className="size-4" />
                  </button>
                </span>
              ))}
            </div>
          )}

          {step.at === "form" && (forms.length === 0 ? (
            <p className={styles.empty}>You have no forms yet. <Link href="/admin/signups/forms">Make one first</Link>.</p>
          ) : (
            <OptionPicker
              key="form"
              label="Find a form"
              placeholder="Find a form"
              disabled={busy}
              options={forms.map((form) => ({ id: form.id, label: form.title, keywords: form.slug.replaceAll("-", " "), aside: <FormStatusBadge availability={form.availability} /> }))}
              onPick={(id) => void pickForm(id)}
            />
          ))}

          {data && step.at === "choice" && (
            <>
              {pending.length > 0 && (
                <button type="button" className={styles.go} aria-disabled={busy} onClick={() => !busy && void previewPicks(pending, data)}>
                  {busy ? "Working it out…" : pending.length === 1 ? "Show me the change" : `Show me all ${pending.length} changes`}
                </button>
              )}
              <OptionPicker key="choice" label="Find a change" placeholder="Try “price” or “last day”" disabled={busy} options={choicesFor(data, pending)} onPick={pickChoice} />
            </>
          )}

          {data && step.at === "edit" && (
            <ChangeEditor key={step.choice} choice={step.choice} data={data} pending={pending} busy={busy} error={error} onPick={(item, next) => takePicks(addPending(pending, item), next)} onPutBack={(about, next) => takePicks(pending.filter((item) => subjectOf(item) !== about), next)} onBack={() => go({ at: "choice" })} />
          )}

          {step.at !== "edit" && error && <p role="alert" className={styles.problem}>{error}</p>}

          {step.at === "card" && (
            <>
              {step.note && <p role="alert" className={styles.notice}>{step.note}</p>}
              <ChangeCard card={step.card} status={step.card.blockers.length > 0 ? "blocked" : undoInDoubt(undo.state, step.actionId) ?? CARD_STATUS[step.phase]}>
                <CardFoot step={step} undo={undo} onApply={() => void apply(step)} onBack={() => go({ at: "choice" })} onAgain={startAgain} />
              </ChangeCard>
            </>
          )}
        </section>
      )}
      <AssistantHistory history={history} userId={userId} timeZone={timeZone} canEdit={canEdit} undo={undo} left={history.data === left.history ? left.ids : []} shownAbove={step.at === "card" ? step.actionId : null} />
      <UndoReopenDialog undo={undo} timeZone={timeZone} />
    </div>
  );
}

function CardFoot({ step, undo, onApply, onBack, onAgain }: {
  step: CardStep;
  undo: ReturnType<typeof useAssistantUndo>;
  onApply: () => void;
  onBack: () => void;
  onAgain: () => void;
}) {
  const { actionId, phase } = step;
  if (phase === "applied" || phase === "undone") {
    const state = undo.state?.actionId === actionId && undo.state?.phase !== "confirm" ? undo.state : null;
    const undoing = state?.phase === "busy";
    return (
      <>
        <div className={styles.done} role="status">
          {phase === "applied" && !state && <><span className={styles.greenCheck}><Check aria-hidden /></span> Applied</>}
          {phase === "undone" && !state && "This change was undone."}
          {state?.message}
        </div>
        <div className={styles.buttons}>
          {phase === "applied" && actionId && state?.phase !== "failed" && (
            <button type="button" className={styles.ghost} aria-disabled={undo.state?.phase === "busy"} onClick={() => undo.state?.phase !== "busy" && void undo.undo(actionId, state?.phase === "unconfirmed" && state.confirmed)}>
              {state?.phase === "unconfirmed" ? "Check again" : "Undo"}
            </button>
          )}
          <button type="button" className={styles.go} aria-disabled={undoing} onClick={() => !undoing && onAgain()}>Make another change</button>
        </div>
      </>
    );
  }
  const applying = phase === "applying" || phase === "checking";
  const canApply = actionId !== null && phase !== "stuck";
  return (
    <div className={styles.buttons}>
      {/* After an answer that never came, the only way on is to find out. */}
      {phase !== "unconfirmed" && phase !== "checking" && (
        <button type="button" className={canApply ? styles.ghost : styles.go} aria-disabled={applying} onClick={() => !applying && onBack()}>Go back</button>
      )}
      {canApply && (
        <button type="button" className={styles.go} aria-disabled={applying} onClick={() => !applying && onApply()}>
          {phase === "checking" ? "Checking…" : applying ? "Applying…" : phase === "unconfirmed" ? "Check again" : "Apply"}
        </button>
      )}
    </div>
  );
}
