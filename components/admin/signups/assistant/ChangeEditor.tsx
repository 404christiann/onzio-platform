"use client";

import { useId, useState, type FormEvent, type ReactNode } from "react";

import { ADMIN_INPUT_CLASS, ADMIN_LABEL_CLASS } from "@/components/admin/form-styles";
import { CheckboxRow } from "@/components/admin/signups/forms/builder-ui";
import {
  MAX_PENDING,
  mergedList,
  openPrices,
  openQuestions,
  sameList,
  subjectOf,
  type PendingItem,
  type PickerForm,
  type SettingChoice,
} from "@/lib/assistant/picker";
import { formDateFromInstant, isFormDate, timeZoneLabel } from "@/lib/signups/form-dates";
import {
  FIELD_TYPE_LABELS,
  FIELD_TYPES,
  FORM_LIMITS,
  formatCents,
  isMethodAllowedOnForm,
  PARTICIPANT_SCOPE_LABELS,
  PARTICIPANT_SCOPES,
  parseDollarsToCents,
  SLUG_PATTERN,
  type FieldType,
  type ParticipantScope,
} from "@/lib/signups/forms-schema";

import styles from "./assistant.module.css";

// One small form per change. Each starts from what the form has now, or from what staff already picked for this card,
// and turns what they enter into one picked change, or a plain sentence about what is missing.

/** What `make` gives when staff entered what the form has already. An earlier pick about the same thing then goes away. */
const SAME = null;
const SAME_TEXT = "That's what the form has already. Change something first.";

type EditorProps = {
  data: PickerForm;
  pending: readonly PendingItem[];
  busy: boolean;
  error: string | null;
  onPick: (item: PendingItem, next: "card" | "more") => void;
  /** Staff put the setting back to what the form has: drop what they picked for it before. */
  onPutBack: (subject: string, next: "card" | "more") => void;
  onBack: () => void;
};
/**
 * The frame around one editor's fields. `make` gives the picked change, SAME, or what is wrong. `about` is what the
 * change is about (picker.ts, subjectOf); something new has none.
 */
type FrameProps = Omit<EditorProps, "data"> & { about?: string; make: () => PendingItem | string | typeof SAME; children: ReactNode };

function Frame({ about, pending, busy, error, make, onPick, onPutBack, onBack, children }: FrameProps) {
  const [problem, setProblem] = useState<string | null>(null);
  function submit(next: "card" | "more") {
    if (busy) return;
    const made = make();
    const before = made === SAME && pending.some((item) => subjectOf(item) === about);
    setProblem(made === SAME && !before ? SAME_TEXT : typeof made === "string" ? made : null);
    if (before && about) onPutBack(about, next);
    else if (made !== SAME && typeof made !== "string") onPick(made, next);
  }
  const message = problem ?? error;
  return (
    <form
      noValidate
      className={styles.editor}
      onSubmit={(event: FormEvent) => {
        event.preventDefault();
        submit("card");
      }}
    >
      {children}
      {message && <p role="alert" className={styles.problem}>{message}</p>}
      <div className={styles.buttons}>
        <button type="button" className={styles.ghost} onClick={onBack}>Back</button>
        {pending.length < MAX_PENDING - 1 && (
          <button type="button" className={styles.ghost} aria-disabled={busy} onClick={() => submit("more")}>Add another change</button>
        )}
        <button type="submit" className={styles.go} aria-disabled={busy}>{busy ? "Working it out…" : "Show me the change"}</button>
      </div>
    </form>
  );
}

function Labeled({ label, help, children }: { label: string; help?: string; children: (id: string, helpId?: string) => ReactNode }) {
  const id = useId();
  return (
    <div>
      <label htmlFor={id} className={ADMIN_LABEL_CLASS}>{label}</label>
      {children(id, help ? `${id}-help` : undefined)}
      {help && <p id={`${id}-help`} className={styles.help}>{help}</p>}
    </div>
  );
}

