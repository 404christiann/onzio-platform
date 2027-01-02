import { createElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

// The Onzio assistant's page and tab (docs/specs/onzio-assistant.md, A3): both need the club's own switch on top of
// Sign-ups. The page runs for real; session, club, flags and Next.js navigation are stubbed.

class Navigation extends Error {
  constructor(readonly to: string) {
    super(to);
  }
}

const mocks = vi.hoisted(() => ({ flags: {} as Record<string, boolean>, role: "owner", forms: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Navigation(to);
  },
  notFound: () => {
    throw new Navigation("404");
  },
  usePathname: () => "/admin/signups/assistant",
  useRouter: () => ({ refresh: vi.fn() }),
}));
vi.mock("next/link", async () => {
  const react = await import("react");
  return {
    default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => react.createElement("a", { href, ...rest }, children),
  };
});
vi.mock("next/headers", () => ({ headers: async () => new Headers({ host: "alpha.example" }) }));
vi.mock("@/lib/supabase-server", () => ({ createClient: async () => ({}) }));
vi.mock("@/lib/auth-session", () => ({ requireFreshClubSession: async () => ({ userId: "user-1" }) }));
vi.mock("@/lib/club-context", () => ({
  getClubContext: async () => ({ id: "club-1", slug: "alpha", name: "Alpha", lifecycle: "active", publicAccess: "live", kind: "test", role: mocks.role }),
}));
vi.mock("@/lib/admin-portal", () => ({
  readAdminPortal: async () => ({ portal: "classic", flags: mocks.flags, timeZone: "UTC", timeZoneConfirmed: true }),
}));
vi.mock("@/lib/signups/forms-service", () => ({ listForms: mocks.forms }));

import Page from "@/app/admin/(protected)/signups/(builder)/assistant/page";
import Layout from "@/app/admin/(protected)/signups/(builder)/layout";
import type { AssistantScreen } from "@/components/admin/signups/assistant/AssistantScreen";
import { isReplayBlockedPath } from "@/lib/admin-analytics";

type ScreenProps = Parameters<typeof AssistantScreen>[0];

async function visit(flags: Record<string, boolean>): Promise<string | ScreenProps> {
  mocks.flags = flags;
  try {
    return (await Page() as ReactElement<ScreenProps>).props;
  } catch (error) {
    if (error instanceof Navigation) return error.to;
    throw error;
  }
}

const ON = { signups_v2: true, signups_assistant: true };
const form = (id: string, archived: boolean) => ({ id, slug: id, title: id, archived, availability: archived ? "archived" : "open" });

beforeEach(() => {
  mocks.role = "owner";
  mocks.forms.mockReset().mockResolvedValue([form("live", false), form("old", true)]);
});

describe("the assistant page", () => {
  it("answers 404 while its own switch is off, and reads nothing", async () => {
    expect(await visit({ signups_v2: true })).toBe("404");
    expect(await visit({ signups_v2: true, signups_assistant: false })).toBe("404");
    expect(mocks.forms).not.toHaveBeenCalled();
  });

  it("needs Sign-ups too, and an owner or admin", async () => {
    expect(await visit({ signups_assistant: true })).toBe("/admin");
    mocks.role = "member";
    expect(await visit(ON)).toBe("/admin/login?error=not_authorized");
  });

  it("says whether the club has a form to change, and an archived one does not count", async () => {
    for (const role of ["owner", "admin"]) {
      mocks.role = role;
      const props = await visit(ON);
      expect(props).toMatchObject({ canEdit: true, userId: "user-1", hasForms: true });
    }
    mocks.forms.mockResolvedValue([form("old", true)]);
    expect(await visit(ON)).toMatchObject({ hasForms: false });
  });

  it("shows the ball, and the trophy only to a league", async () => {
    expect(await visit(ON)).toMatchObject({ mascot: "ball" });
    expect(await visit({ ...ON, league: true })).toMatchObject({ mascot: "trophy" });
  });

  it("is never recorded by session replay", () => {
    expect(isReplayBlockedPath("/admin/signups/assistant")).toBe(true);
  });
});

describe("the Assistant tab", () => {
  const tabs = async (flags: Record<string, boolean>) => {
    mocks.flags = flags;
    const html = renderToStaticMarkup(createElement("div", null, await Layout({ children: null })));
    return [...html.matchAll(/<a href="\/admin\/signups\/([^"]+)"/g)].map((match) => match[1]);
  };

  it("comes first, and only with the switch on", async () => {
    expect(await tabs({ signups_v2: true })).toEqual(["forms", "responses", "waivers", "payment-methods"]);
    expect(await tabs(ON)).toEqual(["assistant", "forms", "responses", "waivers", "payment-methods"]);
  });
});
