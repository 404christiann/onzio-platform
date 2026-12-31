"use client";

import { useLayoutEffect } from "react";

import { updateSessionReplay } from "@/lib/admin-analytics";

/**
 * Keeps PostHog replay off on pages that must not be recorded. A layout effect, so it runs in the commit
 * that shows the page and before the recorder's MutationObserver hears about it. On first load nothing has
 * started yet, and initAdminAnalytics applies the same rule.
 */
export function useSessionReplayRoute(pathname: string): void {
  useLayoutEffect(() => {
    updateSessionReplay(pathname);
  }, [pathname]);
}
