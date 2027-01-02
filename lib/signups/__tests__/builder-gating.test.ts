import { existsSync, readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  createClient: vi.fn(),
  requireFreshClubSession: vi.fn(),
  getClubContext: vi.fn(),
  readAdminPortal: vi.fn(),
  redirect: vi.fn((to: string) => {
    throw new Error(`REDIRECT:${to}`);
  }),
}));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ host: "alpha.example" }) }));
vi.mock("next/navigation", () => ({ redirect: mocks.redirect }));
vi.mock("@/lib/supabase-server", () => ({ createClient: mocks.createClient }));
vi.mock("@/lib/auth-session", () => ({ requireFreshClubSession: mocks.requireFreshClubSession }));
vi.mock("@/lib/club-context", () => ({ getClubContext: mocks.getClubContext }));
vi.mock("@/lib/admin-portal", () => ({ readAdminPortal: mocks.readAdminPortal }));

import { loadSignupsAdminPage } from "@/lib/admin-tab-page";

const ROOT = resolve(__dirname, "../../..");
const SIGNUPS = resolve(ROOT, "app/admin/(protected)/signups");
const read = (path: string) => readFileSync(path, "utf8");

beforeEach(() => {
  mocks.redirect.mockClear();
  mocks.createClient.mockResolvedValue({});
  mocks.requireFreshClubSession.mockResolvedValue({ userId: "u1" });
  mocks.getClubContext.mockResolvedValue({
    id: "c1",
    slug: "alpha",
    name: "Alpha",
    lifecycle: "active",
    publicAccess: "live",
    kind: "customer",
    role: "owner",
    storeEnabled: true,
    presentationTemplateKey: "academy@1",
  });
});

describe("loadSignupsAdminPage", () => {
  it("redirects to /admin when admin_flags.signups_v2 is off", async () => {
    mocks.readAdminPortal.mockResolvedValue({ portal: "classic", flags: {}, timeZone: "UTC", timeZoneConfirmed: true });
    await expect(loadSignupsAdminPage()).rejects.toThrow("REDIRECT:/admin");
    expect(mocks.redirect).toHaveBeenCalledWith("/admin");
  });
});

describe("signups route gating", () => {
  it("gates the builder routes through (builder)/layout.tsx", () => {
    const layout = read(resolve(SIGNUPS, "(builder)/layout.tsx"));
    expect(layout).toMatch(/import\s*\{\s*loadSignupsAdminPage\s*\}\s*from\s*"@\/lib\/admin-tab-page"/);
    expect(layout).toMatch(/await loadSignupsAdminPage\(\)/);
    for (const route of ["page.tsx", "forms/page.tsx", "forms/new/page.tsx", "forms/[formId]/page.tsx", "payment-methods/page.tsx"]) {
      expect(existsSync(resolve(SIGNUPS, "(builder)", route)), route).toBe(true);
    }
  });

  it("keeps the waivers page outside any signups_v2 gate", () => {
    // Nothing between the protected admin layout and the waivers page may gate on the flag.
    expect(existsSync(resolve(SIGNUPS, "waivers/layout.tsx"))).toBe(false);
    expect(existsSync(resolve(SIGNUPS, "waivers/page.tsx"))).toBe(true);
    // The one section-level file is the analytics privacy wrapper. It imports only types and awaits
    // nothing, so it cannot gate the page.
    const topLevel = readdirSync(SIGNUPS, { withFileTypes: true });
    expect(topLevel.filter((entry) => entry.isFile()).map((entry) => entry.name)).toEqual(["layout.tsx"]);
    const wrapper = read(resolve(SIGNUPS, "layout.tsx"));
    expect(wrapper.match(/^import .*$/gm)).toEqual(['import type { ReactNode } from "react";']);
    expect(wrapper).not.toMatch(/\basync\b|\bawait\b|redirect|notFound/);

    const gate = /loadSignupsAdminPage|canSeeSignupsV2|signups_v2|SIGNUPS_V2_FLAG/;
    const chain = [
      resolve(SIGNUPS, "layout.tsx"),
      resolve(ROOT, "app/admin/(protected)/layout.tsx"),
      resolve(ROOT, "app/admin/layout.tsx"),
      resolve(ROOT, "app/layout.tsx"),
    ];
    for (const file of chain) {
      if (existsSync(file)) expect(read(file), file).not.toMatch(gate);
    }

    // SIGNUPS P8: the waivers page may read the flag to pick its frame, but never gates on it: no
    // gate loader, and its only redirect is the role check.
    const waivers = read(resolve(SIGNUPS, "waivers/page.tsx"));
    expect(waivers).not.toMatch(/loadSignupsAdminPage|canSeeSignupsV2/);
    expect(waivers).toContain("readAdminPortal(supabase, club.id)");
    expect(waivers.match(/redirect\(/g)).toEqual(["redirect("]);
    expect(waivers).toContain('redirect("/admin/login?error=not_authorized");');
    expect(waivers).not.toMatch(/notFound\(/);
  });

  it("opens the /admin/signups index on the sign-ups list", () => {
    const index = read(resolve(SIGNUPS, "(builder)/page.tsx"));
    expect(index).toMatch(/await loadSignupsAdminPage\(\);\s*redirect\("\/admin\/signups\/responses"\);/);
    expect(index).not.toContain('redirect("/admin/signups/forms")');
  });
});
