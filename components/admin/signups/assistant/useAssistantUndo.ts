"use client";

import { useRef, useState } from "react";

import { signupsRequest } from "@/components/admin/signups/forms/signups-request";
import { failureMeaning } from "@/lib/assistant/answers";
import type { FormStatus } from "@/lib/signups/forms-schema";

/** What Undo would put back, when it could let families sign up again. */
export type Reopens = { status: FormStatus; opensAt: string | null; closesAt: string | null; capacity: number | null };

/** retry: turned away before the change was looked at, so Undo can simply be pressed again. */
export type UndoState =
  | { actionId: string; phase: "done" | "failed" | "retry" | "unconfirmed"; message: string; confirmed: boolean }
  /** checking: an earlier try is still unconfirmed. */
  | { actionId: string; phase: "busy"; message: string; confirmed: boolean; checking: boolean }
  | { actionId: string; phase: "confirm"; reopens: Reopens };

/** While an Undo of this change is on its way or was never answered, the change reads as neither applied nor undone. */
export function undoInDoubt(state: UndoState | null, actionId: string | null): "working" | "unconfirmed" | null {
  if (state === null || state.actionId !== actionId) return null;
  if (state.phase === "busy") return "working";
  return state.phase === "unconfirmed" ? "unconfirmed" : null;
}

type UndoAnswer = { staysClosed: boolean };
type UndoRefusal = { error?: { restores?: Reopens; slug?: string } } | null;

/**
 * Undo for one change at a time, on the change card and in the history. An undo that could let families sign up again
 * waits for an explicit yes, and one whose answer never came is asked again with the same change, never as a new one.
 * onLeft: staff moved on from an undo that was never confirmed, so only the server knows how that change stands.
 */
export function useAssistantUndo({ onDone, onRefused, onLeft }: Record<"onDone" | "onRefused" | "onLeft", (actionId: string) => void>) {
  const [state, setState] = useState<UndoState | null>(null);
  // The state as it is now, also for a call that began before the last answer came.
  const latest = useRef<UndoState | null>(null);

  function show(next: UndoState | null) {
    const left = latest.current;
    latest.current = next;
    setState(next);
    if (left?.phase === "unconfirmed" && left.actionId !== next?.actionId) onLeft(left.actionId);
  }

  async function undo(actionId: string, confirmed = false) {
    const wasUnconfirmed = latest.current?.actionId === actionId && latest.current.phase === "unconfirmed";
    show({ actionId, phase: "busy", message: wasUnconfirmed ? "Checking…" : "Undoing…", confirmed, checking: wasUnconfirmed });
    const result = await signupsRequest<UndoAnswer>(`/api/admin/signups/assistant/actions/${actionId}/undo`, {
      method: "POST",
      body: confirmed ? { confirmReopen: true } : {},
    });
    if (result.ok) {
      const message = result.data.staysClosed
        ? "Undone. The form stays closed, because its last day to sign up has passed."
        : "Undone. The form is back to how it was.";
      show({ actionId, phase: "done", message, confirmed });
      onDone(actionId);
      return;
    }
    const refusal = (result.body as UndoRefusal | undefined)?.error;
    if (result.code === "REOPEN_CONFIRMATION_REQUIRED" && refusal?.restores) {
      show({ actionId, phase: "confirm", reopens: refusal.restores });
      return;
    }
    const meaning = failureMeaning(result);
    if (meaning === "lost") {
      show({ actionId, phase: "unconfirmed", message: "We couldn't confirm this. Check again.", confirmed });
    } else if (meaning === "unheard") {
      show(wasUnconfirmed
        ? { actionId, phase: "unconfirmed", message: `We still can't tell if this was undone. ${result.message}`, confirmed }
        : { actionId, phase: "retry", message: result.message, confirmed });
    } else {
      const link = result.code === "FORM_SLUG_TAKEN" && refusal?.slug ? ` (/signup/${refusal.slug})` : "";
      const fixes = result.issues.map((issue) => issue.message).join(" ");
      show({ actionId, phase: "failed", message: [`${result.message}${link}`, fixes].filter(Boolean).join(" "), confirmed });
      onRefused(actionId);
    }
  }

  /** An undo still on its way stays on screen until its answer comes. */
  function clear() {
    if (latest.current?.phase !== "busy") show(null);
  }

  return { state, undo, clear };
}

export type AssistantUndo = ReturnType<typeof useAssistantUndo>;
