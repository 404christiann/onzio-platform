import { Suspense } from "react";
import { notFound } from "next/navigation";
import CinematicShell from "@/components/cinematic/CinematicShell";
import CinematicDisplayFont from "@/components/cinematic/CinematicDisplayFont";
import { withoutHiddenHomepageSections } from "@/lib/cinematic-homepage-content";
import { readCinematicHomepageContent } from "@/lib/public-cinematic-reads";
import Nav from "@/components/Nav";
import Footer from "@/components/Footer";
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
import AcademyRouteLoadingSkeleton from "@/components/sites/diverse-city/RouteLoadingSkeleton";
import AcademyShell from "@/components/sites/diverse-city/Shell";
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

async function AcademyBrandedShell({ club, children }: { club: ClubContext; children: React.ReactNode }) {
  // Keep the first-paint crest; the read is time-boxed and throws on failure or timeout so the
  // ISR page is never written without it.
  const branding = await loadAcademyShellBranding(club.id);

  return (
    <ClubBrandingProvider initialBranding={branding}>
      <AcademyShell>{children}</AcademyShell>
    </ClubBrandingProvider>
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

  // ADMIN-RE-03: time-boxed; a failed or slow read throws rather than baking Los Angeles into the cached page.
  const timeZone = await readPublicClubTimeZone(club.id);
  // TELEMETRY-01/03: the page beacon, time-on-page heartbeat and sponsor-logo
  // tracking mount only for clubs with the paid add-on (an optimisation, cached
  // per instance; the database drops events for every other club anyway). A club
  // without the add-on renders no provider; a failed check throws instead of
  // caching "telemetry off" into the ISR page.
  const telemetry = await clubHasTelemetry(club.id);
  const withTelemetry = (content: React.ReactNode) => (telemetry ? <SiteTelemetry>{content}</SiteTelemetry> : content);

  if (club.presentationTemplateKey === "cinematic@2") {
    // The "Visible to visitors" map is its own strict read (never part of tenant resolution); a failed read throws.
    const pageVisibilityRead = fetchPublicPageVisibility(club.id);
    const initialContent = await readCinematicHomepageContent(club.id).then(withoutHiddenHomepageSections);
    const pageVisibility = await pageVisibilityRead;
    return <ClubContextProvider club={club}><PublicPageVisibilityProvider visibility={pageVisibility}>{withTelemetry(<><CinematicDisplayFont /><ClubTimeZoneProvider timeZone={timeZone}><ClubBrandingProvider><CinematicShell initialContent={initialContent}>{children}</CinematicShell></ClubBrandingProvider></ClubTimeZoneProvider></>)}</PublicPageVisibilityProvider></ClubContextProvider>;
  }

  // The header remains usable while branding or page content is pending.
  // Programs load independently inside Nav, so they never hold the page.
  if (codeSiteFor(club) === "diverse-city") {
    return (
      <ClubContextProvider club={club}>
        {withTelemetry(
          <ClubTimeZoneProvider timeZone={timeZone}>
            <Suspense fallback={<AcademyRouteLoadingSkeleton />}>
              <AcademyBrandedShell club={club}>{children}</AcademyBrandedShell>
            </Suspense>
          </ClubTimeZoneProvider>,
        )}
      </ClubContextProvider>
    );
  }

  return (
    <ClubContextProvider club={club}>
      {withTelemetry(
        <ClubTimeZoneProvider timeZone={timeZone}>
          <ClubBrandingProvider>
            <TemplateFontScope templateKey={club.presentationTemplateKey}>
              <Nav />
              <main>{children}</main>
              <Footer />
            </TemplateFontScope>
          </ClubBrandingProvider>
        </ClubTimeZoneProvider>,
      )}
    </ClubContextProvider>
  );
}
