// @vitest-environment jsdom
/**
 * Drives the real posthog-js recorder through the sign-ups section: opened first, left, entered again and
 * left again. Pop-ups render in document.body, outside the section's ph-no-capture wrapper, so only
 * stopping the recorder keeps them out.
 */
import { createElement, Fragment } from "react";
import { createPortal, flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, beforeAll, expect, it } from "vitest";

import { blockNetwork, open } from "@/tests/helpers/posthog-sdk";

const KEY = "phc_test_key";
const sent: { event: string; properties: Record<string, unknown> }[] = [];
const requests: { url: string; body: unknown }[] = [];
let sdk: typeof import("posthog-js").default;
let root: Root;
let useSessionReplayRoute: typeof import("@/hooks/useSessionReplayRoute").useSessionReplayRoute;

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const replay = () => JSON.stringify(sent.filter((data) => data.event === "$snapshot").map((data) => open(data.properties.$snapshot_data)));

function Admin({ path, marker, popUp }: { path: string; marker: string; popUp: boolean }) {
  useSessionReplayRoute(path);
  return createElement(
    Fragment,
    null,
    createElement("main", { key: marker, className: `${marker}-page` }),
    popUp && createPortal(
      createElement("div", { role: "dialog", className: `${marker}-dialog` }, createElement("input"), createElement("button", null, "Save")),
      document.body,
    ),
  );
}

const show = (path: string, marker: string, popUp = false) =>
  flushSync(() => root.render(createElement(Admin, { path, marker, popUp })));

/** The address changes, then React commits the new page and runs the hook, as a Next.js navigation does. */
function visit(path: string, marker: string) {
  window.history.pushState({}, "", path);
  show(path, marker);
}

/** Opens a pop-up, types and clicks in it. It stays open until the next visit. */
async function openPopUp(marker: string) {
  show(window.location.pathname, marker, true);
  await wait(50);
  const dialog = document.querySelector(`.${marker}-dialog`)!;
  const input = dialog.querySelector("input")!;
  input.value = marker;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  dialog.querySelector("button")!.click();
  await wait(50);
}

beforeAll(async () => {
  blockNetwork(requests);
  (window as unknown as Record<string, unknown>)._POSTHOG_REMOTE_CONFIG = {
    [KEY]: { config: { supportedCompression: ["gzip-js"], sessionRecording: { endpoint: "/s/", minimumDurationMilliseconds: 0 } }, siteApps: [] },
  };
  // After blockNetwork: the SDK keeps the fetch it finds when it loads.
  await import("posthog-js/dist/lazy-recorder");
  ({ useSessionReplayRoute } = await import("@/hooks/useSessionReplayRoute"));
  const analytics = await import("@/lib/admin-analytics");
  sdk = (await import("posthog-js")).default;

  root = createRoot(document.body.appendChild(document.createElement("div")));
  visit("/admin/signups/responses", "first");
  expect(analytics.initAdminAnalytics({ vercelEnv: "production", key: KEY, host: "https://posthog.example.test" })).toBe(true);
  sdk.on("eventCaptured", (data: unknown) => sent.push(data as (typeof sent)[number]));
  await wait(300);
  await openPopUp("first");

  visit("/admin/homepage", "home");
  await wait(300);
  await openPopUp("home");
  await wait(2300); // the recorder sends what it has every two seconds

  visit("/admin/signups/waivers", "second");
  await openPopUp("second");
  // Straight out again: anything recorded and still waiting would now be sent from an address that allows it.
  visit("/admin/schedule", "schedule");
  await wait(300);
  await openPopUp("schedule");
  await wait(2300);
}, 20_000);

afterAll(() => {
  sdk?.stopSessionRecording();
});

it("records the other admin pages, pop-ups included, before and after a visit to Sign-ups", () => {
  for (const marker of ["home-page", "home-dialog", "schedule-page", "schedule-dialog"]) expect(replay()).toContain(marker);
});

it("records nothing on a Sign-ups page or in its pop-ups, opened first or reached from another page", () => {
  expect(requests.length).toBeGreaterThan(0);
  const everything = JSON.stringify([sent.map(open), requests.map(open)]);
  for (const marker of ["first-", "second-"]) {
    expect(replay()).not.toContain(marker);
    expect(everything).not.toContain(`${marker}dialog`);
  }
  expect(replay()).not.toContain("/admin/signups");
});
