"use client";

import { ADMIN_INPUT_CLASS, ADMIN_LABEL_CLASS } from "@/components/admin/form-styles";
import { Button } from "@/components/ui/button";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import {
  FIELD_TYPE_LABELS,
  FIELD_TYPES,
  FORM_LIMITS,
  PARTICIPANT_SCOPE_LABELS,
  PARTICIPANT_SCOPES,
  fieldKeyFromLabel,
  moveItem,
  type FieldType,
  type FormFieldDraft,
  type ParticipantScope,
} from "@/lib/signups/forms-schema";

import { BuilderSection, CheckboxRow, ICON_BUTTON_CLASS, Pill } from "./builder-ui";

/**
 * The form's questions, in order. A question saved before keeps its answer key (existing answers
 * are stored under it); a question added in this draft takes its key from its label.
 */
export function FieldsEditor({
  fields,
  savedKeys,
  disabled,
  onChange,
}: {
  fields: readonly FormFieldDraft[];
  savedKeys: readonly string[];
  disabled: boolean;
  onChange: (fields: FormFieldDraft[]) => void;
}) {
  function updateField(index: number, patch: Partial<FormFieldDraft>) {
    onChange(
      fields.map((field, position) => {
        if (position !== index) return field;
        const next = { ...field, ...patch };
        if (patch.label !== undefined && !savedKeys.includes(field.field_key)) {
          const others = fields.filter((_, other) => other !== index).map((candidate) => candidate.field_key);
          next.field_key = fieldKeyFromLabel(patch.label || "question", [...others, ...savedKeys.filter((key) => key !== field.field_key)]);
        }
        return next;
      }),
    );
  }

  function addField() {
    const taken = [...fields.map((field) => field.field_key), ...savedKeys];
    onChange([
      ...fields,
      {
        field_key: fieldKeyFromLabel("question", taken),
        label: "",
        field_type: "short_text",
        options: [],
        required: false,
        is_core: false,
        participant_scope: "all",
      },
    ]);
  }

  return (
    <BuilderSection
      title="Questions"
      description="What families answer when they sign up, in the order they see them."
      actions={
        <Button type="button" variant="outline" className="min-h-11" disabled={disabled || fields.length >= FORM_LIMITS.fields} onClick={addField}>
          Add question
        </Button>
      }
    >
      {fields.length === 0 && <p className="text-sm text-muted-foreground">No questions yet. Add at least one before publishing.</p>}
      <ol className="flex flex-col gap-3">
        {fields.map((field, index) => (
          // Index keys: a new question's key follows its label, so keying on it would remount the row per keystroke.
          <li key={index} className="rounded-xl border border-border p-4" data-signups-field={field.field_key}>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-semibold text-muted-foreground">Question {index + 1}</span>
              {field.is_core && <Pill tone="info">Core</Pill>}
              <span className="ml-auto flex gap-2">
                <button type="button" className={ICON_BUTTON_CLASS} aria-label={`Move question ${index + 1} up`} disabled={disabled || index === 0} onClick={() => onChange(moveItem(fields, index, -1))}>
                  ↑
                </button>
                <button type="button" className={ICON_BUTTON_CLASS} aria-label={`Move question ${index + 1} down`} disabled={disabled || index === fields.length - 1} onClick={() => onChange(moveItem(fields, index, 1))}>
                  ↓
                </button>
                <button type="button" className={ICON_BUTTON_CLASS} aria-label={`Remove question ${index + 1}`} disabled={disabled} onClick={() => onChange(fields.filter((_, position) => position !== index))}>
                  ✕
                </button>
              </span>
            </div>
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              <label className="sm:col-span-2">
                <span className={ADMIN_LABEL_CLASS}>Question</span>
                <input
                  className={ADMIN_INPUT_CLASS}
                  value={field.label}
                  maxLength={FORM_LIMITS.label}
                  disabled={disabled}
                  placeholder="For example: Date of birth"
                  onChange={(event) => updateField(index, { label: event.target.value })}
                />
                <span className="mt-1 block text-xs text-muted-foreground">Answer key: {field.field_key}</span>
              </label>
              <label>
                <span className={ADMIN_LABEL_CLASS}>Answer type</span>
                <NativeSelect
                  className="min-h-11"
                  value={field.field_type}
                  disabled={disabled}
                  onChange={(event) => updateField(index, { field_type: event.target.value as FieldType })}
                >
                  {FIELD_TYPES.map((type) => (
                    <NativeSelectOption key={type} value={type}>{FIELD_TYPE_LABELS[type]}</NativeSelectOption>
                  ))}
                </NativeSelect>
              </label>
              <label>
                <span className={ADMIN_LABEL_CLASS}>Who answers</span>
                <NativeSelect
                  className="min-h-11"
                  value={field.participant_scope}
                  disabled={disabled}
                  onChange={(event) => updateField(index, { participant_scope: event.target.value as ParticipantScope })}
                >
                  {PARTICIPANT_SCOPES.map((scope) => (
                    <NativeSelectOption key={scope} value={scope}>{PARTICIPANT_SCOPE_LABELS[scope]}</NativeSelectOption>
                  ))}
                </NativeSelect>
              </label>
              {field.field_type === "dropdown" && (
                <label className="sm:col-span-2">
                  <span className={ADMIN_LABEL_CLASS}>Choices (one per line)</span>
                  <textarea
                    className={`${ADMIN_INPUT_CLASS} min-h-24`}
                    value={field.options.join("\n")}
                    disabled={disabled}
                    onChange={(event) => updateField(index, { options: event.target.value.split("\n") })}
                  />
                </label>
              )}
              <div className="sm:col-span-2">
                <CheckboxRow
                  checked={field.required}
                  disabled={disabled}
                  label="Required"
                  onChange={(required) => updateField(index, { required })}
                />
              </div>
            </div>
          </li>
        ))}
      </ol>
    </BuilderSection>
  );
}
