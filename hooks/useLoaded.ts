"use client";

import { useCallback, useEffect, useRef, useState } from "react";

export type LoadAnswer<T> = { ok: true; data: T } | { ok: false; message: string };
export type Loaded<T> = {
  /** Null until the first load answers. A failed reload keeps what was there. */
  data: T | null;
  error: string | null;
  reload: () => Promise<void>;
};

/** Loads once after mount, and again on `reload`. When two loads overlap, the one started last wins. */
export function useLoaded<T>(load: () => Promise<LoadAnswer<T>>): Loaded<T> {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const latest = useRef(load);
  const started = useRef(0);
  useEffect(() => {
    latest.current = load;
  });

  const reload = useCallback(async () => {
    const turn = ++started.current;
    const answer = await latest.current();
    if (turn !== started.current) return;
    if (answer.ok) setData(answer.data);
    setError(answer.ok ? null : answer.message);
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  return { data, error, reload };
}
