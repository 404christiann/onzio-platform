import { useEffect } from "react";

/**
 * Makes same-site links load a new document: the click stops before the client-side router sees it,
 * so the browser follows the link itself.
 */
export function useFullPageLinks(): void {
  useEffect(() => {
    const leaveByDocument = (event: MouseEvent) => {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const link = event.target instanceof Element ? event.target.closest("a[href]") : null;
      if (!(link instanceof HTMLAnchorElement) || (link.target && link.target !== "_self")) return;
      const { origin, pathname, search } = new URL(link.href);
      const { location } = window;
      if (origin !== location.origin || (pathname === location.pathname && search === location.search)) return;
      event.stopPropagation();
    };
    window.addEventListener("click", leaveByDocument, true);
    return () => window.removeEventListener("click", leaveByDocument, true);
  }, []);
}
