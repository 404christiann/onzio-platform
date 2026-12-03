"use client";

import { useEffect, useRef, useState } from "react";

export type NearViewportOptions = {
  /** Watch the element. When false, `near` is true from the first render. Default true. */
  enabled?: boolean;
  /** IntersectionObserver rootMargin. Default "240px". */
  rootMargin?: string;
};

/**
 * Reports once the element on `ref` has been near the viewport, then stops watching. `near` never goes back to false.
 * Always true where IntersectionObserver is missing, or when there is no element to watch.
 */
export function useNearViewport({ enabled = true, rootMargin = "240px" }: NearViewportOptions = {}) {
  const ref = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(!enabled);
  useEffect(() => {
    if (near || !enabled) return;
    const node = ref.current;
    if (!node || typeof IntersectionObserver === "undefined") {
      setNear(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setNear(true);
          observer.disconnect();
        }
      },
      { rootMargin },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [enabled, near, rootMargin]);
  return { ref, near };
}
