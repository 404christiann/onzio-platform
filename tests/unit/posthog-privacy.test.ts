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
import { FAKE_TOKEN } from "@/tests/helpers/fake-secrets";

const HOST = "https://posthog.example.test";
const KEY = "phc_test_key";
const TOKEN = FAKE_TOKEN;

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

// Form fields in three places: on the page when recording starts, added later, and in a dialog that
// sits outside the sign-ups wrapper.
const PLACES = ["load", "added", "dialog"] as const;
type Place = (typeof PLACES)[number];

/** One private value per input type, each in a form that type accepts. */
function fieldValues(place: Place) {
  const n = PLACES.indexOf(place) + 1;
  return {
    text: `${place}-text-Sam`,
    password: `${place}-password-Sam`,
    email: `${place}-sam@example.test`,
    search: `${place}-search-Sam`,
    tel: `${place}-tel-Sam`,
    url: `https://${place}-sam.example.test/`,
    number: `8675309001${n}`,
    date: `198${n}-06-15`,
    "datetime-local": `197${n}-06-15T13:37`,
    month: `196${n}-06`,
    week: `195${n}-W25`,
    time: `0${n}:37`,
    color: `#a1b2c${n}`,
    range: `7373123731${n}`,
    hidden: `${place}-hidden-Sam`,
    file: `C:\\fakepath\\${place}-file-Sam.jpg`,
    checkbox: `${place}-checkbox-Sam`,
    radio: `${place}-radio-Sam`,
    submit: `${place}-submit-Sam`,
    button: `${place}-button-Sam`,
    image: `${place}-image-Sam`,
    reset: `${place}-reset-Sam`,
    // A type this browser does not know reads as text.
    signature: `${place}-unknown-Sam`,
  };
}
// The recorder's maskAllInputs names a list of types, and these are not on it.
const UNMASKED_BY_RECORDER = ["file", "checkbox", "radio", "submit", "button", "image", "reset"] as const;

/** Every other private string in the same form. */
const otherFieldValues = (place: Place) =>
  ["radio-other", "textarea", "option", "buttonvalue", "buttontext"].map((name) => `${place}-${name}-Sam`);

function fieldsMarkup(place: Place) {
  const inputs = Object.keys(fieldValues(place))
    .map((type) => `<input type="${type}" data-field="${type}" name="${place}-${type}" min="0" max="999999999999">`)
    .join("");
  return `<form class="${place}-fields">${inputs}
    <input type="radio" name="${place}-radio" value="${place}-radio-other-Sam">
    <textarea data-field="textarea"></textarea>
    <select data-field="select"><option value="${place}-option-Sam">${place}-option-Sam</option></select>
    <select multiple><option value="${place}-option-Sam" selected>${place}-option-Sam</option></select>
    <button type="submit" value="${place}-buttonvalue-Sam">${place}-buttontext-Sam</button>
  </form>`;
}

/** Puts the values in, as a user or the app would, and announces the change. */
function fillFields(place: Place) {
  const form = document.querySelector(`.${place}-fields`)!;
  const changed = (field: Element) => field.dispatchEvent(new Event("change", { bubbles: true }));
  for (const [type, value] of Object.entries(fieldValues(place))) {
    const input = form.querySelector<HTMLInputElement>(`[data-field="${type}"]`)!;
    // A script cannot choose a file; this is the value a browser reports once a person has.
    if (type === "file") Object.defineProperty(input, "value", { configurable: true, get: () => value });
    else input.value = value;
    if (type === "checkbox" || type === "radio") input.checked = true;
    changed(input);
  }
  const textarea = form.querySelector("textarea")!;
  textarea.value = `${place}-textarea-Sam`;
  changed(textarea);
  changed(form.querySelector("select")!);
}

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
    ${fieldsMarkup("load")}
  </main>
  <div role="dialog" aria-label="${PRIVATE.portal}">${PRIVATE.portal}</div>
`;

beforeAll(async () => {
  blockNetwork();
  window.history.pushState({}, "", `/admin/homepage?q=${PRIVATE.search}&page=2#access_token=${TOKEN}`);
  document.title = PRIVATE.title;
  document.body.innerHTML = PAGE();
  fillFields("load"); // already filled in when the first full snapshot is taken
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
  document.querySelector("main")!.insertAdjacentHTML("beforeend", fieldsMarkup("added"));
  document.body.insertAdjacentHTML("beforeend", `<div role="dialog">${fieldsMarkup("dialog")}</div>`);
  await wait(100);
  PLACES.forEach(fillFields);
  await wait(2600);
}, 20_000);

afterAll(() => {
  sdk?.stopSessionRecording();
});

type Recorded = { type: number; data: { source?: number; text?: string; isChecked?: boolean } };
const unpack = (payloads: unknown[]) => payloads.flatMap((payload) => open(payload) as Recorded[]);
const sentRecording = () => unpack(events("$snapshot").map((data) => data.properties.$snapshot_data));
const inputEvents = (recorded: Recorded[]) => recorded.filter((event) => event.type === 3 && event.data.source === 5);

describe("classic admin PostHog, real SDK: form fields", () => {
  it("has a recorder that leaves some values clear in its input events, so masking them is up to us", () => {
    const raw = inputEvents(unpack(snapshotsBeforeSend)).map((event) => event.data.text);
    for (const place of PLACES) {
      for (const type of UNMASKED_BY_RECORDER) expect(raw, `${place} ${type}`).toContain(fieldValues(place)[type]);
    }
  });

  it("sends every input event with its value masked and its checked state kept", () => {
    const sentInputs = inputEvents(sentRecording());
    expect(sentInputs).toHaveLength(inputEvents(unpack(snapshotsBeforeSend)).length);
    expect(sentInputs.map((event) => event.data.text).filter((text) => text !== "*" && text !== "")).toEqual([]);
    expect(sentInputs.some((event) => event.data.isChecked === true)).toBe(true);
    expect(sentInputs.some((event) => event.data.isChecked === false)).toBe(true);
  });

  it("sends no field value by any route, the first full snapshot included", () => {
    const everything = JSON.stringify([sent.map(open), requests]);
    const values = PLACES.flatMap((place) => {
      const { time: _checkedAsAnInputEvent, file: _checkedByName, ...rest } = fieldValues(place);
      return [...Object.values(rest), `${place}-file-Sam`, ...otherFieldValues(place)];
    });
    expect([...values, "fakepath"].filter((value) => everything.includes(value))).toEqual([]);

    const snapshot = JSON.stringify(sentRecording().filter((event) => event.type === 2));
    for (const type of ["file", "checkbox", "radio", "submit", "button", "image"]) {
      expect(snapshot).toContain(`"type":"${type}"`);
    }
  });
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

  it("still says which tags were clicked", () => {
    const chains = events("$autocapture").map((data) => String(data.properties.$elements_chain));
    for (const chain of chains) expect(chain).toMatch(/^(button|a):nth-child="\d+"/);
    expect(chains.join()).not.toContain("[token]");
  });

  it("records no console, network or canvas data the remote config asked for", () => {
    // 6 is a recorder plugin event: console log or network capture. before_send drops them, so look
    // at what the recorder handed it.
    expect(unpack(snapshotsBeforeSend).filter((event) => event.type === 6)).toEqual([]);
  });

  it("loads no PostHog script the remote config asked for", () => {
    expect(scripts).toEqual([]);
  });
});
