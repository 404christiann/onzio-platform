import posthog from "posthog-js";

import { ADMIN_ROUTE_MANIFEST } from "@/lib/admin-route-manifest";
import { redactEvent, redactUrlSecrets } from "@/lib/analytics-redaction";

/**
 * The only module that imports posthog-js. Classic /admin only: the provider that
 * calls initAdminAnalytics is mounted in the protected admin layout, so on public
 * club sites (and anywhere before init) every export here is a silent no-op.
 */

export const DEFAULT_POSTHOG_HOST = "https://us.i.posthog.com";

export type AdminAnalyticsEnv = {
  vercelEnv?: string;
  key?: string;
  host?: string;
};

export type AdminAnalyticsConfig = { key: string; host: string };

export type AdminSessionIdentity = {
  userId: string;
  clubId: string;
  clubSlug: string;
  role: "owner" | "admin";
};

export type AdminSaveFailureReason = "validation" | "conflict" | "network" | "server" | "unknown";

/** Props are short static labels (tab ids, editor names) and counts. Never ids, emails, names or URLs. */
type AdminEventProps = {
  admin_tab_viewed: { tab: string };
  admin_content_saved: { editor: string };
  admin_content_save_failed: { editor: string; reason: AdminSaveFailureReason };
  admin_visibility_toggled: { scope: string; visible: boolean };
  admin_media_uploaded: { slot: string; ok: boolean };
  admin_preview_clicked: { page: string };
  admin_checkout_started: Record<string, never>;
  admin_billing_portal_opened: Record<string, never>;
  admin_modal_opened: { modal: string };
  /** The Onzio assistant: what kind of change and how it ended. Never a title, a value or a form. */
  admin_assistant_change: { kind: "settings" | "open" | "close" | "archive"; outcome: "previewed" | "applied" | "conflicted" | "undone" };
  /** One message to the assistant: what came of it and how long each step took. Never a word of it. */
  admin_assistant_message: {
    outcome: "card" | "question" | "nothing" | "cannot" | "unclear" | "refused" | "limit" | "failed";
    cards: number; total_ms: number; read_ms?: number; limits_ms?: number; model_ms?: number; card_ms?: number;
  };
  /** The assistant's AI passed half of a month's limit, for one club or for all of them. */
  admin_assistant_half_spent: { limit: "club" | "total" };
};

export type AdminEvent = keyof AdminEventProps;

type ClubContextProps = { club_id: string; club_slug: string; role: AdminSessionIdentity["role"] };

const ROUTES_LONGEST_FIRST = [...ADMIN_ROUTE_MANIFEST].sort((a, b) => b.href.length - a.href.length);

/** The manifest id for a path, so a raw URL (with match ids and the like) never becomes a prop. */
export function adminTabForPath(pathname: string): string {
  const route = ROUTES_LONGEST_FIRST.find(({ href }) =>
    href === "/admin" ? pathname === "/admin" : pathname === href || pathname.startsWith(`${href}/`),
  );
  return route?.id ?? "other";
}

/** The static admin tab id for the page being viewed; "other" outside a browser. */
export function currentAdminTab(): string {
  return typeof window === "undefined" ? "other" : adminTabForPath(window.location.pathname);
}

/** Classic admin pages only: /admin and its children, never the login or auth callback pages. */
export function isClassicAdminPath(pathname: string): boolean {
  if (pathname !== "/admin" && !pathname.startsWith("/admin/")) return false;
  return !/^\/admin\/(login|auth)(\/|$)/.test(pathname);
}

/**
 * Sign-ups pages hold families' names, contact details and answers, so they are never recorded. The rule is
 * the address, not the markup, because pop-ups render outside the section's ph-no-capture wrapper.
 */
export function isReplayBlockedPath(pathname: string): boolean {
  return pathname === "/admin/signups" || pathname.startsWith("/admin/signups/");
}

// `initialized`: posthog.init has run (once per page load). `active`: the classic admin is mounted and
// capture is allowed. Leaving the admin (logout, an expired session, any soft navigation) clears it.
let initialized = false;
let active = false;
let replaying = false;
let clubContext: ClubContextProps | null = null;

/**
 * Last line of defence: nothing (events, $pageleave, replay snapshots) is sent off a classic admin page,
 * and no URL leaves with a token or a typed value in it. An event that cannot be checked is dropped.
 */
