"use client";

import { useEffect, useSyncExternalStore } from "react";
import { usePathname } from "next/navigation";
import { AcademyRoutePageLoading } from "@/components/sites/diverse-city/RouteLoadingSkeleton";
import { endDetachedRouteChangesOnNewUrl, getPendingRouteChange, subscribeRouteChange } from "@/lib/club-route-change";
import { useHomepagePreview } from "@/lib/homepage-editor/preview-context";

/** The generic spinner the other templates used as their route fallback, now floating over the page. */
function OtherTemplatePageLoading() {
  return (
    <div
      data-club-route-change-indicator=""
      className="pointer-events-none fixed inset-0 z-[60] flex items-center justify-center px-6 text-slate-600"
      role="status"
      aria-busy="true"
      aria-label="Loading page"
    >
      <div className="flex items-center gap-3 rounded-full bg-white/95 px-4 py-2 text-sm shadow-md">
        <span className="h-4 w-4 rounded-full border-2 border-slate-300 border-t-slate-600 motion-safe:animate-spin" aria-hidden="true" />
        Loading page…
      </div>
    </div>
  );
}

const idle = () => null;

/**
 * The pending client navigation between public club pages, or null. It stays null until a ClubPageLink has been
 * pending for longer than ROUTE_CHANGE_INDICATOR_DELAY_MS, so server HTML and instant cache hits never show a
 * loader.
 */
function usePendingRouteChange() {
  const pending = useSyncExternalStore(subscribeRouteChange, getPendingRouteChange, idle);
  const preview = useHomepagePreview();
  // A link that unmounted mid-navigation cannot report the end, so the new pathname committing ends it here.
  // (The store also polls the URL, which covers search-only changes without useSearchParams.)
  const pathname = usePathname();
  useEffect(() => {
    endDetachedRouteChangesOnNewUrl();
  }, [pathname]);
  // The homepage editor preview is not a navigation surface.
  return preview === null ? pending : null;
}

/**
 * Loading indicator for client navigation between public club pages. Mounted once per club frame, beside the
 * page and never around it. Position: fixed, so the page underneath does not move.
 */
export default function ClubRouteChangeIndicator() {
  return usePendingRouteChange() ? <OtherTemplatePageLoading /> : null;
}

/** The same indicator with the academy page-loading look, labelled for the destination. Each frame mounts its own. */
export function AcademyRouteChangeIndicator() {
  const pending = usePendingRouteChange();
  return pending ? <AcademyRoutePageLoading pathname={pending.target} overlay /> : null;
}
