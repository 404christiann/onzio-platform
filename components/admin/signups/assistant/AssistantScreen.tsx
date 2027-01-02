"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import { signupsRequest } from "@/components/admin/signups/forms/signups-request";
import { useLoaded } from "@/hooks/useLoaded";
import { trackAdminEvent } from "@/lib/admin-analytics";
import type { HistoryItem } from "@/lib/assistant/service";
import type { MascotKind } from "@/lib/onzio-mascot/moods";

import styles from "./assistant.module.css";
import { AssistantHistory } from "./AssistantHistory";
import { ChatPanel } from "./ChatPanel";
import { UndoReopenDialog } from "./UndoReopenDialog";
import { useAssistantChat, type Said } from "./useAssistantChat";
import { useAssistantUndo } from "./useAssistantUndo";

// The Onzio assistant (docs/specs/onzio-assistant-chat.md): say what should change, see old and new side by side, Apply,
// Undo. Nothing changes before Apply. Every value on a card comes from the server.

/**
 * The club's recent changes. Loaded from the browser, not while the page renders: reading them first adds any event the
 * log is missing, and a page render may not write.
 */
async function loadHistory() {
  const result = await signupsRequest<{ actions: HistoryItem[] }>("/api/admin/signups/assistant/actions");
  return result.ok ? { ok: true as const, data: result.data.actions } : result;
}

export function AssistantScreen({ hasForms, canEdit, userId, timeZone, mascot }: {
  /** At least one that is not archived. */
  hasForms: boolean;
  canEdit: boolean;
  userId: string;
  timeZone: string;
  mascot: MascotKind;
}) {
  const router = useRouter();
  const history = useLoaded(loadHistory);
  const known = (actionId: string) => history.data?.find((item) => item.id === actionId);
  // Changes whose Undo was never answered when staff moved on. The history as it was then can't say how they stand.
  const [left, setLeft] = useState<{ ids: string[]; history: HistoryItem[] | null }>({ ids: [], history: null });
  const leftNow = history.data === left.history ? left.ids : [];

  /** A form changed: the history and the pages around it follow. */
  function afterWrite() {
    router.refresh();
    void history.reload();
  }

  const chat = useAssistantChat({ onWrite: afterWrite });
  const cards = chat.exchanges.flatMap((exchange) => exchange.cards);
  const undo = useAssistantUndo({
    onDone: (actionId) => {
      const kind = (cards.find(({ shown }) => shown.actionId === actionId)?.shown.card ?? known(actionId)?.card)?.kind;
      if (kind) trackAdminEvent("admin_assistant_change", { kind, outcome: "undone" });
      chat.changeAction(actionId, { phase: "undone", note: null });
      afterWrite();
    },
    // Refused because the form changed again, most likely: show the history as it is now.
    onRefused: (actionId) => {
      chat.changeAction(actionId, { undoRefused: true });
      afterWrite();
    },
    onLeft: (actionId) => {
      setLeft((now) => ({ ids: now.history === history.data ? [...now.ids, actionId] : [actionId], history: history.data }));
      afterWrite();
    },
  });

  function say(said: Said, words: string) {
    undo.clear();
    chat.say(said, words);
  }
  function startOver() {
    undo.clear();
    chat.startOver();
  }

  return (
    <div className={styles.screen}>
      {canEdit && (
        <ChatPanel chat={chat} undo={undo} mascot={mascot} hasForms={hasForms} known={known} inDoubt={(actionId) => leftNow.includes(actionId)} onSay={say} onStartOver={startOver} />
      )}
      <AssistantHistory history={history} userId={userId} timeZone={timeZone} canEdit={canEdit} undo={undo} left={leftNow} shownAbove={cards.map(({ shown }) => shown.actionId)} />
      <UndoReopenDialog undo={undo} timeZone={timeZone} />
    </div>
  );
}
