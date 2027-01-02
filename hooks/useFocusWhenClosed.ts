"use client";

import { useEffect, useRef, type RefObject } from "react";

/** When what was open closes and takes the focused button with it, the keyboard stays at `frame`. */
export function useFocusWhenClosed(frame: RefObject<HTMLElement | null>, open: boolean): void {
  const wasOpen = useRef(open);
  useEffect(() => {
    if (wasOpen.current && !open) {
      const at = document.activeElement;
      if (at === null || at === document.body || frame.current?.contains(at)) frame.current?.focus({ preventScroll: true });
    }
    wasOpen.current = open;
  }, [frame, open]);
}
