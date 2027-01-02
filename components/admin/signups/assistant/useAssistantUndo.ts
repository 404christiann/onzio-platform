"use client";

import { useState } from "react";

import { signupsRequest } from "@/components/admin/signups/forms/signups-request";
import { failureMeaning } from "@/lib/assistant/answers";
import type { FormStatus } from "@/lib/signups/forms-schema";

/** What Undo would put back, when it could let families sign up again. */
export type Reopens = { status: FormStatus; opensAt: string | null; closesAt: string | null; capacity: number | null };

/** retry: turned away before the change was looked at, so Undo can simply be pressed again. */
export type UndoState =
  | { actionId: string; phase: "busy" | "done" | "failed" | "retry" | "unconfirmed"; message: string; confirmed: boolean }
  | { actionId: string; phase: "confirm"; reopens: Reopens };

type UndoAnswer = { staysClosed: boolean };
type UndoRefusal = { error?: { restores?: Reopens; slug?: string } } | null;

/**
 * Undo for one change at a time, on the change card and in the history. An undo that could let families sign up again
 * waits for an explicit yes, and one whose answer never came is asked again with the same change, never as a new one.
 */
export function useAssistantUndo({ onDone, onRefused }: { onDone: (actionId: string) => void; onRefused: (actionId: string) => void }) {
  const [state, setState] = useState<UndoState | null>(null);

  async function undo(actionId: string, confirmed = false) {
    const wasUnconfirmed = state?.actionId === actionId && state.phase === "unconfirmed";
    setState({ actionId, phase: "busy", message: "Undoing…", confirmed });
    const result = await signupsRequest<UndoAnswer>(`/api/admin/signups/assistant/actions/${actionId}/undo`, {
      method: "POST",
      body: confirmed ? { confirmReopen: true } : {},
    });
    if (result.ok) {
      const message = result.data.staysClosed
        ? "Undone. The form stays closed, because its last day to sign up has passed."
        : "Undone. The form is back to how it was.";
      setState({ actionId, phase: "done", message, confirmed });
      onDone(actionId);
      return;
    }
    const refusal = (result.body as UndoRefusal | undefined)?.error;
    if (result.code === "REOPEN_CONFIRMATION_REQUIRED" && refusal?.restores) {
      setState({ actionId, phase: "confirm", reopens: refusal.restores });
      return;
    }
    const meaning = failureMeaning(result);
    if (meaning === "lost") {
      setState({ actionId, phase: "unconfirmed", message: "We couldn't confirm this. Check again.", confirmed });
    } else if (meaning === "unheard") {
      setState(wasUnconfirmed
        ? { actionId, phase: "unconfirmed", message: `We still can't tell if this was undone. ${result.message}`, confirmed }
        : { actionId, phase: "retry", message: result.message, confirmed });
    } else {
      const link = result.code === "FORM_SLUG_TAKEN" && refusal?.slug ? ` (/signup/${refusal.slug})` : "";
      const fixes = result.issues.map((issue) => issue.message).join(" ");
      setState({ actionId, phase: "failed", message: [`${result.message}${link}`, fixes].filter(Boolean).join(" "), confirmed });
      onRefused(actionId);
    }
  }

  return { state, undo, clear: () => setState(null) };
}

export type AssistantUndo = ReturnType<typeof useAssistantUndo>;
