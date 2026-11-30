import { createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The club layout's side reads (time zone, branding, telemetry entitlement, page visibility) fail open. These tests
// mock the UNDERLYING loaders (not the failOpen helper) and make them reject, so turning a fallback back into a throw
// fails here. Providers are passthrough mocks that surface their fallback prop, unlike telemetry-site-sponsors.test.ts.
const CLUB = { id: "11111111-1111-4111-8111-111111111111", slug: "rose-city", name: "Rose City FC", presentationTemplateKey: "cinematic@2" };
const ACADEMY = { ...CLUB, slug: "diverse-city", name: "Diverse City FC", presentationTemplateKey: "academy@1" };

const mocks = vi.hoisted(() => ({
  club: vi.fn(), zone: vi.fn(), telemetry: vi.fn(), visibility: vi.fn(), branding: vi.fn(), homepage: vi.fn(),
}));
vi.mock("next/navigation", () => ({ usePathname: () => "/", notFound: () => { throw new Error("not found"); } }));
vi.mock("next/cache", () => ({ unstable_cache: (load: unknown) => load, unstable_noStore: () => {}, revalidateTag: () => undefined }));
vi.mock("@/lib/club-context", () => ({ getClubContextBySlug: mocks.club }));
vi.mock("@/lib/public-club-time-zone", () => ({ readPublicClubTimeZone: mocks.zone }));
vi.mock("@/lib/telemetry/entitlement", () => ({ clubHasTelemetry: mocks.telemetry }));
vi.mock("@/lib/public-page-visibility-query", () => ({ fetchPublicPageVisibility: mocks.visibility }));
vi.mock("@/lib/academy-shell-branding", () => ({ loadAcademyShellBranding: mocks.branding }));
vi.mock("@/lib/public-cinematic-reads", () => ({ readCinematicHomepageContent: mocks.homepage }));
vi.mock("@/lib/cinematic-homepage-content", () => ({ withoutHiddenHomepageSections: (content: unknown) => content }));
vi.mock("@/lib/supabase-server", () => ({ createClient: async () => ({ schema: () => ({}) }), createPublicClient: () => ({ schema: () => ({}) }) }));

const passthrough = (children: ReactNode) => children;
vi.mock("@/components/cinematic/CinematicShell", () => ({ default: ({ children }: { children: ReactNode }) => passthrough(children) }));
vi.mock("@/components/cinematic/CinematicDisplayFont", () => ({ default: () => null }));
vi.mock("@/components/Nav", () => ({ default: () => null }));
vi.mock("@/components/Footer", () => ({ default: () => null }));
vi.mock("@/components/TemplateFontScope", () => ({ default: ({ children }: { children: ReactNode }) => passthrough(children) }));
vi.mock("@/components/sites/diverse-city/RouteLoadingSkeleton", () => ({ default: () => null }));
vi.mock("@/components/sites/diverse-city/Shell", () => ({ default: ({ children }: { children: ReactNode }) => passthrough(children) }));
vi.mock("@/components/sites/diverse-city/Nav", () => ({ default: () => null }));
vi.mock("@/components/sites/diverse-city/Footer", () => ({ default: () => null }));
vi.mock("@/components/ClubContextProvider", () => ({ ClubContextProvider: ({ children }: { children: ReactNode }) => passthrough(children) }));
vi.mock("@/components/ClubTimeZoneProvider", () => ({
  ClubTimeZoneProvider: ({ timeZone, children }: { timeZone: string; children: ReactNode }) => createElement("div", { "data-time-zone": timeZone }, children),
}));
vi.mock("@/components/PublicPageVisibilityProvider", () => ({
  PublicPageVisibilityProvider: ({ visibility, children }: { visibility: unknown; children: ReactNode }) => createElement("div", { "data-visibility": JSON.stringify(visibility) }, children),
}));
vi.mock("@/components/ClubBrandingProvider", () => ({
  ClubBrandingProvider: ({ children }: { initialBranding?: unknown; children: ReactNode }) => createElement("div", { "data-branding": "" }, children),
}));
vi.mock("@/components/telemetry/TelemetryContext", () => ({
  SiteTelemetry: ({ children }: { children: ReactNode }) => createElement("div", { "data-site-telemetry": "" }, children),
}));

import TenantLayout from "@/app/%5Fclubs/[slug]/layout";
import { ClubBrandingProvider } from "@/components/ClubBrandingProvider";

const render = async () => TenantLayout({ children: createElement("p", null, "page"), params: Promise.resolve({ slug: "any" }) });
const markup = async () => renderToStaticMarkup(await render());

/** Depth-first search of an element tree (the academy shell's header and footer slots, then props.children) for the first element matching `test`. */
function find(node: ReactNode, test: (element: ReactElement<Record<string, unknown>>) => boolean): ReactElement<Record<string, unknown>> | null {
  if (Array.isArray(node)) { for (const child of node) { const hit = find(child, test); if (hit) return hit; } return null; }
  if (!isValidElement(node)) return null;
  const element = node as ReactElement<Record<string, unknown>>;
  if (test(element)) return element;
  return find([element.props.header, element.props.footer, element.props.children] as ReactNode[], test);
}

let errorSpy: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
  mocks.club.mockResolvedValue(CLUB);
  mocks.zone.mockResolvedValue("America/Chicago");
  mocks.telemetry.mockResolvedValue(false);
  mocks.visibility.mockResolvedValue({ tickets: false });
  mocks.branding.mockResolvedValue({ crest: "c" });
  mocks.homepage.mockResolvedValue({});
});
afterEach(() => { errorSpy.mockRestore(); vi.clearAllMocks(); });

