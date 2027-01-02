"use client";

import { Search } from "lucide-react";
import { useId, useState, type KeyboardEvent, type ReactNode } from "react";

import { searchOptions } from "@/lib/assistant/picker";

import styles from "./assistant.module.css";

export type PickerOption<Id extends string> = {
  id: Id;
  label: string;
  keywords?: string;
  aside?: ReactNode;
  /** Why it can't be picked now, said under its label. */
  unavailable?: string;
};

/**
 * A search box over a list that is always in view: type to narrow it, arrow keys and Enter to pick, or tap. What is
 * typed only filters the list here in the browser. It is never sent or stored.
 */
export function OptionPicker<Id extends string>({
  label,
  placeholder,
  options,
  disabled,
  onPick,
}: {
  label: string;
  placeholder: string;
  options: readonly PickerOption<Id>[];
  disabled: boolean;
  onPick: (id: Id) => void;
}) {
  const id = useId();
  const [search, setSearch] = useState("");
  const [active, setActive] = useState(0);
  const found = searchOptions(options, search);
  const current = Math.min(active, found.length - 1);

  function move(to: number) {
    const next = (to + found.length) % found.length;
    setActive(next);
    document.getElementById(`${id}-${next}`)?.scrollIntoView({ block: "nearest" });
  }

  function pick(option: PickerOption<Id> | undefined) {
    if (option && !option.unavailable && !disabled) onPick(option.id);
  }

  function onKeyDown(event: KeyboardEvent) {
    if (found.length === 0 || event.nativeEvent.isComposing) return;
    const keys: Record<string, () => void> = {
      ArrowDown: () => move(current + 1),
      ArrowUp: () => move(current - 1),
      Enter: () => pick(found[current]),
    };
    if (!keys[event.key]) return;
    event.preventDefault();
    keys[event.key]();
  }

  return (
    <div className={styles.picker}>
      <div className={styles.composer}>
        <Search aria-hidden className={styles.composerIcon} />
        <input
          type="text"
          role="combobox"
          aria-label={label}
          aria-expanded="true"
          aria-controls={`${id}-list`}
          aria-activedescendant={found.length > 0 ? `${id}-${current}` : undefined}
          aria-autocomplete="list"
          autoComplete="off"
          placeholder={placeholder}
          value={search}
          onChange={(event) => {
            setSearch(event.target.value);
            setActive(0);
          }}
          onKeyDown={onKeyDown}
        />
      </div>
      <ul id={`${id}-list`} role="listbox" aria-label={label} className={styles.options}>
        {found.map((option, index) => (
          <li
            key={option.id}
            id={`${id}-${index}`}
            role="option"
            aria-selected={index === current}
            aria-disabled={option.unavailable || disabled ? true : undefined}
            className={styles.option}
            onPointerMove={() => index !== current && setActive(index)}
            onClick={() => pick(option)}
          >
            <span className={styles.optionText}>
              <span>{option.label}</span>
              {option.unavailable && <small>{option.unavailable}</small>}
            </span>
            {option.aside}
          </li>
        ))}
      </ul>
      <p role="status" className={found.length > 0 ? "sr-only" : styles.empty}>
        {found.length > 0 ? `${found.length} to choose from` : "Nothing matches. Try another word."}
      </p>
    </div>
  );
}
