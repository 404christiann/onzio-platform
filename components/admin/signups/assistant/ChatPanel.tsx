"use client";

import { ArrowUp, Check, RotateCcw } from "lucide-react";
import Link from "next/link";
import { useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";

import { AVAILABILITY_LABELS } from "@/components/admin/signups/forms/FormStatusBadge";
import { OnzioMascot } from "@/components/onzio-mascot/OnzioMascot";
import { useAutoGrow } from "@/hooks/useAutoGrow";
import { useChatThread } from "@/hooks/useChatThread";
import { useFocusWhenClosed } from "@/hooks/useFocusWhenClosed";
import type { MascotKind, MascotMood } from "@/lib/onzio-mascot/moods";

import styles from "./assistant.module.css";
import { ChangeCard, GreenCheck, type CardStatus } from "./ChangeCard";
import type { AssistantChat, CardPhase, ChatCardState, Exchange } from "./useAssistantChat";
import { undoInDoubt, type AssistantUndo } from "./useAssistantUndo";

// The chat, after the one on the Onzio website: the words fly from the box into the thread, the newest request sits at
// the top, and the answer fades in under it with its card.

const BUILDER = { href: "/admin/signups/forms", label: "Open the form builder" };
/** As on the website: each word starts this long after the one before it. */
const WORD_MS = 45;
/** As long as the server takes. */
const MAX_LENGTH = 2000;

export type PanelProps = {
  chat: AssistantChat;
  undo: AssistantUndo;
  mascot: MascotKind;
  hasForms: boolean;
  /** What the history knows about a card's change, when it has it. */
  known: (actionId: string) => { status: string; canUndo: boolean } | undefined;
  /** Its Undo was never answered, and the history has not been read since. */
  inDoubt: (actionId: string) => boolean;
  onSay: AssistantChat["say"];
  onStartOver: () => void;
};

/** The history is the truth once it has it, but it is read a moment later than the answer to an Apply or Undo. */
function phaseNow({ shown, phase }: ChatCardState, known: PanelProps["known"]): CardPhase {
  const status = shown.actionId && known(shown.actionId)?.status;
  if (phase === "undone" || status === "undone") return "undone";
  return status === "applied" ? "applied" : phase;
}

const STATUS: Record<CardPhase, CardStatus> = {
  ready: "pending", applying: "working", unconfirmed: "unconfirmed", checking: "working", stuck: "pending", applied: "applied", undone: "undone",
  skipped: "skipped", replaced: "replaced",
};

const isOpen = (phase: CardPhase) => !["applied", "undone", "skipped", "replaced"].includes(phase);

export function ChatPanel(props: PanelProps) {
  const { chat, mascot, hasForms, onSay, onStartOver } = props;
  const { exchanges, busy } = chat;
  const started = exchanges.length > 0;
  const [draft, setDraft] = useState("");
  const field = useRef<HTMLTextAreaElement>(null);
  const thread = useRef<HTMLDivElement>(null);
  const turns = useRef<HTMLDivElement>(null);

  function send() {
    const text = draft.trim();
    if (!text || busy) return;
    sentFrom.current = field.current!.getBoundingClientRect();
    setDraft("");
    onSay({ text }, text);
  }

  function startOver() {
    onStartOver();
    field.current?.focus();
  }

  // Words that were refused go back to the box, to be changed. They never reached the AI or the log.
  const last = exchanges.at(-1);
  const refused = last?.state === "failed" && !last.problem?.again && "text" in last.said ? last : null;
  const [handedBack, setHandedBack] = useState<string | null>(null);
  if (refused && handedBack !== refused.id) {
    setHandedBack(refused.id);
    if (!draft) setDraft(refused.words);
  }

  useAutoGrow(field, draft);
  const sentFrom = useChatThread({ thread, turns, field }, exchanges, exchanges.length);

  const sendOnEnter = (event: KeyboardEvent) => {
    // Enter also ends a word in some keyboards' own suggestions.
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    send();
  };

  return (
    <section className={styles.panel} aria-label="Onzio Assistant" data-started={started || undefined}>
      <div className={styles.header}>
        <h2>Onzio Assistant</h2>
        <button type="button" className={styles.startOver} inert={!started} data-shown={started || undefined} aria-disabled={busy} onClick={() => !busy && startOver()}>
          <RotateCcw aria-hidden />Start over
        </button>
      </div>

      {/* Reachable by keyboard, so that it can be scrolled. */}
      <div className={styles.thread} ref={thread} role="log" aria-label="Conversation" tabIndex={started ? 0 : -1}>
        <div className={styles.turns} ref={turns}>
          {exchanges.map((exchange, index) => (
            <Turn key={exchange.id} exchange={exchange} newest={index === exchanges.length - 1} askedTwice={isAsking(exchange) && isAsking(exchanges[index - 1])} {...props} />
          ))}
        </div>
      </div>

      <div className={styles.dock}>
        <div className={styles.home} inert={started}>
          <span className={styles.homeMascot} data-kind={mascot}><OnzioMascot kind={mascot} mood="idle" /></span>
          <p className={styles.greeting}>What do you want to change?</p>
          {!hasForms && <p className={styles.empty}>You have no sign-up forms yet. <Link href="/admin/signups/forms/new">Make one first</Link>.</p>}
        </div>
        {(hasForms || started) && (
          <form onSubmit={(event) => { event.preventDefault(); send(); }}>
            <div className={styles.composer}>
              <textarea
                ref={field}
                rows={1}
                value={draft}
                maxLength={MAX_LENGTH}
                placeholder="Tell Onzio what to change…"
                aria-label="Tell Onzio what to change"
                aria-describedby="assistant-hint"
                enterKeyHint="send"
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={sendOnEnter}
              />
              <button type="submit" className={styles.send} aria-label="Send" aria-disabled={busy || !draft.trim()}><ArrowUp aria-hidden strokeWidth={2.5} /></button>
            </div>
            <p id="assistant-hint" className={styles.hint}>Leave out families&rsquo; names and details. Nothing changes until you press Apply.</p>
          </form>
        )}
      </div>
    </section>
  );
}

const isAsking = (exchange: Exchange | undefined) => exchange?.reply?.kind === "question" || exchange?.reply?.kind === "unclear";

function moodOf({ state, reply, cards, next }: Exchange, known: PanelProps["known"], undo: AssistantUndo): MascotMood {
  const card = cards.at(-1);
  const phase = card && phaseNow(card, known);
  if (state === "thinking" || next === "loading" || phase === "applying" || phase === "checking" || undo.state?.phase === "busy") return "thinking";
  if (state === "failed" || next) return "unsure";
  if (!card) return reply?.kind === "nothing" ? "happy" : reply?.kind === "question" ? "nod" : "unsure";
  if (undoInDoubt(undo.state, card.shown.actionId) || card.undoRefused) return "unsure";
  if (phase === "applied") return "happy";
  if (phase === "undone" || phase === "skipped") return "nod";
  return phase === "ready" && card.shown.actionId && !card.note ? "idle" : "unsure";
}

/** The words fade in one by one. A screen reader gets the sentence. */
function Words({ text }: { text: string }) {
  return (
    <p className={styles.reply}>
      <span className="sr-only">{text}</span>
      <span aria-hidden style={{ "--per": `${WORD_MS}ms` } as CSSProperties}>
        {text.split(" ").map((word, index) => <span key={index}>{index > 0 && " "}<span className={styles.word} style={{ "--i": index } as CSSProperties}>{word}</span></span>)}
      </span>
    </p>
  );
}

const Thinking = ({ children }: { children: ReactNode }) => <p className={styles.thinking}><span className={styles.shimmer}>{children}</span></p>;

function Turn({ exchange, newest, askedTwice, ...props }: PanelProps & { exchange: Exchange; newest: boolean; askedTwice: boolean }) {
  const { chat, undo, mascot, known, onSay } = props;
  const { id, words, state, reply, problem, cards, toCome, next, notDone } = exchange;
  const openCard = cards.some((card) => isOpen(phaseNow(card, known)));
  // One thing it can't do is the whole answer, so its sentence leads. Otherwise each has a line of its own.
  const only = reply && !reply.text && reply.already.length === 0 && reply.cannot.length === 1 ? reply.cannot[0] : null;
  const lead = problem?.text ?? (only ? only.text : reply?.text || "I can't do these.");
  const total = cards.length + toCome.length + Math.max(0, notDone.length - 1);
  return (
    <article className={styles.turn} aria-label={`You asked: ${words}`}>
      <p className={styles.user}>{words}</p>
      <div className={styles.line}>
        <span className={styles.lineMascot}>{newest && <OnzioMascot kind={mascot} mood={moodOf(exchange, known, undo)} />}</span>
        {state === "thinking" ? <Thinking>Thinking</Thinking> : <Words text={lead} />}
      </div>

      {problem && newest && (problem.again || problem.builder) && (
        <div className={styles.answers}>
          {problem.again && <button type="button" className={styles.ghost} onClick={() => chat.sayAgain(id)}>Send again</button>}
          {problem.builder && <Link className={styles.ghost} href={BUILDER.href}>{BUILDER.label}</Link>}
        </div>
      )}

      {reply && reply.already.length > 0 && <ul className={styles.also}>{reply.already.map((text) => <li key={text}>{text}</li>)}</ul>}
      {only?.link && <div className={styles.answers}><Link className={styles.ghost} href={only.link.href}>{only.link.label}</Link></div>}
      {reply && !only && reply.cannot.length > 0 && (
        <ul className={styles.also}>
          {reply.cannot.map(({ text, part, link }, index) => (
            <li key={index}>{part && <b>{part}: </b>}{text}{link && <> <Link href={link.href}>{link.label}</Link>.</>}</li>
          ))}
        </ul>
      )}
      {reply && reply.options.length > 0 && (
        <div className={styles.answers} role="group" aria-label="Answers">
          {reply.options.map(({ picked, label, detail, status }, index) => (
            <button key={index} type="button" className={styles.answer} disabled={!newest} aria-disabled={chat.busy} onClick={() => !chat.busy && onSay({ picked }, label)}>
              <b>{label}</b>
              {(detail || status) && <small>{[detail, status && AVAILABILITY_LABELS[status]].filter(Boolean).join(" · ")}</small>}
            </button>
          ))}
          {reply.more > 0 && <p className={styles.small}>And {reply.more} more. You can type the name.</p>}
        </div>
      )}
      {askedTwice && newest && <p className={styles.small}>Not getting anywhere? <Link href={BUILDER.href}>{BUILDER.label}</Link>.</p>}

      {cards.map((card, index) => (
        <ChatCard key={index} id={id} index={index} card={card} total={total} more={toCome.length} {...props} />
      ))}

      {next === "loading" && <Thinking>Getting the next one ready</Thinking>}
      {next !== "loading" && toCome.length > 0 && !openCard && (
        <div className={styles.answers}>
          {next && <p role="alert" className={styles.problem}>{next.problem}</p>}
          <button type="button" className={styles.ghost} aria-disabled={chat.busy} onClick={() => !chat.busy && void chat.showNext(id)}>{next ? "Try again" : "Show the next one"}</button>
        </div>
      )}
      {notDone.length > 1 && (
        <div className={styles.also} role="status">
          <b>Not done</b>
          <ul>{notDone.map(({ title, text }, index) => <li key={index}>{[title, text.join(", ")].filter(Boolean).join(": ")}</li>)}</ul>
        </div>
      )}
    </article>
  );
}

function ChatCard({ id, index, card, total, more, chat, undo, known, inDoubt }: PanelProps & { id: string; index: number; card: ChatCardState; total: number; more: number }) {
  const { shown, note } = card;
  const { actionId } = shown;
  const phase = phaseNow(card, known);
  const doubt = undoInDoubt(undo.state, actionId) ?? (actionId && inDoubt(actionId) ? "unconfirmed" : null);
  const status: CardStatus = doubt ?? (phase === "ready" && !actionId ? "blocked" : STATUS[phase]);
  const frame = useRef<HTMLDivElement>(null);
  const open = isOpen(phase);
  // The button that was pressed is gone. The keyboard stays at this card, not at the top of the page.
  useFocusWhenClosed(frame, open);

  const foot = <CardFoot id={id} index={index} phase={phase} card={card} more={more} chat={chat} undo={undo} canUndo={known(actionId ?? "")?.canUndo ?? true} doubt={doubt !== null} />;
  return (
    <div className={styles.cardSlot} ref={frame} tabIndex={-1}>
      {index > 0 && <p className={styles.small}>{index + 1} of {total}.</p>}
      {shown.dropped.length > 0 && !note && <p className={styles.notice}>{shown.dropped.join(" ")}</p>}
      {note && open && <p role="alert" className={styles.notice}>{note}</p>}
      {shown.card
        ? <ChangeCard card={shown.card} status={status}>{foot}</ChangeCard>
        : (
          <section className={styles.card} aria-label={`Change to ${shown.title}`} data-assistant-card={status}>
            <p><b>{shown.title}</b></p>
            {!note && <p>{shown.reason}</p>}
            {foot}
          </section>
        )}
    </div>
  );
}

const OVER: Partial<Record<CardPhase, string>> = {
  undone: "This change was undone.", skipped: "Okay, nothing was changed.", replaced: "Your next message took this one's place.",
};

function CardFoot({ id, index, phase, card, more, chat, undo, canUndo, doubt }: Pick<PanelProps, "chat" | "undo"> & {
  id: string; index: number; phase: CardPhase; card: ChatCardState; more: number; canUndo: boolean; doubt: boolean;
}) {
  const { shown: { actionId, card: changes }, undoRefused } = card;
  const open = isOpen(phase);
  const canApply = actionId !== null && phase !== "stuck";
  const working = phase === "applying" || phase === "checking";
  const unsure = phase === "unconfirmed" || phase === "checking";
  const held = chat.busy;
  const undoState = undo.state?.actionId === actionId && undo.state?.phase !== "confirm" ? undo.state : null;
  const undoUnsure = doubt && undoState?.phase !== "busy";
  const count = changes?.rows.length ?? 0;
  const press = (run: () => void) => () => !held && run();
  if (open && !canApply && more === 0) return null;
  return (
    <div className={styles.cardFoot} data-over={!open || undefined}>
      {/* Both stay in place, so that one fades into the other. */}
      <div className={styles.done} role="status" inert={open}>
        {phase === "applied" && !undoState && !undoUnsure && <><GreenCheck /><span>Applied {count} {count === 1 ? "change" : "changes"}</span></>}
        {undoState ? <span>{undoState.message}</span> : undoUnsure ? <span>We couldn&rsquo;t confirm the undo. Check again.</span> : OVER[phase] && <span>{OVER[phase]}</span>}
        {phase === "applied" && actionId && !undoRefused && (canUndo || undoUnsure) && (
          <button type="button" className={styles.undo} aria-disabled={undo.state?.phase === "busy"} onClick={() => undo.state?.phase !== "busy" && void undo.undo(actionId, undoState?.phase === "unconfirmed" && undoState.confirmed)}>
            {undoUnsure ? "Check again" : "Undo"}
          </button>
        )}
      </div>
      {open && (
        <div className={styles.buttons}>
          {more > 0 && !unsure && <button type="button" className={styles.ghost} aria-disabled={held} onClick={press(() => chat.stop(id, index))}>Stop here</button>}
          {!unsure && <button type="button" className={canApply ? styles.ghost : styles.go} aria-disabled={held} onClick={press(() => chat.skip(id, index))}>{more > 0 ? "Skip" : "Cancel"}</button>}
          {canApply && (
            <button type="button" className={styles.go} aria-disabled={held} onClick={press(() => void chat.apply(id, index))}>
              {!unsure && !working && <Check aria-hidden />}
              {phase === "checking" ? "Checking…" : working ? "Applying…" : unsure ? "Check again" : `Apply ${count === 1 ? "change" : `${count} changes`}`}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
