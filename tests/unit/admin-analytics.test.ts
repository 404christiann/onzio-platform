import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FAKE_TOKEN } from "@/tests/helpers/fake-secrets";

const posthog = vi.hoisted(() => ({
  init: vi.fn(),
  identify: vi.fn(),
  register: vi.fn(),
  capture: vi.fn(),
  reset: vi.fn(),
  startSessionRecording: vi.fn(),
  stopSessionRecording: vi.fn(),
}));
vi.mock("posthog-js", () => ({ default: posthog }));

const PRODUCTION = { vercelEnv: "production", key: "phc_test_key" };
const IDENTITY = { userId: "user-1", clubId: "club-1", clubSlug: "rose-city", role: "owner" } as const;

// Each case gets fresh module state (the wrapper remembers init and club context).
async function load() {
  vi.resetModules();
  return import("@/lib/admin-analytics");
}

function postHogCalls() {
  return Object.values(posthog).reduce((count, fn) => count + fn.mock.calls.length, 0);
}

const browser = { location: { pathname: "/admin/homepage" } };

beforeEach(() => {
  browser.location.pathname = "/admin/homepage";
  vi.stubGlobal("window", browser);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("resolveAdminAnalyticsConfig", () => {
  it("needs both Vercel production and a key", async () => {
    const { resolveAdminAnalyticsConfig } = await load();
    expect(resolveAdminAnalyticsConfig({ vercelEnv: "production" })).toBeNull();
    expect(resolveAdminAnalyticsConfig({ vercelEnv: "production", key: "  " })).toBeNull();
    expect(resolveAdminAnalyticsConfig({ vercelEnv: "preview", key: "phc_test_key" })).toBeNull();
    expect(resolveAdminAnalyticsConfig({ key: "phc_test_key" })).toBeNull();
  });

  it("defaults the host to PostHog US cloud and honours an override", async () => {
    const { resolveAdminAnalyticsConfig } = await load();
    expect(resolveAdminAnalyticsConfig(PRODUCTION)).toEqual({ key: "phc_test_key", host: "https://us.i.posthog.com" });
    expect(resolveAdminAnalyticsConfig({ ...PRODUCTION, host: "https://eu.i.posthog.com" })?.host).toBe("https://eu.i.posthog.com");
  });
});

describe("silent no-op", () => {
  it.each([
    ["no key", { vercelEnv: "production" }],
    ["preview deployment", { vercelEnv: "preview", key: "phc_test_key" }],
    ["local development", { key: "phc_test_key" }],
  ])("does nothing with %s", async (_label, env) => {
    const analytics = await load();
    expect(analytics.initAdminAnalytics(env)).toBe(false);
    analytics.identifyAdminSession(IDENTITY);
    analytics.trackAdminEvent("admin_tab_viewed", { tab: "homepage" });
    analytics.trackAdminEvent("admin_checkout_started");
    analytics.resetAdminAnalytics();
    expect(postHogCalls()).toBe(0);
  });

  it("does nothing on the server even with a production key", async () => {
    vi.unstubAllGlobals();
    const analytics = await load();
    expect(analytics.initAdminAnalytics(PRODUCTION)).toBe(false);
    analytics.trackAdminEvent("admin_tab_viewed", { tab: "homepage" });
    expect(postHogCalls()).toBe(0);
  });

  it("does nothing before init", async () => {
    const analytics = await load();
    analytics.identifyAdminSession(IDENTITY);
    analytics.trackAdminEvent("admin_modal_opened", { modal: "schedule:dialog" });
    analytics.resetAdminAnalytics();
    expect(postHogCalls()).toBe(0);
  });
});

describe("initAdminAnalytics", () => {
  it("initializes once with the masked, identified-only config", async () => {
    const { initAdminAnalytics } = await load();
    expect(initAdminAnalytics(PRODUCTION)).toBe(true);
    expect(initAdminAnalytics(PRODUCTION)).toBe(true);
    expect(posthog.init).toHaveBeenCalledTimes(1);
    expect(posthog.init).toHaveBeenCalledWith("phc_test_key", {
      api_host: "https://us.i.posthog.com",
      person_profiles: "identified_only",
      capture_pageview: false,
      capture_pageleave: true,
      autocapture: { dom_event_allowlist: ["click"], element_attribute_ignorelist: ["value"], capture_copied_text: false },
      mask_all_text: true,
      mask_all_element_attributes: true,
      property_denylist: ["title", "$title"],
      session_recording: {
        maskAllInputs: true,
        maskTextSelector: "*",
        maskAllElementAttributes: false,
        maskAttributeFn: expect.any(Function),
        maskCapturedNetworkRequestFn: expect.any(Function),
        slimDOMOptions: { comment: true, script: true },
        recordHeaders: false,
        recordBody: false,
        captureCanvas: { recordCanvas: false },
      },
      disable_session_recording: false,
      enable_recording_console_log: false,
      capture_heatmaps: false,
      capture_dead_clicks: false,
      capture_exceptions: false,
      capture_performance: false,
      disable_surveys: true,
      disable_conversations: true,
      disable_product_tours: true,
      disable_web_experiments: true,
      opt_in_site_apps: false,
      advanced_disable_feature_flags: true,
      advanced_disable_feature_flags_on_first_load: true,
      save_referrer: false,
      save_campaign_params: false,
      prepare_external_dependency_script: expect.any(Function),
      before_send: expect.any(Function),
    });
  });

  it("lets PostHog load the replay recorder and no other script", async () => {
    const { initAdminAnalytics } = await load();
    initAdminAnalytics(PRODUCTION);
    const prepare = posthog.init.mock.calls[0][1].prepare_external_dependency_script as (script: { src: string }) => unknown;
    const load_ = (name: string) => prepare({ src: `https://us-assets.i.posthog.com/static/${name}` });

    for (const name of ["lazy-recorder.js?v=1.454.3", "1.454.3/lazy-recorder.js", "1.454.3/posthog-recorder.js", "recorder.js"]) {
      expect(load_(name), name).not.toBeNull();
    }
    for (const name of [
      "logs.js", "surveys.js", "toolbar.js", "exception-autocapture.js", "web-vitals.js", "dead-clicks-autocapture.js",
      "conversations.js", "product-tours.js", "lazy-recorder.js/logs.js", "evil-lazy-recorder.js", "logs.js?x=/static/recorder.js",
    ]) {
      expect(load_(name), name).toBeNull();
    }
  });

  it("before_send removes tokens and drops an event it cannot check", async () => {
    const analytics = await load();
    analytics.initAdminAnalytics(PRODUCTION);
    const beforeSend = posthog.init.mock.calls[0][1].before_send as (event: unknown) => unknown;
    const token = FAKE_TOKEN;

    expect(beforeSend({ event: "$autocapture", properties: { $referrer: `https://club.example.test/waiver/${token}` } }))
      .toEqual({ event: "$autocapture", properties: { $referrer: "https://club.example.test/waiver/[token]" } });

    const unreadable = { event: "$autocapture", properties: {} as Record<string, unknown> };
    Object.defineProperty(unreadable.properties, "$current_url", {
      enumerable: true,
      get() { throw new Error("boom"); },
    });
    expect(beforeSend(unreadable)).toBeNull();
  });
});

describe("before_send: replay input events", () => {
  async function beforeSend() {
    const analytics = await load();
    analytics.initAdminAnalytics(PRODUCTION);
    return posthog.init.mock.calls[0][1].before_send as (event: unknown) => unknown;
  }
  const snapshot = (data: unknown) => ({ event: "$snapshot", properties: { $session_id: "s", $snapshot_data: data } });
  const recorded = (event: unknown) => (event as { properties: { $snapshot_data: unknown[] } }).properties.$snapshot_data;
  const input = { type: 3, timestamp: 1, data: { source: 5, id: 7, text: "C:\\fakepath\\kid.jpg", isChecked: true } };

  it("masks the value, keeps the checked state, and leaves the recorder's own event alone", async () => {
    const event = snapshot([input, { ...input, data: { source: 5, id: 8, text: "", isChecked: false } }]);
    const before = structuredClone(event);

    expect(recorded((await beforeSend())(event))).toEqual([
      { type: 3, timestamp: 1, data: { source: 5, id: 7, text: "*", isChecked: true } },
      { type: 3, timestamp: 1, data: { source: 5, id: 8, text: "", isChecked: false } },
    ]);
    expect(event).toEqual(before);
  });

  it("keeps no field of an input event that it does not know", async () => {
    const event = snapshot([{ ...input, data: { ...input.data, selectedOptionIds: [3], label: "Sam Example" } }]);
    expect(recorded((await beforeSend())(event))).toEqual([{ ...input, data: { source: 5, id: 7, text: "*", isChecked: true } }]);
  });

  it("drops plugin events and event types the recorder does not have", async () => {
    const meta = { type: 4, timestamp: 1, data: { width: 1, height: 1 } };
    const event = snapshot([meta, { type: 6, data: { plugin: "rrweb/console@1", payload: "Sam" } }, { type: 99, data: "Sam" }]);
    expect(recorded((await beforeSend())(event))).toEqual([meta]);
  });

  it.each([
    ["the recording is one compressed string", "\u001f\u008bSam"],
    ["the recording is one event, not a list", input],
    ["there is no recording", undefined],
    ["an event is a compressed string", ["\u001f\u008bSam"]],
    ["a change is a compressed string", [{ type: 3, cv: "2024-10", data: "\u001f\u008bSam" }]],
    ["a change does not say what it is", [{ type: 3, data: { text: "Sam" } }]],
    ["an input event is not for one field", [{ type: 3, data: { source: 5, id: "Sam", text: "Sam" } }]],
    ["events are nested in a batch", [[input]]],
  ])("sends nothing when %s", async (_label, data) => {
    expect((await beforeSend())(snapshot(data))).toBeNull();
  });
});

describe("identifyAdminSession", () => {
  it("sends only the opaque ids and role, stripping PII keys", async () => {
    const analytics = await load();
    analytics.initAdminAnalytics(PRODUCTION);
    const withPii = {
      ...IDENTITY,
      email: "owner@example.com",
      name: "Pat Owner",
      billingEmail: "billing@example.com",
      phone: "555-0100",
    };
    analytics.identifyAdminSession(withPii as typeof IDENTITY);

    const clubContext = { club_id: "club-1", club_slug: "rose-city", role: "owner" };
    expect(posthog.identify).toHaveBeenCalledWith("user-1", clubContext);
    expect(posthog.register).toHaveBeenCalledWith(clubContext);

    analytics.trackAdminEvent("admin_content_saved", { editor: "homepage" });
    expect(posthog.capture).toHaveBeenCalledWith("admin_content_saved", { editor: "homepage", ...clubContext });

    const sent = JSON.stringify([posthog.identify.mock.calls, posthog.register.mock.calls, posthog.capture.mock.calls]);
    for (const pii of ["owner@example.com", "Pat Owner", "billing@example.com", "555-0100"]) {
      expect(sent).not.toContain(pii);
    }
  });
});

describe("session replay on Sign-ups pages", () => {
  it("blocks the whole section and nothing else", async () => {
    const { isReplayBlockedPath } = await load();
    for (const path of ["/admin/signups", "/admin/signups/", "/admin/signups/responses/1", "/admin/signups/waivers"]) {
      expect(isReplayBlockedPath(path), path).toBe(true);
    }
    for (const path of ["/admin", "/admin/homepage", "/admin/signups-help"]) expect(isReplayBlockedPath(path), path).toBe(false);
  });

  it("starts with recording off when the first page is a Sign-ups page", async () => {
    browser.location.pathname = "/admin/signups/responses";
    const { initAdminAnalytics } = await load();
    initAdminAnalytics(PRODUCTION);
    expect(posthog.init.mock.calls[0][1].disable_session_recording).toBe(true);
  });

  it("stops on the way in, starts on the way out, and does neither while moving within one side", async () => {
    const analytics = await load();
    analytics.updateSessionReplay("/admin/signups");
    expect(postHogCalls()).toBe(0);
    analytics.initAdminAnalytics(PRODUCTION);
    analytics.updateSessionReplay("/admin/schedule");
    analytics.updateSessionReplay("/admin/signups");
    analytics.updateSessionReplay("/admin/signups/waivers");
    expect(posthog.stopSessionRecording).toHaveBeenCalledTimes(1);
    expect(posthog.startSessionRecording).not.toHaveBeenCalled();
    analytics.updateSessionReplay("/admin/homepage");
    expect(posthog.startSessionRecording).toHaveBeenCalledTimes(1);
  });

  it("stays off when the admin is reopened on a Sign-ups page", async () => {
    const analytics = await load();
    analytics.initAdminAnalytics(PRODUCTION);
    analytics.pauseAdminAnalytics();
    browser.location.pathname = "/admin/signups";
    analytics.initAdminAnalytics(PRODUCTION);
    expect(posthog.startSessionRecording).not.toHaveBeenCalled();
    analytics.updateSessionReplay("/admin/homepage");
    expect(posthog.startSessionRecording).toHaveBeenCalledTimes(1);
  });

  it("before_send drops a snapshot on a Sign-ups page and still sends other events", async () => {
    const analytics = await load();
    analytics.initAdminAnalytics(PRODUCTION);
    const beforeSend = posthog.init.mock.calls[0][1].before_send as (event: unknown) => unknown;
    browser.location.pathname = "/admin/signups/responses";
    expect(beforeSend({ event: "$snapshot", properties: { $snapshot_data: [] } })).toBeNull();
    expect(beforeSend({ event: "admin_tab_viewed", properties: {} })).not.toBeNull();
  });
});

describe("leaving the classic admin", () => {
  it("logout stops replay, resets PostHog and makes later calls no-ops", async () => {
    const analytics = await load();
    analytics.initAdminAnalytics(PRODUCTION);
    analytics.identifyAdminSession(IDENTITY);
    analytics.resetAdminAnalytics();

    expect(posthog.stopSessionRecording).toHaveBeenCalledTimes(1);
    expect(posthog.reset).toHaveBeenCalledTimes(1);
    expect(posthog.stopSessionRecording.mock.invocationCallOrder[0]).toBeLessThan(posthog.reset.mock.invocationCallOrder[0]);
    analytics.trackAdminEvent("admin_tab_viewed", { tab: "dashboard" });
    analytics.identifyAdminSession(IDENTITY);
    expect(posthog.capture).not.toHaveBeenCalled();
    expect(posthog.identify).toHaveBeenCalledTimes(1);
  });

  it("an unmount pauses capture; coming back resumes replay without a second init and with a fresh identity", async () => {
    const analytics = await load();
    analytics.initAdminAnalytics(PRODUCTION);
    analytics.identifyAdminSession(IDENTITY);
    analytics.pauseAdminAnalytics();
    expect(posthog.stopSessionRecording).toHaveBeenCalledTimes(1);
    analytics.trackAdminEvent("admin_tab_viewed", { tab: "dashboard" });
    expect(posthog.capture).not.toHaveBeenCalled();

    expect(analytics.initAdminAnalytics(PRODUCTION)).toBe(true);
    expect(posthog.init).toHaveBeenCalledTimes(1);
    expect(posthog.startSessionRecording).toHaveBeenCalledTimes(1);
    analytics.trackAdminEvent("admin_tab_viewed", { tab: "dashboard" });
    expect(posthog.capture).toHaveBeenCalledTimes(1);
  });

  it("before_send drops everything (events, $pageleave, replay snapshots) off a classic admin page or while paused", async () => {
    const analytics = await load();
    analytics.initAdminAnalytics(PRODUCTION);
    const beforeSend = posthog.init.mock.calls[0][1].before_send as (event: unknown) => unknown;
    const event = { event: "$snapshot", properties: { $snapshot_data: [] } };

    expect(beforeSend(event)).toBe(event);
    for (const pathname of ["/admin/login", "/admin/login?error=session_expired", "/admin/auth/callback", "/", "/schedule"]) {
      browser.location.pathname = pathname.split("?")[0];
      expect(beforeSend(event)).toBeNull();
    }
    browser.location.pathname = "/admin/homepage";
    analytics.pauseAdminAnalytics();
    expect(beforeSend(event)).toBeNull();
  });
});

describe("isClassicAdminPath", () => {
  it("accepts /admin pages and rejects login, auth and public pages", async () => {
    const { isClassicAdminPath } = await load();
    for (const path of ["/admin", "/admin/homepage", "/admin/seasons/totals", "/admin/login-help"]) expect(isClassicAdminPath(path)).toBe(true);
    for (const path of ["/admin/login", "/admin/login/verify", "/admin/auth", "/admin/auth/callback", "/", "/administrator", "/news"]) {
      expect(isClassicAdminPath(path)).toBe(false);
    }
  });
});

describe("adminTabForPath", () => {
  it("maps paths to static route ids, never the raw URL", async () => {
    const { adminTabForPath } = await import("@/lib/admin-analytics");
    expect(adminTabForPath("/admin")).toBe("dashboard");
    expect(adminTabForPath("/admin/homepage")).toBe("homepage");
    expect(adminTabForPath("/admin/seasons/totals")).toBe("seasons");
    expect(adminTabForPath("/admin/season-membership")).toBe("season-membership");
    expect(adminTabForPath("/admin/schedule/0d9c1f7e-1234")).toBe("schedule");
    expect(adminTabForPath("/admin/not-a-route")).toBe("other");
  });
});
