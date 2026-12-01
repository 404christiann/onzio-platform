import { Suspense } from "react";
import { notFound } from "next/navigation";
import { SpeedInsights } from "@vercel/speed-insights/next";
import { stripSpeedInsightsUrl } from "@/lib/club-speed-insights";
import CinematicShell from "@/components/cinematic/CinematicShell";
import CinematicDisplayFont from "@/components/cinematic/CinematicDisplayFont";
import { withoutHiddenHomepageSections } from "@/lib/cinematic-homepage-content";
import { readCinematicHomepageContent } from "@/lib/public-cinematic-reads";
import Nav from "@/components/Nav";
import Footer from "@/components/Footer";
import ClubRouteChangeIndicator, { AcademyRouteChangeIndicator } from "@/components/ClubRouteChangeIndicator";
import { ClubContextProvider } from "@/components/ClubContextProvider";
import { PublicPageVisibilityProvider } from "@/components/PublicPageVisibilityProvider";
import { fetchPublicPageVisibility } from "@/lib/public-page-visibility-query";
import { ClubBrandingProvider } from "@/components/ClubBrandingProvider";
import { ClubTimeZoneProvider } from "@/components/ClubTimeZoneProvider";
import TemplateFontScope from "@/components/TemplateFontScope";
import { ContractError } from "@/lib/contract-error";
import { getClubContextBySlug } from "@/lib/club-context";
import { loadAcademyShellBranding } from "@/lib/academy-shell-branding";
import { readPublicClubTimeZone } from "@/lib/public-club-time-zone";
import { DEFAULT_CLUB_TIME_ZONE } from "@/lib/club-time";
import { failOpen } from "@/lib/fail-open";
import AcademyHeaderLoading from "@/components/sites/diverse-city/RouteLoadingSkeleton";
import AcademyShell from "@/components/sites/diverse-city/Shell";
import AcademyNav from "@/components/sites/diverse-city/Nav";
import AcademyFooter from "@/components/sites/diverse-city/Footer";
import type { ClubContext } from "@/lib/club-context";
import type { Metadata, Viewport } from "next";
import { codeSiteFor } from "@/lib/code-site";
import { SiteTelemetry } from "@/components/telemetry/TelemetryContext";
import { clubHasTelemetry } from "@/lib/telemetry/entitlement";

export const revalidate = 300;

// Empty list: nothing is prebuilt, but the segment is no longer "dynamic" (ƒ), so unknown slugs render on demand and
// are cached in the Full Route Cache (dynamicParams defaults to true).
export async function generateStaticParams() {
  return [];
}

export async function generateViewport({ params }: { params: Promise<{ slug: string }> }): Promise<Viewport> {
  const club = await getClubContextBySlug((await params).slug);
  // Safe-area CSS needs cover in the actual app as well as the phone-review bundle.
  return club.presentationTemplateKey === "cinematic@2" ? { viewportFit: "cover", themeColor: "#ffffff" } : {};
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const club = await getClubContextBySlug((await params).slug);
  const description = `Official website for ${club.name}.`;
  // Absolute URLs come from the club's canonical primary domain, not the request
  // Host, so metadata never reads request headers (a preview host therefore shows
  // canonical OG URLs). Link-preview crawlers (iMessage, Slack, etc.) need an
  // absolute image URL; /club-logo resolves to this tenant's real crest.
  const origin = `https://${club.primaryDomain}`;
  const logoUrl = `${origin}/club-logo`;

  return {
    title: club.name,
    description,
    icons: { icon: "/club-logo" },
    openGraph: {
      title: club.name,
      description,
      url: origin,
      images: [{ url: logoUrl }],
    },
    twitter: {
      // The crest is a square patch, not a wide banner, so "summary" (not
      // summary_large_image) is the card shape that won't stretch it.
      card: "summary",
      title: club.name,
      description,
      images: [logoUrl],
    },
  };
}

// Only the academy header and footer wait on branding. Each is wrapped in this component under its own Suspense,
// so the page ({children}) is never inside a boundary that can suspend.
async function AcademyBranding({ club, children }: { club: ClubContext; children: React.ReactNode }) {
  // Keep the first-paint crest; the read is time-boxed. The loader stays strict (a failed read is never stored in
  // the Data Cache), but a failure here fails open to no initial branding rather than 500ing the page.
  const branding = await loadAcademyShellBranding(club.id).catch(() => null);

  return <ClubBrandingProvider initialBranding={branding}>{children}</ClubBrandingProvider>;
}

// Field web vitals (LCP, CLS, INP, TTFB) for every public club site, independent of the paid telemetry add-on.
// A sibling of the tree, never a boundary around the page.
function withSpeedInsights(content: React.ReactNode) {
  return (
    <>
      {content}
      <SpeedInsights beforeSend={stripSpeedInsightsUrl} />
    </>
  );
}

