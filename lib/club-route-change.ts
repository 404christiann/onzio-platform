// Shared state behind the public club route-change indicator. ClubPageLink reports a link whose navigation is
// pending; ClubRouteChangeIndicator shows a loader once that has lasted longer than the delay. Browser-only:
// nothing writes here during a server render, so cached HTML never contains the indicator.

/** How long a navigation must be pending before the indicator appears. 0 shows it immediately. */
export const ROUTE_CHANGE_INDICATOR_DELAY_MS = 100;

/** The navigation the indicator is showing for. `target` is the destination path when the link knows it. */
export type PendingRouteChange = { target: string | null };

const waiting = new Map<object, ReturnType<typeof setTimeout>>();
const shown = new Map<object, PendingRouteChange>();
const listeners = new Set<() => void>();
let snapshot: PendingRouteChange | null = null;

function publish() {
  // The most recently shown link wins; the object is kept stable between changes for useSyncExternalStore.
  snapshot = [...shown.values()].at(-1) ?? null;
  for (const listener of listeners) listener();
}

/** A link started navigating. The indicator appears only if it is still pending after `delayMs`. */
export function beginRouteChange(token: object, target: string | null, delayMs: number = ROUTE_CHANGE_INDICATOR_DELAY_MS) {
  endRouteChange(token);
  const show = () => {
    waiting.delete(token);
    shown.set(token, { target });
    publish();
  };
  if (delayMs <= 0) show();
  else waiting.set(token, setTimeout(show, delayMs));
}

/** The link stopped navigating (the next page committed, the navigation was replaced, or the link unmounted). */
export function endRouteChange(token: object) {
  const timer = waiting.get(token);
  if (timer !== undefined) clearTimeout(timer);
  waiting.delete(token);
  if (shown.delete(token)) publish();
}

export function subscribeRouteChange(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getPendingRouteChange(): PendingRouteChange | null {
  return snapshot;
}
