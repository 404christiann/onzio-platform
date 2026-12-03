"use client";

import { useEffect, useRef } from "react";

/**
 * Calls the latest `callback` every `delay` ms. A null `delay` pauses. Changing `callback` does not restart
 * the interval; changing `delay` does.
 */
export function useInterval(callback: () => void, delay: number | null) {
  const latest = useRef(callback);
  useEffect(() => {
    latest.current = callback;
  });
  useEffect(() => {
    if (delay === null) return;
    const id = setInterval(() => latest.current(), delay);
    return () => clearInterval(id);
  }, [delay]);
}