export default async function TenantLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  let club;
  try {
    club = await getClubContextBySlug(slug);
  } catch (error) {
    // Only a confirmed miss is a 404. A query failure rethrows so Next keeps the last good page
    // instead of caching a 404 that no club tag can clear.
    if (error instanceof ContractError && error.code === "UNKNOWN_TENANT") notFound();
    throw error;
  }

  // Side reads (time zone, telemetry entitlement, page visibility, homepage content, academy branding) fail open to
  // the previous fallbacks. Their loaders stay strict so a failed read is never stored in the Data Cache, but the
  // layout must not 500 force-dynamic children (register, confirmation) or a cold ISR render over a transient
  // side-read failure. Accepted tradeoff: during an ISR render a transient failure can bake the fallback into the
  // Full Route Cache for up to 300s (or until revalidateClub). Opting that render out of the Full Route Cache
  // is not possible: any dynamic rendering API on Next 15.5 throws DYNAMIC_SERVER_USAGE (HTTP 500) on an ISR route. The
  // club-context lookup above is NOT a side read: its errors still rethrow so Next keeps the last good page.
  // ADMIN-RE-03: time-boxed; a failed or slow read falls back to Los Angeles.
  const timeZone = await failOpen("time zone", () => readPublicClubTimeZone(club.id), DEFAULT_CLUB_TIME_ZONE);
  // TELEMETRY-01/03: the page beacon, time-on-page heartbeat and sponsor-logo
  // tracking mount only for clubs with the paid add-on (an optimisation, cached
  // per instance; the database drops events for every other club anyway). A club
  // without the add-on renders no provider; a failed check also renders none.
  const telemetry = await failOpen("telemetry entitlement", () => clubHasTelemetry(club.id), false);
  const withTelemetry = (content: React.ReactNode) => (telemetry ? <SiteTelemetry>{content}</SiteTelemetry> : content);

  if (club.presentationTemplateKey === "cinematic@2") {
    // The "Visible to visitors" map is its own strict read (never part of tenant resolution); a failed read shows
    // every page (the empty map), as before the read existed.
    const pageVisibilityRead = failOpen("page visibility", () => fetchPublicPageVisibility(club.id), {});
    let initialContent: Awaited<ReturnType<typeof readCinematicHomepageContent>> | null = null;
    try {
      initialContent = withoutHiddenHomepageSections(await readCinematicHomepageContent(club.id));
    } catch (error) {
      console.error("club layout: homepage content read failed", error);
    }
    const pageVisibility = await pageVisibilityRead;
    return <ClubContextProvider club={club}>{withSpeedInsights(<PublicPageVisibilityProvider visibility={pageVisibility}>{withTelemetry(<><CinematicDisplayFont /><ClubRouteChangeIndicator /><ClubTimeZoneProvider timeZone={timeZone}><ClubBrandingProvider><CinematicShell initialContent={initialContent}>{children}</CinematicShell></ClubBrandingProvider></ClubTimeZoneProvider></>)}</PublicPageVisibilityProvider>)}</ClubContextProvider>;
  }

  // The header remains usable while branding is pending (Header Stays), and programs load independently inside Nav.
  // The page must not be a descendant of any Suspense boundary, here or in AcademyShell: on these ISR routes a
  // boundary above the page lets the shell complete first, so a not-found thrown in a news article or program page answered
  // HTTP 200 (and was cached) instead of 404. Only the header and footer slots suspend, as siblings of <main>.
  // The outer ClubBrandingProvider serves crests inside the page. It cannot wait on the server read for the same
  // reason, so it resolves branding in the browser, like the other templates.
  if (codeSiteFor(club) === "diverse-city") {
    const header = (
      <Suspense fallback={<AcademyHeaderLoading />}>
        <AcademyBranding club={club}><AcademyNav /></AcademyBranding>
      </Suspense>
    );
    const footer = (
      <Suspense fallback={null}>
        <AcademyBranding club={club}><AcademyFooter /></AcademyBranding>
      </Suspense>
    );
    return (
      <ClubContextProvider club={club}>
        {withSpeedInsights(withTelemetry(
          <ClubTimeZoneProvider timeZone={timeZone}>
            <ClubBrandingProvider>
              {/* Client-navigation loader: a fixed overlay beside the shell, never a boundary around the page. */}
              <AcademyRouteChangeIndicator />
              <AcademyShell header={header} footer={footer}>{children}</AcademyShell>
            </ClubBrandingProvider>
          </ClubTimeZoneProvider>,
        ))}
      </ClubContextProvider>
    );
  }

  return (
    <ClubContextProvider club={club}>
      {withSpeedInsights(withTelemetry(
        <ClubTimeZoneProvider timeZone={timeZone}>
          <ClubBrandingProvider>
            <TemplateFontScope templateKey={club.presentationTemplateKey}>
              <Nav />
              <ClubRouteChangeIndicator />
              <main>{children}</main>
              <Footer />
            </TemplateFontScope>
          </ClubBrandingProvider>
        </ClubTimeZoneProvider>,
      ))}
    </ClubContextProvider>
  );
}
