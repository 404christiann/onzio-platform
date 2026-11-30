"use client";

import { usePathname } from "next/navigation";
import { ClubBrandingProvider } from "@/components/ClubBrandingProvider";
import { useClubContext } from "@/components/ClubContextProvider";
import { AcademyPageLoadingSkeleton as AcademyPageLoadingSurface, AcademyRouteChangeOverlay } from "./LoadingSkeleton";
import Nav from "./Nav";
import { academyLoadingRoute } from "./routes";

function AcademyPageFrame({ pathname, clubName, overlay = false }: { pathname: string; clubName?: string; overlay?: boolean }) {
  const route = academyLoadingRoute(pathname);
  const labels = {
    home: clubName ? "Loading " + clubName + "…" : "Loading home…",
    "program-detail": "Loading program…",
    programs: "Loading programs…",
    navy: "Loading page…",
    shop: "Loading store…",
    about: "Loading club…",
    roster: "Loading squad…",
    schedule: "Loading fixtures…",
    logo: "Loading club logo…",
    registration: "Loading registration…",
    simple: "Loading page…",
  };
  if (overlay) return <AcademyRouteChangeOverlay label={labels[route]} />;
  return <AcademyPageLoadingSurface label={labels[route]} />;
}

/**
 * Page-only loader for client navigation under the already resolved nav. `pathname` is the destination when the
 * caller knows it (the label follows it); `overlay` floats the loader over the page instead of taking its place.
 */
export function AcademyRoutePageLoading({ pathname: destination, overlay = false }: { pathname?: string | null; overlay?: boolean } = {}) {
  const club = useClubContext();
  const pathname = usePathname();
  return <AcademyPageFrame pathname={destination ?? pathname} clubName={club.name} overlay={overlay} />;
}

/**
 * Header-only fallback while the layout's branding read is pending (Header Stays). It has no <main>: the page
 * renders beside it, outside the boundary, and never waits on branding.
 */
export default function AcademyHeaderLoading() {
  return (
    <ClubBrandingProvider>
      <Nav loadingAppearance />
    </ClubBrandingProvider>
  );
}
