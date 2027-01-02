"use client";

import { useLayoutEffect, type RefObject } from "react";

/** A text box as tall as its words. CSS sets how tall it may get. */
export function useAutoGrow(field: RefObject<HTMLTextAreaElement | null>, text: string): void {
  useLayoutEffect(() => {
    const box = field.current;
    if (!box) return;
    box.style.height = "auto";
    box.style.height = `${box.scrollHeight}px`;
  }, [field, text]);
}
