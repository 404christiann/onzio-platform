// @vitest-environment jsdom
/**
 * Drives the real posthog-js SDK and its real replay recorder against a page full of fake family data,
 * with a remote project config that tries to switch every masking option off and every collector on.
 * Everything the SDK would send is decompressed and searched.
 */
import { gunzipSync } from "node:zlib";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { BeforeSendFn } from "posthog-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import SignupsLayout from "@/app/admin/(protected)/signups/layout";

const HOST = "https://posthog.example.test";
const KEY = "phc_test_key";
const TOKEN = "Abc123_def456-ghi789Jkl012mno345pqr678stu90";

// Every one of these is private. None may appear in anything the SDK sends.
const PRIVATE = {
  token: TOKEN,
  text: "Sam-Example-Child",
  email: "guardian@example.test",
  typed: "typed-secret-answer",
  attribute: "attr-Sam-Example",
  dataAttribute: "data-Sam-Example",
  title: "title-Sam-Example",
  search: "search-Sam-Example",
  blockedClass: "registrant-only-class",
  arrivedClass: "registrant-arrived-later-class",
  portal: "portal-Sam-Example",
  added: "added-later-Sam-Example",
  changedAttribute: "changed-later-Sam-Example",
  console: "console-Sam-Example",
  styleToken: "style-token-Sam-Example",
  inlineImage: "inline-image-Sam-Example",
  late: "late-field-Sam-Example",
  retitled: "retitled-Sam-Example",
  framed: "framed-Sam-Example",
};

const HOSTILE_REMOTE_CONFIG = {
  supportedCompression: ["gzip-js"],
  hasFeatureFlags: true,
  sessionRecording: {
    endpoint: "/s/",
    consoleLogRecordingEnabled: true,
    recordCanvas: true,
    canvasFps: 4,
    canvasQuality: "0.4",
    minimumDurationMilliseconds: 0,
    masking: { maskAllInputs: false, maskTextSelector: "", blockSelector: "", maskAllElementAttributes: false },
    networkPayloadCapture: { capturePerformance: true, recordHeaders: true, recordBody: true },
  },
  capturePerformance: { network_timing: true, web_vitals: true },
  autocaptureExceptions: true,
  captureDeadClicks: true,
  heatmaps: true,
  logs: { captureConsoleLogs: true },
  surveys: true,
  productTours: true,
  conversations: { enabled: true, token: "x" },
  elementsChainAsString: true,
  autocapture_opt_out: false,
};

const sent: unknown[] = [];
// Replay payloads as they reach before_send: what the recorder itself already removed.
const snapshotsBeforeSend: unknown[] = [];
const requests: { url: string; body: unknown }[] = [];
const scripts: string[] = [];
let sdk: typeof import("posthog-js").default;

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Replay payloads are gzip bytes in a latin1 string; open every one, however deep. */
function open(value: unknown): unknown {
  if (typeof value === "string") {
    return value.startsWith("\u001f\u008b") ? open(JSON.parse(gunzipSync(Buffer.from(value, "latin1")).toString("utf8"))) : value;
  }
  if (Array.isArray(value)) return value.map(open);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, open(item)]));
  }
  return value;
}

const events = (name: string) =>
  (sent as { event: string; properties: Record<string, unknown> }[]).filter((data) => data.event === name);
const replay = () => JSON.stringify(events("$snapshot").map((data) => open(data.properties.$snapshot_data)));

function blockNetwork() {
  // Plain functions, not vi.fn: the global mock reset must not give them their behaviour back.
  window.fetch = globalThis.fetch = (async (url: unknown, init?: { body?: unknown }) => {
    requests.push({ url: String(url), body: init?.body });
    return new Response("{}", { status: 200 });
  }) as typeof fetch;
  class SilentRequest {
    readyState = 4;
    status = 200;
    responseText = "{}";
    onreadystatechange: null | (() => void) = null;
    withCredentials = false;
    timeout = 0;
    private url = "";
    open(_method: string, url: string) { this.url = url; }
    setRequestHeader() {}
    send(body?: unknown) {
      requests.push({ url: this.url, body });
      this.onreadystatechange?.();
    }
  }
  window.XMLHttpRequest = globalThis.XMLHttpRequest = SilentRequest as unknown as typeof XMLHttpRequest;
  Object.defineProperty(window.navigator, "sendBeacon", {
    configurable: true,
    value: (url: string, body: unknown) => requests.push({ url, body }) > 0,
  });
}

