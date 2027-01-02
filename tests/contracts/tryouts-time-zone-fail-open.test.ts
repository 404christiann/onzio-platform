import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The academy@1 tryouts page reads the club's time zone to decide which tryouts are still open. That read fails open
// to America/Los_Angeles at the call site. This is a real render of the page: the UNDERLYING loader
// (readPublicClubTimeZone) is mocked to reject and failOpen is NOT mocked, so removing failOpen from the page, or
// changing its fallback to another zone, fails here.
const ACADEMY = { id: "22222222-2222-4222-8222-222222222222", slug: "diverse-city", name: "Diverse City FC", presentationTemplateKey: "academy@1" };

// Still 2027-06-09 in America/Los_Angeles (22:00 PDT), already 2027-06-10 in UTC.
const NOW = new Date("2027-06-10T05:00:00Z");

const mocks = vi.hoisted(() => ({
  club: vi.fn(), zone: vi.fn(), tryouts: vi.fn(), contact: vi.fn(), content: vi.fn(), homepage: vi.fn(), onzio: {},
}));
vi.mock("next/navigation", () => ({
  notFound: () => { throw new Error("not found"); },
  redirect: (url: string) => { throw new Error(`redirect:${url}`); },
}));
vi.mock("next/cache", () => ({ unstable_cache: (load: unknown) => load, unstable_noStore: () => {}, revalidateTag: () => undefined }));
vi.mock("@/lib/club-context", () => ({ getClubContext: mocks.club }));
vi.mock("@/lib/public-club-time-zone", () => ({ readPublicClubTimeZone: mocks.zone }));
vi.mock("@/lib/public-cinematic-reads", () => ({ readCinematicHomepageContent: mocks.homepage }));
vi.mock("@/lib/supabase-server", () => ({ createClient: async () => ({ schema: () => mocks.onzio }), createPublicClient: () => ({ schema: () => mocks.onzio }) }));
vi.mock("@/lib/queries", () => ({ fetchTryouts: mocks.tryouts, fetchContactProfile: mocks.contact, fetchTryoutsPageContent: mocks.content }));
vi.mock("@/components/cinematic/CinematicDestination", () => ({ default: () => null }));

import TenantTryoutsPage from "@/app/%5Fclubs/[slug]/tryouts/page";
import { loadLinkedSignupForms } from "@/lib/signup-public-service";

const render = () => TenantTryoutsPage({ params: Promise.resolve({ slug: "diverse-city" }) });

let errorSpy: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
  mocks.club.mockResolvedValue(ACADEMY);
  mocks.tryouts.mockResolvedValue([]);
  mocks.contact.mockResolvedValue(null);
  mocks.content.mockResolvedValue(undefined);
});
afterEach(() => { errorSpy.mockRestore(); vi.useRealTimers(); vi.clearAllMocks(); });

describe("academy tryouts page time zone fails open", () => {
  it("a rejecting readPublicClubTimeZone still renders the page, with today computed in America/Los_Angeles", async () => {
    mocks.zone.mockRejectedValue({ code: "57014", message: "statement timeout" });

    const html = renderToStaticMarkup(await render());

    expect(mocks.zone).toHaveBeenCalledWith(ACADEMY.id);
    expect(html).toContain("Join Diverse City FC");
    // "2027-06-10" here would mean a UTC fallback; a rejection above would mean no fallback at all.
    expect(mocks.tryouts).toHaveBeenCalledTimes(1);
    expect(mocks.tryouts).toHaveBeenCalledWith(ACADEMY.id, mocks.onzio, "2027-06-09", loadLinkedSignupForms);
    expect(mocks.homepage).not.toHaveBeenCalled();
  });

  it("control: a successful zone read is what decides today (UTC gives the next day at the same instant)", async () => {
    mocks.zone.mockResolvedValue("UTC");

    const html = renderToStaticMarkup(await render());

    expect(html).toContain("Join Diverse City FC");
    expect(mocks.tryouts).toHaveBeenCalledWith(ACADEMY.id, mocks.onzio, "2027-06-10", loadLinkedSignupForms);
    expect(errorSpy).not.toHaveBeenCalled();
  });
});
