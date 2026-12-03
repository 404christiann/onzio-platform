/** @vitest-environment jsdom */
import React, { act, type AnchorHTMLAttributes, type ReactElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Plain functions (not vi.fn) so the global vi.resetAllMocks() in vitest.setup.ts leaves them alone.
const nav = vi.hoisted(() => ({ pathname: "/admin/homepage" }));
vi.mock("next/navigation", () => ({
  usePathname: () => nav.pathname,
  useRouter: () => ({ push: () => undefined, refresh: () => undefined }),
}));
vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: AnchorHTMLAttributes<HTMLAnchorElement> & { href: string; children?: ReactNode }) => <a href={href} {...rest}>{children}</a>,
}));
vi.mock("@/components/ClubContextProvider", () => ({
  useClubContext: () => ({
    id: "club-1", name: "Test City FC", slug: "test-city", role: "owner", presentationTemplateKey: "academy@1",
    storeEnabled: true, lifecycle: "active", kind: "customer", publicAccess: "live",
  }),
}));
vi.mock("@/components/ClubBrandingProvider", () => ({ useClubBranding: () => ({ clubLogoUrl: null }) }));
vi.mock("@/components/admin/AdminPortalProvider", () => ({ useAdminPortal: () => ({ flags: {} }) }));
vi.mock("@/components/admin/ui/useUnsavedGuard", () => ({
  useUnsavedGuard: () => (target: { continue: () => void }) => { target.continue(); return true; },
}));
vi.mock("@/lib/supabase-browser", () => ({
  createClient: () => ({ auth: { getUser: async () => ({ data: { user: null } }), signOut: async () => undefined } }),
}));
vi.mock("@/components/ResilientImage", () => ({ default: () => null }));
vi.mock("@/components/admin/AdminRouteSearch", () => ({ AdminRouteSearch: () => null }));
vi.mock("@/components/admin/AdminThemeToggle", () => ({ AdminThemeToggle: () => null }));
vi.mock("@/components/admin/AdminAccountMenu", () => ({ AdminAccountMenu: () => null }));
// The drawer primitives only lay out their children here: the shell's `open` state is the one thing that opens or closes it.
vi.mock("@/components/ui/sidebar", () => {
  type Props = { children?: ReactNode; render?: ReactElement; isActive?: boolean } & Record<string, unknown>;
  const pass = (Tag: "div" | "ul" | "li") => ({ children, render: _render, isActive: _active, ...rest }: Props) =>
    React.createElement(Tag, rest, children);
  return {
    SidebarProvider: ({ open, children }: { open: boolean; onOpenChange: (open: boolean) => void; children?: ReactNode }) =>
      <div data-sidebar-open={String(open)}>{children}</div>,
    Sidebar: pass("div"),
    SidebarHeader: pass("div"),
    SidebarContent: pass("div"),
    SidebarFooter: pass("div"),
    SidebarGroup: pass("div"),
    SidebarGroupContent: pass("div"),
    SidebarGroupLabel: ({ children, render: _render, ...rest }: Props) => React.createElement("button", { type: "button", ...rest }, children),
    SidebarMenu: pass("ul"),
    SidebarMenuItem: pass("li"),
    SidebarMenuButton: ({ children, render: _render, isActive: _active, ...rest }: Props) => React.createElement("a", rest, children),
  };
});

import AdminShell from "@/components/AdminShell";

let container: HTMLDivElement;
let root: Root;

async function render() {
  await act(async () => {
    root.render(<React.StrictMode><AdminShell><p>Page</p></AdminShell></React.StrictMode>);
  });
}

async function click(element: Element) {
  await act(async () => { element.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
}

const drawerTrigger = () => container.querySelector<HTMLButtonElement>('button[aria-label="Open admin navigation"]')!;
const groupToggle = (id: string) => container.querySelector<HTMLButtonElement>(`button[aria-controls="admin-nav-group-${id}"]`)!;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  nav.pathname = "/admin/homepage";
  // Below lg: the desktop listener must not close the drawer on its own.
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: false, media: query, onchange: null,
    addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent() { return false; },
  }));
  vi.stubGlobal("fetch", async () => ({ ok: true, json: async () => ({ isBillingAdmin: false }) }));
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe("AdminShell route reset", () => {
  it("closes the mobile drawer and opens the new route's group on navigation", async () => {
    await render();
    expect(drawerTrigger().getAttribute("aria-expanded")).toBe("false");
    expect(groupToggle("website").getAttribute("aria-expanded")).toBe("true");
    expect(groupToggle("competition").getAttribute("aria-expanded")).toBe("false");

    await click(drawerTrigger());
    expect(drawerTrigger().getAttribute("aria-expanded")).toBe("true");

    // Navigate to a page in another group without touching the drawer.
    nav.pathname = "/admin/roster";
    await render();
    expect(drawerTrigger().getAttribute("aria-expanded")).toBe("false");
    expect(container.querySelector("[data-sidebar-open]")!.getAttribute("data-sidebar-open")).toBe("false");
    expect(groupToggle("competition").getAttribute("aria-expanded")).toBe("true");
    expect(groupToggle("website").getAttribute("aria-expanded")).toBe("false");
  });
});
