"use client";

import { useCallback, useSyncExternalStore } from "react";

function serverSnapshot() {
  return false;
}

/**
 * Whether `query` matches, kept in sync with the browser. False during server rendering and hydration,
 * then the real value; pick a query whose `false` is the safe server layout.
 */
export function useMediaQuery(query: string): boolean {
  const subscribe = useCallback(
    (listener: () => void) => {
      const list = window.matchMedia(query);
      list.addEventListener("change", listener);
      return () => list.removeEventListener("change", listener);
    },
    [query],
  );
  const snapshot = useCallback(() => window.matchMedia(query).matches, [query]);
  return useSyncExternalStore(subscribe, snapshot, serverSnapshot);
}
