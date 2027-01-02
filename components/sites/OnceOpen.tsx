"use client";

import { useCallback, useSyncExternalStore, type ReactNode } from "react";

const DAY_MS = 86_400_000;

/**
 * What a public page shows before and after a sign-up form's open date. These pages are cached, and after a quiet
 * spell the first visitor gets the copy made before the form opened. So both versions are on the page, and the
 * visitor's browser picks one by the clock. It also switches a page that is open at that moment.
 * A wrong clock does no harm: the form's own page is never cached and has the last word.
 */
export default function OnceOpen({ opensAt, before, after }: { opensAt: string; before: ReactNode; after: ReactNode }) {
  const at = Date.parse(opensAt);
  const subscribe = useCallback((changed: () => void) => {
    const wait = at - Date.now();
    // A longer wait than a timer can hold would fire at once.
    if (!(wait > 0 && wait <= DAY_MS)) return () => {};
    const timer = setTimeout(changed, wait);
    return () => clearTimeout(timer);
  }, [at]);
  // The first render has to match the cached page, so it is always "before".
  const open = useSyncExternalStore(subscribe, () => Date.now() >= at, () => false);
  return open ? after : before;
}
