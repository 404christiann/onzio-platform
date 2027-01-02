import { Check, ClipboardList, TriangleAlert } from "lucide-react";
import type { ReactNode } from "react";

import type { AssistantCard } from "@/lib/assistant/card";

import styles from "./assistant.module.css";

const count = (card: AssistantCard) => `${card.rows.length} ${card.rows.length === 1 ? "change" : "changes"}`;

/** The old and new values, side by side. */
export function CardRows({ card }: { card: AssistantCard }) {
  return (
    <ul className={styles.rows}>
      {card.rows.map((row, index) => (
        <li key={index} className={styles.row}>
          <b>{row.label}</b>
          <span className={styles.rowChange}>
            <span className={styles.chip} data-was=""><span className="sr-only">Now: </span>{row.before}</span>
            <span aria-hidden>→</span>
            <span className={styles.chip}><span className="sr-only">After: </span>{row.after}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}

/** working: an Apply or Undo is on its way. unconfirmed: its answer never came, so the card claims neither. */
export type CardStatus = "pending" | "working" | "unconfirmed" | "blocked" | "applied" | "undone";
export const STATUS_TEXT: Record<CardStatus, string> = {
  pending: "Not applied", working: "Working…", unconfirmed: "Not sure yet", blocked: "Needs a fix", applied: "Applied", undone: "Undone",
};

/** A change card exactly as the server worked it out. `children` is its foot: the buttons, or how it ended. */
export function ChangeCard({ card, status, children }: { card: AssistantCard; status: CardStatus; children: ReactNode }) {
  return (
    <section className={styles.card} aria-label={`Change to ${card.formTitle}`} data-assistant-card={status}>
      <div className={styles.cardHead}>
        <span className={styles.cardTile}><ClipboardList aria-hidden className="size-5" /></span>
        <h3>{card.formTitle}</h3>
        <span className={styles.status} data-status={status}>{STATUS_TEXT[status]}</span>
        <p>{count(card)}</p>
      </div>
      <CardRows card={card} />
      {card.checklist.length > 0 && (
        <ul className={styles.checklist} aria-label="Ready to open">
          {card.checklist.map((item) => (
            <li key={item.label}>
              {item.passed ? <Check aria-hidden className={styles.passed} /> : <TriangleAlert aria-hidden className={styles.failed} />}
              <span><span className="sr-only">{item.passed ? "Done: " : "Missing: "}</span>{item.label}</span>
            </li>
          ))}
        </ul>
      )}
      {card.blockers.length > 0 && (
        <div className={styles.blockers} role="alert">
          <b>Fix this first</b>
          <ul>{card.blockers.map((blocker) => <li key={blocker.code}>{blocker.text}</li>)}</ul>
        </div>
      )}
      {card.notes.length > 0 && (
        <ul className={styles.notes}>{card.notes.map((note) => <li key={note.code}>{note.text}</li>)}</ul>
      )}
      <div className={styles.cardFoot}>{children}</div>
    </section>
  );
}
