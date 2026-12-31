// @vitest-environment jsdom
/**
 * Drives the real posthog-js recorder through the sign-ups section: opened first, left, entered again and
 * left again. Pop-ups render in document.body, outside the section's ph-no-capture wrapper, so only
 * stopping the recorder keeps them out.
 */
import { afterAll, beforeAll, expect, it } from "vitest";

import { blockNetwork, open } from "@/tests/helpers/posthog-sdk";

const KEY = "phc_test_key";
const sent: { event: string; properties: Record<string, unknown> }[] = [];
const requests: { url: string; body: unknown }[] = [];
let sdk: typeof import("posthog-js").default;
let analytics: typeof import("@/lib/admin-analytics");

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const replay = () => JSON.stringify(sent.filter((data) => data.event === "$snapshot").map((data) => open(data.properties.$snapshot_data)));

/** As a Next.js navigation commits: address, new page, then the layout effect, all in one task. */
function visit(path: string, marker: string) {
  window.history.pushState({}, "", path);
  document.body.innerHTML = `<main class="${marker}-page"><input class="${marker}-input"></main>`;
  analytics.updateSessionReplay(path);
}

/** A pop-up, with typing and a click in it. */
async function usePopUp(marker: string) {
  document.body.insertAdjacentHTML("beforeend", `<div role="dialog" class="${marker}-dialog"><input><button>Save</button></div>`);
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
  await import("posthog-js/dist/lazy-recorder");
  analytics = await import("@/lib/admin-analytics");
  sdk = (await import("posthog-js")).default;

  visit("/admin/signups/responses", "first");
  expect(analytics.initAdminAnalytics({ vercelEnv: "production", key: KEY, host: "https://posthog.example.test" })).toBe(true);
  sdk.on("eventCaptured", (data: unknown) => sent.push(data as (typeof sent)[number]));
  await wait(300);
  await usePopUp("first");

  visit("/admin/homepage", "home");
  await wait(300);
  await usePopUp("home");
  await wait(2300); // the recorder sends what it has every two seconds

  visit("/admin/signups/waivers", "second");
  await usePopUp("second");
  await wait(2300);

  visit("/admin/schedule", "schedule");
  await wait(300);
  await usePopUp("schedule");
  await wait(2300);
}, 20_000);

afterAll(() => {
  sdk?.stopSessionRecording();
});

it("records the other admin pages, pop-ups included, before and after a visit to Sign-ups", () => {
  for (const marker of ["home-page", "home-dialog", "schedule-page", "schedule-dialog"]) expect(replay()).toContain(marker);
});

it("records nothing on a Sign-ups page or in its pop-ups, opened first or reached from another page", () => {
  const everything = JSON.stringify([sent.map(open), requests.map(open)]);
  for (const marker of ["first-", "second-"]) {
    expect(replay()).not.toContain(marker);
    expect(everything).not.toContain(`${marker}dialog`);
  }
  expect(replay()).not.toContain("/admin/signups");
});