describe("club layout side reads fail open", () => {
  it("time zone: a rejecting zone read renders ClubTimeZoneProvider with America/Los_Angeles", async () => {
    expect(await markup()).toContain('data-time-zone="America/Chicago"');
    mocks.zone.mockRejectedValue(new Error("zone read failed"));
    const html = await markup();
    expect(html).toContain('data-time-zone="America/Los_Angeles"');
    expect(html).toContain("page");
  });

  it("branding: a rejecting loadAcademyShellBranding gives ClubBrandingProvider initialBranding={null}", async () => {
    mocks.club.mockResolvedValue(ACADEMY);
    // The header and the footer each sit in their own AcademyBranding; both must fail open.
    const brandedFrom = async () => {
      const tree = await render();
      const slots: ReactElement<Record<string, unknown>>[] = [];
      find(tree, (el) => {
        if (typeof el.type === "function" && el.type.name === "AcademyBranding") slots.push(el);
        return false;
      });
      expect(slots).toHaveLength(2);
      return Promise.all(slots.map(async (slot) => {
        const resolved = await (slot.type as (props: unknown) => Promise<ReactElement<Record<string, unknown>>>)(slot.props);
        expect(resolved.type).toBe(ClubBrandingProvider);
        return resolved.props.initialBranding;
      }));
    };
    expect(await brandedFrom()).toEqual([{ crest: "c" }, { crest: "c" }]);
    mocks.branding.mockRejectedValue(new Error("branding read failed"));
    expect(await brandedFrom()).toEqual([null, null]);
  });

  it("telemetry: a rejecting entitlement check does not mount SiteTelemetry (a true result does)", async () => {
    mocks.telemetry.mockResolvedValue(true);
    expect(await markup()).toContain("data-site-telemetry");
    mocks.telemetry.mockRejectedValue(new Error("entitlement read failed"));
    const html = await markup();
    expect(html).not.toContain("data-site-telemetry");
    expect(html).toContain("page");
  });

  it("visibility: a rejecting fetchPublicPageVisibility gives PublicPageVisibilityProvider visibility={}", async () => {
    expect(await markup()).toContain('data-visibility="{&quot;tickets&quot;:false}"');
    mocks.visibility.mockRejectedValue(new Error("visibility read failed"));
    const html = await markup();
    expect(html).toContain('data-visibility="{}"');
    expect(html).toContain("page");
  });

  it("the club-context lookup is NOT fail-open: a query failure still rejects the layout", async () => {
    mocks.club.mockRejectedValue(new Error("club query failed"));
    await expect(render()).rejects.toThrow("club query failed");
  });
});
