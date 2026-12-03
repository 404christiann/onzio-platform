/** @vitest-environment jsdom */
import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AdminPortalProvider, useAdminPortal } from "@/components/admin/AdminPortalProvider";
import type { AdminPortalSettings } from "@/lib/admin-portal";

let container: HTMLDivElement;
let root: Root;

function Probe() {
  const settings = useAdminPortal();
  return <p data-zone={settings.timeZone} data-flags={JSON.stringify(settings.flags)} />;
}

function render(settings: AdminPortalSettings) {
  // isOwner=false keeps the browser time-zone POST out of the way.
  act(() => root.render(
    <StrictMode><AdminPortalProvider settings={settings} isOwner={false}><Probe /></AdminPortalProvider></StrictMode>,
  ));
}
const probe = () => container.querySelector("p")!;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal("fetch", vi.fn());
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe("AdminPortalProvider settings prop", () => {
  it("passes new settings to consumers when the prop changes", () => {
    render({ portal: "classic", flags: { a: true }, timeZone: "America/Los_Angeles", timeZoneConfirmed: true });
    expect(probe().dataset.zone).toBe("America/Los_Angeles");
    expect(probe().dataset.flags).toBe('{"a":true}');

    render({ portal: "classic", flags: { b: false }, timeZone: "Europe/London", timeZoneConfirmed: true });
    expect(probe().dataset.zone).toBe("Europe/London");
    expect(probe().dataset.flags).toBe('{"b":false}');
    expect(fetch).not.toHaveBeenCalled();
  });
});
