import { ChevronDown } from "lucide-react";

import type { Loaded } from "@/hooks/useLoaded";
import type { HistoryItem } from "@/lib/assistant/service";
import { clubTimeZoneOrDefault } from "@/lib/club-time";

import styles from "./assistant.module.css";
import { CardRows, STATUS_TEXT } from "./ChangeCard";
import { undoInDoubt, type AssistantUndo } from "./useAssistantUndo";

const STATUS = { previewed: "Not applied", applied: "Applied", undone: "Undone", conflicted: "Not applied: the form had changed" } as const;

/** In the club's time zone, like every other date on the form. */
const when = (value: string, timeZone: string) =>
  new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: clubTimeZoneOrDefault(timeZone) }).format(new Date(value));

type EntryProps = {
  userId: string;
  timeZone: string;
  canEdit: boolean;
  undo: AssistantUndo;
  /** Changes whose Undo was never answered, until the history is read again. */
  left: string[];
  /** The changes whose cards are in the chat above, which already say how their Undo went. */
  shownAbove: (string | null)[];
};

function Entry({ item, userId, timeZone, canEdit, undo, left, shownAbove }: EntryProps & { item: HistoryItem }) {
  const last = item.events.at(-1);
  const state = undo.state?.actionId === item.id && undo.state.phase !== "confirm" ? undo.state : null;
  const doubt = undoInDoubt(undo.state, item.id) ?? (left.includes(item.id) ? "unconfirmed" : null);
  const person = (last?.actorId ?? item.actorId) === userId ? "You" : "Another admin";
  const first = item.card.rows[0];
  const more = item.card.rows.length - 1;
  return (
    <li className={styles.entry}>
      <details>
        <summary>
          <span className={styles.entryText}>
            <b>{item.card.formTitle}</b>
            <span>{first && `${first.label}: ${first.after}`}{more > 0 && ` and ${more} more`}</span>
            <small>{doubt ? STATUS_TEXT[doubt] : STATUS[item.status]} · {person} · {when(last?.createdAt ?? item.createdAt, timeZone)}</small>
          </span>
          <ChevronDown aria-hidden className={styles.chevron} />
        </summary>
        <CardRows card={item.card} />
      </details>
      {state && !shownAbove.includes(item.id) && <p role="status" className={styles.entryNote}>{state.message}</p>}
      {canEdit && (item.canUndo || state?.phase === "unconfirmed") && (
        <button
          type="button"
          className={styles.ghost}
          aria-disabled={undo.state?.phase === "busy"}
          aria-label={`Undo the change to ${item.card.formTitle}`}
          onClick={() => undo.state?.phase !== "busy" && void undo.undo(item.id, state?.phase === "unconfirmed" && state.confirmed)}
        >
          {state?.phase === "unconfirmed" ? "Check again" : "Undo"}
        </button>
      )}
    </li>
  );
}

/** What the assistant changed lately, by anyone in the club, with Undo while nothing else has changed the form. */
export function AssistantHistory({ history, ...entry }: EntryProps & { history: Loaded<HistoryItem[]> }) {
  return (
    <section className={styles.history} aria-labelledby="assistant-history">
      <h2 id="assistant-history">Recent changes</h2>
      {history.error ? (
        <p role="alert" className={styles.problem}>
          {history.error} <button type="button" className={styles.ghost} onClick={() => void history.reload()}>Try again</button>
        </p>
      ) : history.data === null ? (
        <p role="status" className={styles.empty}>Loading…</p>
      ) : history.data.length === 0 ? (
        <p className={styles.empty}>Nothing yet. Changes you apply show up here, and you can undo them.</p>
      ) : (
        <ul>{history.data.map((item) => <Entry key={item.id} item={item} {...entry} />)}</ul>
      )}
    </section>
  );
}
