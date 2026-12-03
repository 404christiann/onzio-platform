"use client";

import { useEffect, useRef } from "react";

/**
 * Calls the latest `callback` once, `delay` ms after mount or after `delay` last changed. A null `delay`
 * cancels a pending call. Changing `callback` does not restart the timer.
 */
export function useTimeout(callback: () => void, delay: number | null) {
  const latest = useRef(callback);
  useEffect(() => {
    latest.current = callback;
  });
  useEffect(() => {
    if (delay === null) return;
    const id = setTimeout(() => latest.current(), delay);
    return () => clearTimeout(id);
  }, [delay]);
}
