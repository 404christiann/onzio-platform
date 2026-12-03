/** @vitest-environment jsdom */
import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The login page copies `?error=` into its alert during render. A mutable URLSearchParams stands in for next/navigation.
const nav = vi.hoisted(() => ({ params: new URLSearchParams() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => nav.params,
}));
vi.mock("@/lib/supabase-browser", () => ({ createClient: () => ({ auth: {} }) }));
vi.mock("@/components/ResilientImage", () => ({
  default: ({ src, alt }: { src: string; alt: string }) => <img src={src} alt={alt} />,
}));
vi.mock("@/components/admin/PostOtpPortalReveal", () => ({ default: () => null }));

import LoginPage from "@/app/admin/login/page";

let container: HTMLDivElement;
let root: Root;

function render() {
  act(() => root.render(<StrictMode><LoginPage /></StrictMode>));
}
const alertText = () => container.querySelector('[role="alert"]')?.textContent ?? null;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("LoginPage search-param error", () => {
  it("shows the session-expired message on the first render", () => {
    nav.params = new URLSearchParams("error=session_expired");
    render();
    expect(alertText()).toBe("Your Onzio session expired. Request a new code to continue.");
  });

  it("follows a new error reason when the search params change", () => {
    nav.params = new URLSearchParams("error=session_expired");
    render();
    nav.params = new URLSearchParams("error=not_authorized");
    render();
    expect(alertText()).toBe("This account is not an active administrator for this club.");
  });

  it("shows no alert without an error reason", () => {
    nav.params = new URLSearchParams();
    render();
    expect(alertText()).toBeNull();
  });
});