function TextInput({ label, help, value, onChange, max, inputMode, placeholder }: {
  label: string;
  help?: string;
  value: string;
  onChange: (value: string) => void;
  max?: number;
  inputMode?: "decimal" | "numeric";
  placeholder?: string;
}) {
  return (
    <Labeled label={label} help={help}>
      {(id, helpId) => (
        <input id={id} aria-describedby={helpId} className={ADMIN_INPUT_CLASS} autoComplete="off" value={value} maxLength={max}
          inputMode={inputMode} placeholder={placeholder} onChange={(event) => onChange(event.target.value)} />
      )}
    </Labeled>
  );
}

function Select<Value extends string>({ label, value, options, onChange }: {
  label: string;
  value: Value;
  options: readonly { value: Value; label: string }[];
  onChange: (value: Value) => void;
}) {
  return (
    <Labeled label={label}>
      {(id) => (
        <select id={id} className={ADMIN_INPUT_CLASS} value={value} onChange={(event) => onChange(event.target.value as Value)}>
          {options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
        </select>
      )}
    </Labeled>
  );
}

/** What staff already picked for this card about the same thing. */
function picked<Field extends PendingItem["field"]>(
  pending: readonly PendingItem[],
  field: Field,
  matches: (item: Extract<PendingItem, { field: Field }>) => boolean = () => true,
) {
  return pending.find((item): item is Extract<PendingItem, { field: Field }> =>
    item.field === field && matches(item as Extract<PendingItem, { field: Field }>));
}

function TitleEditor({ data, ...frame }: EditorProps) {
  const now = data.form.draft.title;
  const [value, setValue] = useState(picked(frame.pending, "title")?.value ?? now);
  const make = () => {
    const title = value.trim();
    if (!title) return "Type a title.";
    return title === now ? SAME : { field: "title" as const, value: title };
  };
  return <Frame {...frame} about="title" make={make}><TextInput label="New title" value={value} onChange={setValue} max={FORM_LIMITS.title} /></Frame>;
}

function LinkEditor({ data, ...frame }: EditorProps) {
  const now = data.form.draft.slug;
  const [value, setValue] = useState(picked(frame.pending, "slug")?.value ?? now);
  const make = () => {
    const slug = value.trim();
    if (!SLUG_PATTERN.test(slug)) return "Use lowercase letters, numbers and single hyphens, like spring-tryouts.";
    return slug === now ? SAME : { field: "slug" as const, value: slug };
  };
  return (
    <Frame {...frame} about="slug" make={make}>
      <TextInput label="New link" help={`Families will open /signup/${value.trim() || "…"}. The old link stops working.`} value={value} onChange={setValue} max={FORM_LIMITS.slug} />
    </Frame>
  );
}

function SpotsEditor({ data, ...frame }: EditorProps) {
  const now = data.form.draft.capacity;
  const before = picked(frame.pending, "capacity");
  const start = before ? before.value : now;
  const [value, setValue] = useState(start === null ? "" : String(start));
  const [unlimited, setUnlimited] = useState(before?.value === null);
  const make = () => {
    const capacity = unlimited ? null : Number(value.trim());
    if (capacity !== null && (!/^\d+$/.test(value.trim()) || capacity < 1 || capacity > FORM_LIMITS.maxCapacity)) {
      return "Type a whole number of spots, 1 or more, or choose no limit.";
    }
    return capacity === now ? SAME : { field: "capacity" as const, value: capacity };
  };
  return (
    <Frame {...frame} about="capacity" make={make}>
      {!unlimited && <TextInput label="Spots" value={value} onChange={setValue} inputMode="numeric" />}
      <CheckboxRow checked={unlimited} onChange={setUnlimited} label="No limit" />
    </Frame>
  );
}

function DateEditor({ data, edge, ...frame }: EditorProps & { edge: "open" | "close" }) {
  const field = edge === "open" ? "openDate" as const : "closeDate" as const;
  const stored = edge === "open" ? data.form.opensAt : data.form.closesAt;
  const now = stored && formDateFromInstant(stored, edge, data.timeZone);
  const before = picked(frame.pending, field);
  const [value, setValue] = useState((before ? before.value : now) ?? "");
  const [none, setNone] = useState(before?.value === null);
  const make = () => {
    if (!none && !isFormDate(value)) return "Pick a day.";
    const date = none ? null : value;
    // A stored moment that is not a whole day still differs from "no date".
    return (date === null ? stored === null : date === now) ? SAME : { field, value: date };
  };
  return (
    <Frame {...frame} about={field} make={make}>
      {!none && (
        <Labeled
          label={edge === "open" ? "First day to sign up" : "Last day to sign up"}
          help={`${edge === "open" ? "Sign-ups start at the beginning of this day" : "Families can sign up until the end of this day"}, ${timeZoneLabel(data.timeZone)}.`}
        >
          {(id, helpId) => (
            <input id={id} type="date" min="2000-01-01" max="2099-12-31" aria-describedby={helpId} className={ADMIN_INPUT_CLASS}
              value={value} onChange={(event) => setValue(event.target.value)} />
          )}
        </Labeled>
      )}
      <CheckboxRow checked={none} onChange={setNone} label={edge === "open" ? "No first day: open as soon as the form is open" : "No last day"} />
    </Frame>
  );
}

const readAmount = (text: string): number | string => {
  const cents = parseDollarsToCents(text);
  return cents === null || cents < FORM_LIMITS.minAmountCents || cents > FORM_LIMITS.maxAmountCents
    ? "Type an amount in dollars, like 25 or 25.50."
    : cents;
};
const dollars = (cents: number) => (cents / 100).toFixed(2);

function PriceAddEditor({ data: _data, ...frame }: EditorProps) {
  const [label, setLabel] = useState("");
  const [amount, setAmount] = useState("");
  const make = () => {
    const cents = readAmount(amount);
    if (!label.trim()) return "Give the price a name.";
    return typeof cents === "string" ? cents : { field: "price.add" as const, label: label.trim(), amountCents: cents };
  };
  return (
    <Frame {...frame} make={make}>
      <TextInput label="Price name" placeholder="Early bird" value={label} onChange={setLabel} max={FORM_LIMITS.label} />
      <TextInput label="Amount in dollars" placeholder="25.00" value={amount} onChange={setAmount} inputMode="decimal" />
    </Frame>
  );
}

function PriceFields({ data, priceId, onPrice, ...frame }: EditorProps & { priceId: string; onPrice: (id: string) => void }) {
  const prices = openPrices(data, frame.pending);
  const now = prices.find((price) => price.id === priceId)!;
  const before = picked(frame.pending, "price.update", (item) => item.priceId === priceId);
  const [label, setLabel] = useState(before?.label ?? now.label);
  const [amount, setAmount] = useState(dollars(before?.amountCents ?? now.amount_cents));
  const [active, setActive] = useState(before?.active ?? now.active);
  const make = () => {
    const cents = readAmount(amount);
    if (!label.trim()) return "Give the price a name.";
    if (typeof cents === "string") return cents;
    const changed = {
      ...(label.trim() === now.label ? {} : { label: label.trim() }),
      ...(cents === now.amount_cents ? {} : { amountCents: cents }),
      ...(active === now.active ? {} : { active }),
    };
    return Object.keys(changed).length === 0 ? SAME : { field: "price.update" as const, priceId, ...changed };
  };
  return (
    <Frame {...frame} about={`price:${priceId}`} make={make}>
      <PriceSelect prices={prices} value={priceId} onChange={onPrice} />
      <TextInput label="Price name" value={label} onChange={setLabel} max={FORM_LIMITS.label} />
      <TextInput label="Amount in dollars" value={amount} onChange={setAmount} inputMode="decimal" />
      <CheckboxRow checked={active} onChange={setActive} label="Turned on" description="Families can pick this price." />
    </Frame>
  );
}

const PriceSelect = ({ prices, value, onChange }: { prices: ReturnType<typeof openPrices>; value: string; onChange: (id: string) => void }) => (
  <Select label="Which price" value={value} onChange={onChange}
    options={prices.map((price) => ({ value: price.id!, label: `${price.label}, ${formatCents(price.amount_cents)}${price.active ? "" : " (turned off)"}` }))} />
);

function PriceUpdateEditor(props: EditorProps) {
  const [priceId, setPriceId] = useState(openPrices(props.data, props.pending)[0].id!);
  return <PriceFields key={priceId} {...props} priceId={priceId} onPrice={setPriceId} />;
}

function PriceRemoveEditor({ data, ...frame }: EditorProps) {
  const prices = openPrices(data, frame.pending);
  const [priceId, setPriceId] = useState(prices[0].id!);
  return (
    <Frame {...frame} make={() => ({ field: "price.remove", priceId })}>
      <PriceSelect prices={prices} value={priceId} onChange={setPriceId} />
    </Frame>
  );
}

/** The choices of a dropdown, one a line, or what is wrong with them. */
function readOptions(text: string): string[] | string {
  const options = text.split("\n").map((line) => line.trim()).filter(Boolean);
  if (options.length === 0) return "Type at least one choice.";
  if (options.length > FORM_LIMITS.options) return `A dropdown takes up to ${FORM_LIMITS.options} choices.`;
  if (options.some((option) => option.length > FORM_LIMITS.option)) return `Keep each choice under ${FORM_LIMITS.option} characters.`;
  return new Set(options).size === options.length ? options : "Two choices are the same. Make each one different.";
}

const OptionsInput = ({ value, onChange }: { value: string; onChange: (value: string) => void }) => (
  <Labeled label="Choices" help="One on each line.">
    {(id, helpId) => <textarea id={id} rows={4} aria-describedby={helpId} className={ADMIN_INPUT_CLASS} value={value} onChange={(event) => onChange(event.target.value)} />}
  </Labeled>
);
const ScopeSelect = ({ value, onChange }: { value: ParticipantScope; onChange: (value: ParticipantScope) => void }) => (
  <Select label="Who answers it" value={value} onChange={onChange}
    options={PARTICIPANT_SCOPES.map((scope) => ({ value: scope, label: PARTICIPANT_SCOPE_LABELS[scope] }))} />
);

function QuestionAddEditor({ data: _data, ...frame }: EditorProps) {
  const [label, setLabel] = useState("");
  const [type, setType] = useState<FieldType>("short_text");
  const [options, setOptions] = useState("");
  const [required, setRequired] = useState(false);
  const [scope, setScope] = useState<ParticipantScope>("all");
  const make = () => {
    if (!label.trim()) return "Type the question.";
    const question = { field: "question.add" as const, label: label.trim(), type, required, scope };
    if (type !== "dropdown") return question;
    const choices = readOptions(options);
    return typeof choices === "string" ? choices : { ...question, options: choices };
  };
  return (
    <Frame {...frame} make={make}>
      <TextInput label="Question" placeholder="Shirt size" value={label} onChange={setLabel} max={FORM_LIMITS.label} />
      <Select label="Kind of answer" value={type} onChange={setType}
        options={FIELD_TYPES.map((value) => ({ value, label: FIELD_TYPE_LABELS[value] }))} />
      {type === "dropdown" && <OptionsInput value={options} onChange={setOptions} />}
      <ScopeSelect value={scope} onChange={setScope} />
      <CheckboxRow checked={required} onChange={setRequired} label="Families must answer it" />
    </Frame>
  );
}

const QuestionSelect = ({ questions, value, onChange }: { questions: ReturnType<typeof openQuestions>; value: string; onChange: (key: string) => void }) => (
  <Select label="Which question" value={value} onChange={onChange} options={questions.map((field) => ({ value: field.field_key, label: field.label }))} />
);

function QuestionFields({ data, questionKey, onQuestion, ...frame }: EditorProps & { questionKey: string; onQuestion: (key: string) => void }) {
  const questions = openQuestions(data, frame.pending);
  const now = questions.find((field) => field.field_key === questionKey)!;
  const before = picked(frame.pending, "question.update", (item) => item.key === questionKey);
  const [label, setLabel] = useState(before?.label ?? now.label);
  // Choices typed against an older list are not brought back: they would drop what someone else added since.
  const typed = before?.optionsSeen && sameList(before.optionsSeen, now.options) ? before.options : undefined;
  const [options, setOptions] = useState((typed ?? now.options).join("\n"));
  const [required, setRequired] = useState(before?.required ?? now.required);
  const [scope, setScope] = useState(before?.scope ?? now.participant_scope);
  const make = () => {
    if (!label.trim()) return "Type the question.";
    const choices = now.field_type === "dropdown" ? readOptions(options) : now.options;
    if (typeof choices === "string") return choices;
    const changed = {
      ...(label.trim() === now.label ? {} : { label: label.trim() }),
      ...(choices.join("\n") === now.options.join("\n") ? {} : { options: choices, optionsSeen: now.options }),
      ...(required === now.required ? {} : { required }),
      ...(scope === now.participant_scope ? {} : { scope }),
    };
    return Object.keys(changed).length === 0 ? SAME : { field: "question.update" as const, key: questionKey, ...changed };
  };
  return (
    <Frame {...frame} about={`question:${questionKey}`} make={make}>
      <QuestionSelect questions={questions} value={questionKey} onChange={onQuestion} />
      <TextInput label="Question" value={label} onChange={setLabel} max={FORM_LIMITS.label} />
      {now.field_type === "dropdown" && <OptionsInput value={options} onChange={setOptions} />}
      {now.is_core ? (
        <p className={styles.help}>Every form needs this question, so only its wording can change.</p>
      ) : (
        <>
          <ScopeSelect value={scope} onChange={setScope} />
          <CheckboxRow checked={required} onChange={setRequired} label="Families must answer it" />
        </>
      )}
    </Frame>
  );
}

function QuestionUpdateEditor(props: EditorProps) {
  const [key, setKey] = useState(openQuestions(props.data, props.pending)[0].field_key);
  return <QuestionFields key={key} {...props} questionKey={key} onQuestion={setKey} />;
}

function QuestionRemoveEditor({ data, ...frame }: EditorProps) {
  const questions = openQuestions(data, frame.pending).filter((field) => !field.is_core);
  const [key, setKey] = useState(questions[0].field_key);
  return (
    <Frame {...frame} make={() => ({ field: "question.remove", key })}>
      <QuestionSelect questions={questions} value={key} onChange={setKey} />
    </Frame>
  );
}

const TOP = "";

function QuestionMoveEditor({ data, ...frame }: EditorProps) {
  const questions = openQuestions(data, frame.pending);
  const [key, setKey] = useState(questions[0].field_key);
  const [after, setAfter] = useState(TOP);
  const others = questions.filter((field) => field.field_key !== key);
  // The question picked to move may be the one it was going after.
  const place = others.some((field) => field.field_key === after) ? after : TOP;
  const make = () => {
    const index = questions.findIndex((field) => field.field_key === key);
    const above = index > 0 ? questions[index - 1].field_key : TOP;
    const untouched = !frame.pending.some((item) => item.field === "question.move" && item.key !== key);
    return untouched && place === above ? SAME : { field: "question.move" as const, key, after: place === TOP ? null : place };
  };
  return (
    <Frame {...frame} about={`move:${key}`} make={make}>
      <QuestionSelect questions={questions} value={key} onChange={setKey} />
      <Select label="Where it goes" value={place} onChange={setAfter}
        options={[{ value: TOP, label: "At the top" }, ...others.map((field) => ({ value: field.field_key, label: `After: ${field.label}` }))]} />
    </Frame>
  );
}

/** What staff ticked and unticked, next to what the form had when they looked. */
function ticks<Field extends "waivers" | "paymentMethods">(field: Field, now: readonly string[], ids: readonly string[]) {
  const add = ids.filter((id) => !now.includes(id));
  const remove = now.filter((id) => !ids.includes(id));
  return add.length + remove.length === 0 ? SAME : { field, add, remove };
}
const NO_TICKS = { add: [], remove: [] };
const toggled = (ids: readonly string[], id: string, on: boolean) => (on ? [...ids, id] : ids.filter((other) => other !== id));

function WaiversEditor({ data, ...frame }: EditorProps) {
  const now = data.form.draft.waiver_ids;
  const [ids, setIds] = useState<readonly string[]>(mergedList(now, picked(frame.pending, "waivers") ?? NO_TICKS));
  const shown = data.waivers.filter((waiver) => !waiver.archived || now.includes(waiver.id));
  const make = () => ticks("waivers", now, ids);
  return (
    <Frame {...frame} about="waivers" make={make}>
      <fieldset>
        <legend className={ADMIN_LABEL_CLASS}>Waivers families sign on this form</legend>
        {shown.map((waiver) => {
          const usable = waiver.published && !waiver.archived;
          return (
            <CheckboxRow key={waiver.id} label={waiver.title} checked={ids.includes(waiver.id)}
              disabled={!usable && !ids.includes(waiver.id)}
              description={waiver.archived ? "Archived" : waiver.published ? undefined : "Not published yet"}
              onChange={(on) => setIds(toggled(ids, waiver.id, on))} />
          );
        })}
      </fieldset>
    </Frame>
  );
}

function MethodsEditor({ data, ...frame }: EditorProps) {
  const now = data.form.draft.payment_method_ids ?? [];
  const [ids, setIds] = useState<readonly string[]>(mergedList(now, picked(frame.pending, "paymentMethods") ?? NO_TICKS));
  const spots = picked(frame.pending, "capacity");
  const form = { collect_payment: data.form.draft.collect_payment, capacity: spots ? spots.value : data.form.draft.capacity };
  const make = () => ticks("paymentMethods", now, ids);
  return (
    <Frame {...frame} about="paymentMethods" make={make}>
      <fieldset>
        <legend className={ADMIN_LABEL_CLASS}>How families can pay on this form</legend>
        {data.paymentMethods.map((method) => {
          const allowed = isMethodAllowedOnForm(method, form);
          return (
            <CheckboxRow key={method.id} label={method.label} checked={ids.includes(method.id)}
              disabled={(!method.enabled || !allowed) && !ids.includes(method.id)}
              description={!method.enabled ? "Turned off for the club" : allowed ? undefined : "Not on a paid form with a spot limit"}
              onChange={(on) => setIds(toggled(ids, method.id, on))} />
          );
        })}
      </fieldset>
    </Frame>
  );
}

const EDITORS: Record<SettingChoice, (props: EditorProps) => ReactNode> = {
  title: TitleEditor,
  slug: LinkEditor,
  capacity: SpotsEditor,
  openDate: (props) => <DateEditor {...props} edge="open" />,
  closeDate: (props) => <DateEditor {...props} edge="close" />,
  "price.add": PriceAddEditor,
  "price.update": PriceUpdateEditor,
  "price.remove": PriceRemoveEditor,
  "question.add": QuestionAddEditor,
  "question.update": QuestionUpdateEditor,
  "question.remove": QuestionRemoveEditor,
  "question.move": QuestionMoveEditor,
  waivers: WaiversEditor,
  paymentMethods: MethodsEditor,
};

export function ChangeEditor({ choice, ...props }: EditorProps & { choice: SettingChoice }) {
  const Editor = EDITORS[choice];
  return <Editor {...props} />;
}