/** A sign-ups screen as the real section layout renders it. */
const signupsScreen = (className: string) =>
  renderToStaticMarkup(
    createElement(SignupsLayout, {
      children: createElement(
        "div",
        { className, "data-state": "open" },
        PRIVATE.text,
        createElement("button", { id: className, type: "button" }, PRIVATE.text),
      ),
    }),
  );

const PAGE = () => `
  <main>
    <div class="visible-card-marker" data-state="open" style="color: red">
      <h2>${PRIVATE.text}</h2>
      <a id="mail" class="mail-link" href="mailto:${PRIVATE.email}" aria-label="${PRIVATE.attribute}" title="${PRIVATE.attribute}">${PRIVATE.email}</a>
      <a href="/signup/status/${TOKEN}">status</a>
      <img alt="${PRIVATE.attribute}" src="https://files.example.test/${PRIVATE.attribute}.png">
      <input placeholder="${PRIVATE.attribute}" value="${PRIVATE.typed}" data-name="${PRIVATE.dataAttribute}">
      <button id="save" data-guardian="${PRIVATE.dataAttribute}" name="${PRIVATE.attribute}">${PRIVATE.text}</button>
    </div>
    ${signupsScreen(PRIVATE.blockedClass)}
  </main>
  <div role="dialog" aria-label="${PRIVATE.portal}">${PRIVATE.portal}</div>
`;

beforeAll(async () => {
  blockNetwork();
  window.history.pushState({}, "", `/admin/homepage?q=${PRIVATE.search}&page=2#access_token=${TOKEN}`);
  document.title = PRIVATE.title;
  document.body.innerHTML = PAGE();
  (window as unknown as Record<string, unknown>)._POSTHOG_REMOTE_CONFIG = {
    [KEY]: { config: HOSTILE_REMOTE_CONFIG, siteApps: [] },
  };
  Object.defineProperty(document, "referrer", { configurable: true, value: `https://club.example.test/waiver/${TOKEN}` });
  new MutationObserver((records) => {
    for (const record of records) {
      for (const node of record.addedNodes) if (node instanceof HTMLScriptElement && node.src) scripts.push(node.src);
    }
  }).observe(document, { childList: true, subtree: true });

  await import("posthog-js/dist/lazy-recorder");
  const analytics = await import("@/lib/admin-analytics");
  sdk = (await import("posthog-js")).default;
  expect(analytics.initAdminAnalytics({ vercelEnv: "production", key: KEY, host: HOST })).toBe(true);
  sdk.on("eventCaptured", (data: unknown) => sent.push(data));
  const redact = sdk.config.before_send as BeforeSendFn;
  sdk.set_config({
    before_send: [
      (event) => {
        if (event?.event === "$snapshot") snapshotsBeforeSend.push(event.properties.$snapshot_data);
        return event;
      },
      redact,
    ],
  });
  analytics.identifyAdminSession({ userId: "user-1", clubId: "club-1", clubSlug: "alpha", role: "owner" });
  await wait(300);

  // Things that happen after recording starts: a click, typing, new nodes, changed attributes.
  document.getElementById("save")!.click();
  document.getElementById(PRIVATE.blockedClass)!.click();
  document.getElementById("mail")!.addEventListener("click", (event) => event.preventDefault());
  document.getElementById("mail")!.click();
  const input = document.querySelector("input")!;
  input.value = `${PRIVATE.typed} more`;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  const added = document.createElement("p");
  added.textContent = PRIVATE.added;
  added.setAttribute("title", PRIVATE.added);
  document.querySelector("main")!.appendChild(added);
  document.getElementById("mail")!.setAttribute("aria-label", PRIVATE.changedAttribute);
  console.log(PRIVATE.console);
  // Fields and attributes nobody told the recorder about.
  const card = document.querySelector<HTMLElement>(".visible-card-marker")!;
  card.style.backgroundImage = `url(https://files.example.test/a.png?token=${PRIVATE.styleToken}), url("data:image/png;base64,${PRIVATE.inlineImage}")`;
  card.insertAdjacentHTML(
    "beforeend",
    `<div class="late-fields">
      <select><option value="${PRIVATE.late}">${PRIVATE.late}</option></select>
      <textarea>${PRIVATE.late}</textarea>
      <div contenteditable="true">${PRIVATE.late}</div>
      <a href="tel:${PRIVATE.late}" data-phone="${PRIVATE.late}" data-brand-new="${PRIVATE.late}">${PRIVATE.late}</a>
      <meta name="guardian" content="${PRIVATE.late}">
      <iframe title="${PRIVATE.late}"></iframe>
    </div>`,
  );
  document.title = PRIVATE.retitled;
  await wait(100);
  card.querySelector("iframe")!.contentDocument!.body.innerHTML = `<p title="${PRIVATE.framed}">${PRIVATE.framed}</p>`;
  // A client-side navigation into the sign-ups section while the recorder is running.
  window.history.pushState({}, "", `/admin/signups/responses?q=${PRIVATE.search}`);
  document.querySelector("main")!.insertAdjacentHTML("beforeend", signupsScreen(PRIVATE.arrivedClass));
  await wait(100);
  document.getElementById(PRIVATE.arrivedClass)!.click();
  document.querySelector("main")!.appendChild(document.createElement("span")).textContent = PRIVATE.added;
  await wait(2600);
}, 20_000);

