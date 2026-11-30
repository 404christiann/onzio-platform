// Shared state behind the public club route-change indicator. ClubPageLink reports a link whose navigation is
// pending; ClubRouteChangeIndicator shows a loader once that has lasted longer than the delay. Browser-only:
// nothing writes here during a server render, so cached HTML never contains the indicator.

/** How long a navigation must be pending before the indicator appears. 0 shows it immediately. */
export const ROUTE_CHANGE_INDICATOR_DELAY_MS = 100;

/**
 * How long a pending navigation is kept after its link unmounted (a menu that closes on click). The link can no
 * longer report the end, so the indicator waits for the URL to change; this cap ends it when the URL never does
 * (the navigation was aborted). Long enough for a slow page to show the indicator, short enough that an
 * abandoned one cannot leave it stuck.
 */
export const ROUTE_CHANGE_UNMOUNTED_LINK_TIMEOUT_MS = 8000;

/** How often the URL is checked while an unmounted link's navigation is pending. Covers search-only changes. */
const LOCATION_POLL_MS = 50;

/** The navigation the indicator is showing for. `target` is the destination path when the link knows it. */
export type PendingRouteChange = { target: string | null };

/** `from` is the URL (pathname + search) when the navigation began; `destination` is where it goes, if known. */
type StartedRouteChange = { from: string | null; destination: string | null };

const started = new Map<object, StartedRouteChange>();
const waiting = new Map<object, ReturnType<typeof setTimeout>>();
const shown = new Map<object, PendingRouteChange>();
/** Navigations whose link unmounted while pending, with their safety timeout. */
const detached = new Map<object, ReturnType<typeof setTimeout>>();
const listeners = new Set<() => void>();
let snapshot: PendingRouteChange | null = null;
let locationPoll: ReturnType<typeof setInterval> | null = null;

function currentLocation() {
  return typeof window === "undefined" ? null : window.location.pathname + window.location.search;
}

function publish() {
  // The most recently shown link wins; the object is kept stable between changes for useSyncExternalStore.
  snapshot = [...shown.values()].at(-1) ?? null;
  for (const listener of listeners) listener();
}

/**
 * A link started navigating. The indicator appears only if it is still pending after `delayMs`. `destination`
 * is the link's pathname + search when known; it lets a same-URL click be recognised if the link unmounts.
 */
export function beginRouteChange(
  token: object,
  target: string | null,
  delayMs: number = ROUTE_CHANGE_INDICATOR_DELAY_MS,
  destination: string | null = null,
) {
  endRouteChange(token);
  // A new navigation replaces any whose link is gone, as it does for mounted links.
  for (const stale of [...detached.keys()]) endRouteChange(stale);
  started.set(token, { from: currentLocation(), destination });
  const show = () => {
    waiting.delete(token);
    shown.set(token, { target });
    publish();
  };
  if (delayMs <= 0) show();
  else waiting.set(token, setTimeout(show, delayMs));
}

/** The navigation is over (the next page committed, it was replaced or aborted, or its safety timeout fired). */
export function endRouteChange(token: object) {
  const timer = waiting.get(token);
  if (timer !== undefined) clearTimeout(timer);
  waiting.delete(token);
  const safety = detached.get(token);
  if (safety !== undefined) clearTimeout(safety);
  detached.delete(token);
  if (detached.size === 0 && locationPoll !== null) {
    clearInterval(locationPoll);
    locationPoll = null;
  }
  started.delete(token);
  if (shown.delete(token)) publish();
}

/**
 * The link unmounted while its navigation was still pending. The navigation stays pending (delay timer or shown
 * indicator included) until the URL changes or `timeoutMs` passes. It ends at once if the URL has already
 * changed, or if the link points at the current URL, since that navigation will never change it.
 */
export function detachRouteChange(token: object, timeoutMs: number = ROUTE_CHANGE_UNMOUNTED_LINK_TIMEOUT_MS) {
  const navigation = started.get(token);
  if (!navigation || detached.has(token)) return;
  const sameUrl = navigation.destination !== null && navigation.destination === navigation.from;
  if (sameUrl || currentLocation() !== navigation.from) {
    endRouteChange(token);
    return;
  }
  detached.set(token, setTimeout(() => endRouteChange(token), timeoutMs));
  locationPoll ??= setInterval(endDetachedRouteChangesOnNewUrl, LOCATION_POLL_MS);
}

/** Ends every unmounted link's navigation whose URL (pathname or search) has changed since it began. */
export function endDetachedRouteChangesOnNewUrl() {
  const here = currentLocation();
  for (const token of [...detached.keys()]) {
    if (started.get(token)?.from !== here) endRouteChange(token);
  }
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
