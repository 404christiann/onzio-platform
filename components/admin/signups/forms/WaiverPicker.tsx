"use client";

import { moveItem, type WaiverOption } from "@/lib/signups/forms-schema";

import { BuilderSection, CheckboxRow, ICON_BUTTON_CLASS, Pill } from "./builder-ui";

/**
 * Links the club's waivers to this form, in signing order. Read only for the waivers themselves:
 * they are written and published separately, so this only picks and orders them.
 */
export function WaiverPicker({
  waivers,
  selectedIds,
  disabled,
  onChange,
}: {
  waivers: readonly WaiverOption[];
  selectedIds: readonly string[];
  disabled: boolean;
  onChange: (ids: string[]) => void;
}) {
  const byId = new Map(waivers.map((waiver) => [waiver.id, waiver]));
  const linked = selectedIds.map((id) => ({ id, waiver: byId.get(id) ?? null }));
  const available = waivers.filter((waiver) => !waiver.archived && !selectedIds.includes(waiver.id));

  return (
    <BuilderSection
      title="Waivers"
      description="Families sign linked waivers when they sign up. Waivers are written and published separately."
    >
      {linked.length > 0 && (
        <ol className="divide-y divide-border rounded-xl border border-border">
          {linked.map(({ id, waiver }, index) => (
            <li key={id} className="flex flex-wrap items-center gap-2 px-4 py-2">
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-medium text-foreground">{waiver?.title ?? "Unavailable waiver"}</span>
                <span className="mt-1 flex flex-wrap gap-2">
                  {!waiver || waiver.archived ? (
                    <Pill tone="warning">Archived — remove before publishing form</Pill>
                  ) : waiver.published ? (
                    <Pill tone="success">Published</Pill>
                  ) : (
                    <Pill tone="warning">Unpublished draft — publish before publishing form</Pill>
                  )}
                </span>
              </span>
              <button type="button" className={ICON_BUTTON_CLASS} aria-label={`Move ${waiver?.title ?? "waiver"} up`} disabled={disabled || index === 0} onClick={() => onChange(moveItem(selectedIds, index, -1))}>
                ↑
              </button>
              <button type="button" className={ICON_BUTTON_CLASS} aria-label={`Move ${waiver?.title ?? "waiver"} down`} disabled={disabled || index === linked.length - 1} onClick={() => onChange(moveItem(selectedIds, index, 1))}>
                ↓
              </button>
              <button type="button" className={ICON_BUTTON_CLASS} aria-label={`Unlink ${waiver?.title ?? "waiver"}`} disabled={disabled} onClick={() => onChange(selectedIds.filter((candidate) => candidate !== id))}>
                ✕
              </button>
            </li>
          ))}
        </ol>
      )}
      {available.length > 0 ? (
        <div className="flex flex-col">
          {available.map((waiver) => (
            <CheckboxRow
              key={waiver.id}
              checked={false}
              disabled={disabled}
              onChange={() => onChange([...selectedIds, waiver.id])}
              label={
                <span className="flex flex-wrap items-center gap-2">
                  {waiver.title}
                  {waiver.published ? <Pill tone="success">Published</Pill> : <Pill tone="warning">Unpublished draft</Pill>}
                </span>
              }
            />
          ))}
        </div>
      ) : (
        linked.length === 0 && <p className="text-sm text-muted-foreground">This club has no waivers yet.</p>
      )}
    </BuilderSection>
  );
}
