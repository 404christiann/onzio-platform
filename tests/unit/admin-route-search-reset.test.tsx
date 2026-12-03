/** @vitest-environment jsdom */
import { act, StrictMode, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const nav = vi.hoisted(() => ({ pathname: "/admin" }));
vi.mock("next/navigation", () => ({ usePathname: () => nav.pathname }));
// A plain conditional dialog: the test is about AdminRouteSearch's own open/query/highlight state, not the portal primitive.
vi.mock("@/components/admin/AdminModal", () => ({
  AdminModal: ({ open, children, "aria-label": label }: { open: boolean; children: ReactNode; "aria-label"?: string }) =>
    open ? <div role="dialog" aria-label={label}>{children}</div> : null,
}));
vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => <a href={href} {...rest}>{children}</a>,
}));

import { AdminRouteSearch, type AdminSearchRoute } from "@/components/admin/AdminRouteSearch";

const routes: AdminSearchRoute[] = [
  { href: "/admin/roster", label: "Roster players" },
  { href: "/admin/staff", label: "Staff players" },
  { href: "/admin/schedule", label: "Schedule" },
];

let container: HTMLDivElement;
let root: Root;

function render() {
  act(() => root.render(<StrictMode><AdminRouteSearch routes={routes} /></StrictMode>));
}

function trigger() {
  return container.querySelector<HTMLButtonElement>("button[aria-haspopup='dialog']")!;
}

function searchInput() {
  return container.querySelector<HTMLInputElement>("input[role='combobox']")!;
}

function typeInto(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function open() {
  const button = trigger();
  expect(button.textContent).toContain("Search admin pages");
  act(() => { button.click(); });
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  nav.pathname = "/admin";
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("AdminRouteSearch", () => {
  it("closes and clears the search when the pathname changes", () => {
    render();
    open();
    expect(trigger().getAttribute("aria-expanded")).toBe("true");
    expect(container.querySelector("[role='dialog']")).not.toBeNull();
    typeInto(searchInput(), "roster");
    expect(searchInput().value).toBe("roster");

    nav.pathname = "/admin/roster";
    render();
    expect(trigger().getAttribute("aria-expanded")).toBe("false");
    expect(container.querySelector("[role='dialog']")).toBeNull();

    // Reopening shows an empty query: the navigation cleared it, not just hid it.
    open();
    expect(searchInput().value).toBe("");
  });

  it("highlights the first row again when the query changes", () => {
    render();
    open();
    typeInto(searchInput(), "players");
    expect(container.querySelectorAll("[role='option']")).toHaveLength(2);

    act(() => { searchInput().dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })); });
    expect(searchInput().getAttribute("aria-activedescendant")).toBe("admin-search-result-1");
    expect(container.querySelector("#admin-search-result-1")!.getAttribute("aria-selected")).toBe("true");

    typeInto(searchInput(), "player");
    expect(container.querySelectorAll("[role='option']")).toHaveLength(2);
    expect(searchInput().getAttribute("aria-activedescendant")).toBe("admin-search-result-0");
    expect(container.querySelector("#admin-search-result-0")!.getAttribute("aria-selected")).toBe("true");
    expect(container.querySelector("#admin-search-result-1")!.getAttribute("aria-selected")).toBe("false");
  });
});
