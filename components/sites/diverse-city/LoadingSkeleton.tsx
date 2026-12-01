"use client";

import { useEffect } from "react";

import { acquireAcademyPageScrollLock } from "@/lib/academy-page-scroll-lock";

export function useAcademyPageScrollLock(active: boolean) {
  useEffect(() => {
    if (!active) return;
    return acquireAcademyPageScrollLock(document);
  }, [active]);
}

/**
 * Academy loading surfaces follow the approved Header Stays direction.
 * Keep the page calm and the real header usable while content or media waits.
 * Existing export names remain stable for callers that were using Clear Frame.
 */
function QuietLoadingState({
  label,
  className,
  page = false,
  ariaLabel = label,
}: {
  label: string;
  className: string;
  page?: boolean;
  ariaLabel?: string;
}) {
  return (
    <div
      data-academy-page-loading={page ? "" : undefined}
      className={"flex items-center justify-center bg-white px-6 " + className}
      aria-busy="true"
      role="status"
      aria-label={ariaLabel}
    >
      <div className="flex flex-col items-center gap-4 text-center">
        <span
          className="h-[17px] w-[17px] rounded-full border-2 border-[#cad8e3] border-t-[#426c88] motion-safe:animate-spin"
          aria-hidden="true"
        />
        <span className="font-display text-sm font-semibold tracking-[0.035em] text-[#51667E]">
          {label}
        </span>
      </div>
    </div>
  );
}

export function AcademyPageLoadingSkeleton({ label = "Loading page…" }: { label?: string }) {
  return <QuietLoadingState label={label} className="min-h-[100svh] pt-24 sm:pt-28" page />;
}

/**
 * The page loader's look for a pending client navigation, fixed over the page and under the header. It is not a
 * page loader: no data-academy-page-loading (the footer stays and nothing reflows) and no scroll lock.
 */
export function AcademyRouteChangeOverlay({ label = "Loading page…" }: { label?: string }) {
  return <QuietLoadingState label={label} ariaLabel="Loading page" className="fixed inset-0 z-40 pt-24 sm:pt-28" />;
}

export function AcademyInteriorLoadingSkeleton({ shop = false }: { shop?: boolean }) {
  return <AcademyPageLoadingSkeleton label={shop ? "Loading store…" : "Loading page…"} />;
}

export function AcademyRosterLoadingSkeleton() {
  return <AcademyPageLoadingSkeleton label="Loading squad…" />;
}

export function AcademyScheduleLoadingSkeleton() {
  return <AcademyPageLoadingSkeleton label="Loading fixtures…" />;
}

/**
 * The hero's in-flow height. The hero loader below is a fixed overlay that takes no document space, so anything
 * standing in for the hero must sit in this frame, or the page below jumps when the hero arrives.
 */
export const ACADEMY_HERO_FRAME = "h-[100svh] min-h-[600px] max-h-[720px] md:h-[82svh] md:max-h-[760px]";

export function AcademyHeroLoadingSkeleton({ clubName }: { clubName?: string }) {
  useAcademyPageScrollLock(true);

  return (
    <>
      <style>{`html:has([data-academy-hero-loading]), body:has([data-academy-hero-loading]) { overflow: hidden; }`}</style>
      <div data-academy-hero-loading="">
        <QuietLoadingState
          label={clubName ? "Loading " + clubName + "…" : "Loading home…"}
          className="fixed inset-0 z-40 min-h-[100svh] pt-24 sm:pt-28"
          page
        />
      </div>
    </>
  );
}

/**
 * The hero video mounted but neither it nor the poster can show a frame yet. An `absolute inset-0` layer inside the
 * hero's media frame: it covers the poster and video only, not the hero copy above it or anything outside the hero.
 */
export function AcademyHeroMediaLoading({ clubName }: { clubName: string }) {
  return (
    <div data-academy-hero-media-loading="" className="absolute inset-0">
      <QuietLoadingState label={"Loading " + clubName + "…"} className="h-full w-full" />
    </div>
  );
}

/** Stands in for a poster that has not painted (autoplay denied, or the hero content still loading). */
export function AcademyHeroPosterFallback({ clubName }: { clubName: string }) {
  return (
    <div
      data-academy-hero-poster-fallback=""
      className="absolute inset-0 flex items-center justify-center bg-[#1E3653] px-6 text-center font-display text-sm font-semibold uppercase tracking-[0.035em] text-white/70"
    >
      {clubName}
    </div>
  );
}

export function AcademyShopLoadingSkeleton() {
  return <QuietLoadingState label="Loading club store…" className="min-h-[680px]" />;
}

export function AcademyMatchLoadingSkeleton() {
  return <QuietLoadingState label="Loading next match…" className="min-h-[360px]" />;
}

export function AcademyStoryLoadingSkeleton() {
  return <QuietLoadingState label="Loading club story…" className="min-h-[560px]" />;
}

export function AcademySectionLoadingSkeleton({
  height = "min-h-64",
  label = "Loading section…",
}: {
  height?: string;
  label?: string;
}) {
  return <QuietLoadingState label={label} className={height} />;
}