afterAll(() => {
  sdk?.stopSessionRecording();
});

describe("classic admin PostHog, real SDK", () => {
  it("actually records and autocaptures, so the checks below are not vacuous", () => {
    // Layout survives masking, and so do the things that happened after recording started.
    expect(replay()).toContain('"class":"visible-card-marker","data-state":"open","style":"color: red"');
    expect(replay()).toContain('"source":5'); // typing
    expect(replay()).toContain('"tagName":"p"'); // an added node
    expect(replay()).toContain('"aria-label":""'); // a changed attribute, blanked
    expect(replay()).toContain('"class":"late-fields"'); // fields added later
    // A paragraph inside the same-origin frame: rrweb tags frame content with the frame's rootId.
    expect(replay()).toMatch(/"tagName":"p","attributes":\{"title":""\},"childNodes":\[[^\]]*\],"rootId":\d+/);
    expect(replay()).toContain("url()"); // an inline style, kept without its address
    expect(events("$autocapture").length).toBeGreaterThan(0);
  });

  it("redacts the address the replay reports inside the recorder, before compression and before_send", () => {
    const raw = JSON.stringify(snapshotsBeforeSend.map(open));
    for (const address of ["/admin/homepage?q=[token]&page=2#access_token=[token]", "/admin/signups/responses?q=[token]"]) {
      expect(raw).toContain(address);
      expect(replay()).toContain(address);
    }
    expect(raw).not.toContain(PRIVATE.token);
    expect(raw).not.toContain(PRIVATE.search);
  });

  it("makes no feature flag request, which would skip before_send", () => {
    expect(requests.filter(({ url }) => url.includes("/flags"))).toEqual([]);
  });

  it.each(Object.entries(PRIVATE))("never sends the private %s", (_name, value) => {
    expect(replay()).not.toContain(value);
    expect(JSON.stringify(sent.map(open))).not.toContain(value);
    expect(JSON.stringify(requests)).not.toContain(value);
  });

  it("records nothing from inside the sign-ups section, on load or on a later navigation", () => {
    // Class names survive masking, so their absence means the whole subtree was left out.
    expect(replay()).not.toContain(PRIVATE.blockedClass);
    expect(replay()).not.toContain(PRIVATE.arrivedClass);
    expect(replay()).toContain('"class":"ph-no-capture contents"');
    // Only the two clicks outside the section were captured, not the two inside it.
    expect(events("$autocapture")).toHaveLength(2);
  });

  it("records no console, network or canvas data the remote config asked for", () => {
    const recorded = events("$snapshot").flatMap((data) => open(data.properties.$snapshot_data) as { type: number }[]);
    // 6 is a recorder plugin event: console log or network capture.
    expect(recorded.filter((event) => event.type === 6)).toEqual([]);
  });

  it("loads no PostHog script the remote config asked for", () => {
    expect(scripts).toEqual([]);
  });
});
