"use client";

import { gsap } from "gsap";
import { useLayoutEffect, type DependencyList, type RefObject } from "react";

type GsapSetup = (context: gsap.Context) => void | (() => void);

/**
 * Runs `setup` inside a gsap.context scoped to `scopeRef` (when given) and reverts every tween, timeline and
 * ScrollTrigger it created on cleanup or when `deps` change. A function returned from `setup` runs on revert too.
 *
 * Uses useLayoutEffect so initial `from` states apply before the browser paints (no flash of the end state).
 * This hook only runs in client components; React skips layout effects during server rendering.
 */
export function useGsapContext(setup: GsapSetup, scopeRef: RefObject<Element | null> | undefined, deps: DependencyList) {
  useLayoutEffect(() => {
    const context = gsap.context((self) => setup(self), scopeRef?.current ?? undefined);
    return () => context.revert();
    // `setup` and `scopeRef` are read when `deps` change, like a regular effect body.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
}