function redactOnClassicAdmin<T>(event: T): T | null {
  if (!active || typeof window === "undefined" || !isClassicAdminPath(window.location.pathname)) return null;
  // Second layer: recording is already stopped on these pages (updateSessionReplay).
  if ((event as { event?: unknown }).event === "$snapshot" && isReplayBlockedPath(window.location.pathname)) return null;
  try {
    const masked = maskReplayInputEvents(event);
    return masked && redactEvent(masked);
  } catch {
    return null;
  }
}

// Replay attributes that only shape the page. Every other attribute is blanked, so a new one stays
// private until it is added here. Never add one that can hold typed or stored text.
const REPLAY_LAYOUT_ATTRIBUTES = new Set(
  [
    "class type rel media charset width height colspan rowspan span rows cols dir lang role tabindex",
    "hidden disabled checked selected open multiple readonly required inert popover contenteditable",
    // Inline SVG (icons and charts).
    "viewbox d fill fill-rule clip-rule clip-path stroke stroke-width stroke-linecap stroke-linejoin",
    "stroke-dasharray stroke-dashoffset cx cy r rx ry x y x1 x2 y1 y2 points transform xmlns",
    "preserveaspectratio opacity offset stop-color text-anchor dominant-baseline pathlength vector-effect",
    "aria-hidden aria-expanded aria-selected aria-checked aria-disabled aria-pressed aria-current",
    "aria-invalid aria-busy aria-modal aria-haspopup aria-orientation",
    // Enumerations that stylesheets select on.
    "data-state data-slot data-variant data-size data-side data-align data-orientation data-tone",
    "data-status data-phase data-sidebar data-collapsible data-admin-theme",
    // Added by the recorder itself.
    "rr_width rr_height rr_position rr_transform rr_display rr_scrollleft rr_scrolltop rr_mediastate rr_open_mode",
  ].join(" ").split(" "),
);
const CSS_URL = /url\(\s*(?:"[^"]*"|'[^']*'|[^)]*)\)/gi;

function maskReplayAttribute(name: string, value: string): string {
  const attribute = name.toLowerCase();
  // An inline background is usually a photo or an upload preview: keep the style, drop the address.
  if (attribute === "style") return value.replace(CSS_URL, "url()");
  // Stylesheets are the site's own CSS.
  if (attribute === "_csstext") return value;
  if (REPLAY_LAYOUT_ATTRIBUTES.has(attribute)) return value;
  // A data- flag says nothing about a person.
  if (attribute.startsWith("data-") && (value === "" || value === "true" || value === "false")) return value;
  return "";
}

// rrweb's own numbers for the event types and for the source of an incremental event.
const REPLAY_INCREMENTAL = 3;
const REPLAY_INPUT = 5;
// DomContentLoaded, Load, FullSnapshot, Meta and Custom. The recorder masks a full snapshot itself, before
// compressing it. Plugin events carry console or network data, which is never asked for.
const REPLAY_PASS_THROUGH: unknown[] = [0, 1, 2, 4, 5];

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * The recorder's input events still carry the value of a file, checkbox, radio, submit, button, image or
 * reset field: its maskAllInputs names a fixed list of types. Every value is replaced here. Returns null
 * for a recording in a shape this cannot read. Never changes the recorder's own objects.
 */
function maskReplayInputEvents<T>(event: T): T | null {
  const { event: name, properties } = event as { event?: unknown; properties?: Record<string, unknown> };
  if (name !== "$snapshot") return event;
  const recording = properties?.$snapshot_data;
  if (!Array.isArray(recording)) return null;
  const kept: unknown[] = [];
  let changed = false;
  for (const item of recording) {
    if (!isRecord(item)) return null;
    if (item.type !== REPLAY_INCREMENTAL) {
      if (REPLAY_PASS_THROUGH.includes(item.type)) kept.push(item);
      else changed = true;
      continue;
    }
    const { data } = item;
    if (!isRecord(data) || typeof data.source !== "number") return null;
    if (data.source !== REPLAY_INPUT) {
      kept.push(item);
      continue;
    }
    if (typeof data.id !== "number") return null;
    changed = true;
    // Only these fields are kept, so one that a later recorder adds starts private.
    kept.push({
      ...item,
      data: { source: REPLAY_INPUT, id: data.id, text: data.text ? "*" : "", isChecked: data.isChecked === true },
    });
  }
  return changed ? { ...event, properties: { ...properties, $snapshot_data: kept } } : event;
}

const REPLAY_RECORDER_SCRIPT = /\/static\/(?:[\d.]+\/)?(?:lazy-recorder|posthog-recorder|recorder)\.js$/;

/**
 * The replay recorder is the only extra script PostHog may load. Project settings can otherwise turn on
 * log capture, surveys and other collectors, some of which send data without passing before_send.
 */
function onlyReplayRecorder(script: HTMLScriptElement): HTMLScriptElement | null {
  return REPLAY_RECORDER_SCRIPT.test(new URL(script.src).pathname) ? script : null;
}

export function resolveAdminAnalyticsConfig(env: AdminAnalyticsEnv): AdminAnalyticsConfig | null {
  const key = env.key?.trim();
  if (env.vercelEnv !== "production" || !key) return null;
  return { key, host: env.host?.trim() || DEFAULT_POSTHOG_HOST };
}

export function initAdminAnalytics(env: AdminAnalyticsEnv): boolean {
  if (active) return true;
  if (typeof window === "undefined") return false;
  const config = resolveAdminAnalyticsConfig(env);
  if (!config) return false;
  active = true;
  if (initialized) {
    updateSessionReplay(window.location.pathname);
    return true;
  }
  replaying = !isReplayBlockedPath(window.location.pathname);
  posthog.init(config.key, {
    api_host: config.host,
    person_profiles: "identified_only",
    capture_pageview: false,
    capture_pageleave: true,
    autocapture: {
      dom_event_allowlist: ["click"],
      element_attribute_ignorelist: ["value"],
      capture_copied_text: false,
    },
    // Clicks record which tag was hit, never its text, classes or attributes.
    mask_all_text: true,
    mask_all_element_attributes: true,
    property_denylist: ["title", "$title"],
    // All text, inputs and attributes are masked by default. Everything here overrides the remote
    // project settings, which must not be able to unmask anything.
    session_recording: {
      maskAllInputs: true,
      maskTextSelector: "*",
      maskAllElementAttributes: false,
      maskAttributeFn: maskReplayAttribute,
      maskCapturedNetworkRequestFn: (request) => ({ ...request, name: redactUrlSecrets(request.name) }),
      slimDOMOptions: { comment: true, script: true },
      recordHeaders: false,
      recordBody: false,
      captureCanvas: { recordCanvas: false },
    },
    // Remote config cannot turn it back on for the page; updateSessionReplay takes over from here.
    disable_session_recording: isReplayBlockedPath(window.location.pathname),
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
    // Flag requests skip before_send and carry the first URL and referrer this browser ever saw.
    advanced_disable_feature_flags: true,
    advanced_disable_feature_flags_on_first_load: true,
    save_referrer: false,
    save_campaign_params: false,
    prepare_external_dependency_script: onlyReplayRecorder,
    before_send: redactOnClassicAdmin,
  });
  initialized = true;
  return true;
}

/**
 * Turns replay off on a page that must not be recorded and on everywhere else. Call it in the same commit
 * that shows the page: the recorder sees DOM changes a moment later, and must be stopped by then.
 */
export function updateSessionReplay(pathname: string): void {
  const wanted = !isReplayBlockedPath(pathname);
  if (!active || wanted === replaying) return;
  replaying = wanted;
  if (wanted) posthog.startSessionRecording();
  else posthog.stopSessionRecording();
}

/** Copies only the four opaque fields, so an email, name or billing field passed in by mistake never leaves. */
export function identifyAdminSession(identity: AdminSessionIdentity): void {
  if (!active) return;
  const { userId, clubId, clubSlug, role } = identity;
  clubContext = { club_id: clubId, club_slug: clubSlug, role };
  posthog.identify(userId, { ...clubContext });
  posthog.register({ ...clubContext });
}

/** Stops replay and capture when the classic admin unmounts; the next init resumes. */
export function pauseAdminAnalytics(): void {
  if (!active) return;
  active = false;
  replaying = false;
  posthog.stopSessionRecording();
}

/** Logout: stop capture first, then forget the identity. */
export function resetAdminAnalytics(): void {
  clubContext = null;
  if (!initialized) return;
  pauseAdminAnalytics();
  posthog.reset();
}

export function trackAdminEvent<E extends AdminEvent>(
  event: E,
  ...props: AdminEventProps[E] extends Record<string, never> ? [] : [AdminEventProps[E]]
): void {
  if (!active) return;
  posthog.capture(event, { ...props[0], ...clubContext });
}
