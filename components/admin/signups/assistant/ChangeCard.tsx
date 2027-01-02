import {
  ArrowRight, Calendar, Check, CircleDollarSign, ClipboardList, CreditCard, FileText, Link2, ListOrdered, MessageSquareText, Power, TriangleAlert, Type, Users, type LucideIcon,
} from "lucide-react";
import type { CSSProperties, ReactNode } from "react";

import { AVAILABILITY_LABELS } from "@/components/admin/signups/forms/FormStatusBadge";
import type { AssistantCard } from "@/lib/assistant/card";

import styles from "./assistant.module.css";

const count = (card: AssistantCard) => `${card.rows.length} ${card.rows.length === 1 ? "change" : "changes"}`;

const ROW_ICONS: Record<string, LucideIcon> = {
  title: Type, slug: Link2, capacity: Users, price: CircleDollarSign, payment: CircleDollarSign, question: MessageSquareText, questionOrder: ListOrdered,
  waivers: FileText, paymentMethods: CreditCard, openDate: Calendar, closeDate: Calendar, status: Power,
};

export function GreenCheck({ small = false }: { small?: boolean }) {
  return <span className={styles.greenCheck} data-small={small || undefined}><Check aria-hidden strokeWidth={3} /></span>;
}

/** The old and new values, side by side. `icons`: with what each row is about, which turns into a green check once applied. */
export function CardRows({ card, icons = false }: { card: AssistantCard; icons?: boolean }) {
  return (
    <ul className={styles.rows}>
      {card.rows.map((row, index) => {
        const Icon = ROW_ICONS[row.setting] ?? ClipboardList;
        return (
          <li key={index} className={styles.row} style={{ "--i": index } as CSSProperties}>
            {icons && (
              <span className={styles.rowTile} aria-hidden>
                <Icon className={styles.rowIcon} />
                <GreenCheck />
              </span>
            )}
            <span className={styles.rowText}>
              <b>{row.label}</b>
              <span className={styles.rowChange}>
                <span className={styles.chip} data-was=""><span className="sr-only">Now: </span>{row.before}</span>
                <ArrowRight aria-hidden />
                <span className={styles.chip}><span className="sr-only">After: </span>{row.after}</span>
              </span>
            </span>
          </li>
        );
      })}
    </ul>
  );
}

/** working: an Apply or Undo is on its way. unconfirmed: its answer never came, so the card claims neither. */
export type CardStatus = "pending" | "working" | "unconfirmed" | "blocked" | "applied" | "undone" | "skipped" | "replaced";
export const STATUS_TEXT: Record<CardStatus, string> = {
  pending: "Not applied", working: "Working…", unconfirmed: "Not sure yet", blocked: "Needs a fix", applied: "Applied", undone: "Undone",
  skipped: "Not applied", replaced: "Replaced",
};

/** The form a card is about. Titles can repeat; the link can't. */
export const formLine = ({ formSlug, formStatus }: AssistantCard) =>
  [formSlug && `/signup/${formSlug}`, formStatus && AVAILABILITY_LABELS[formStatus]].filter(Boolean).join(" · ");

/** A change card exactly as the server worked it out. `children` is its foot: the buttons, or how it ended. */
export function ChangeCard({ card, status, children }: { card: AssistantCard; status: CardStatus; children: ReactNode }) {
  const applied = status === "applied";
  return (
    <section className={styles.card} aria-label={`Change to ${card.formTitle}`} data-assistant-card={status} data-over={status === "skipped" || status === "replaced" || undefined}>
      <div className={styles.cardHead}>
        <span className={styles.cardTile}><ClipboardList aria-hidden /></span>
        <h3>{card.formTitle}</h3>
        {/* Both texts stay in place, so that one fades into the other. */}
        <span className={styles.status} data-status={status}>
          <span aria-hidden={applied || undefined}>{STATUS_TEXT[applied ? "pending" : status]}</span>
          <span aria-hidden={!applied || undefined}>{STATUS_TEXT.applied}</span>
        </span>
        <p>{[formLine(card), count(card)].filter(Boolean).join(" · ")}</p>
      </div>
      <CardRows card={card} icons />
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
        <div className={styles.blockers}>
          <b>Fix this first</b>
          <ul>{card.blockers.map((blocker) => <li key={blocker.code}>{blocker.text}</li>)}</ul>
        </div>
      )}
      {card.notes.length > 0 && (
        <ul className={styles.notes}>{card.notes.map((note) => <li key={note.code}>{note.text}</li>)}</ul>
      )}
      {children}
    </section>
  );
}
