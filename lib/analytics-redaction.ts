/**
 * Removes private values from URLs before they reach an analytics vendor. Pure (no SDK, no DOM), so
 * PostHog, Vercel and the middleware all share one definition of what is secret.
 */

export const REDACTED = "[token]";

// A slash or backslash, plain or percent-encoded any number of times (%2F, %252F, ...).
const SEPARATOR = String.raw`(?:\/|\\|%(?:25)*(?:2f|5c))`;
// One path segment: stops at a separator, at an encoded ? # & quote or space, and at anything that ends a URL.
const SEGMENT = String.raw`(?:(?!${SEPARATOR}|%(?:25)*(?:3f|23|26|22|27|20))[^\/\\?#&\s"'<>])+`;

// The only routes with a token in the path: app/%5Fclubs/[slug]/{waiver,signup/status}/[token].
// No prefix is required, so custom domains, /_clubs/<slug>/ and /%5Fclubs/ all match.
const TOKEN_ROUTE = new RegExp(
  `(waiver|signup(?:${SEPARATOR})+status)((?:(?:${SEPARATOR})+${SEGMENT})+)`,
  "gi",
);
const SPLIT_ON_SEPARATOR = new RegExp(`(${SEPARATOR})`, "i");
const TOKEN_PAGE = new RegExp(`/(?:waiver|signup/status)(?:/|$)`, "i");

/** Whether a request path is under one of the two token routes, on a club domain or a rewritten path. */
export function isTokenPagePath(pathname: string): boolean {
  return TOKEN_PAGE.test(pathname);
}

/** Every segment after the route is replaced, not only the first: a token must never survive as an extra one. */
function redactTokenSegments(value: string): string {
  return value.replace(TOKEN_ROUTE, (_match, route: string, rest: string) =>
    route + rest
      .split(SPLIT_ON_SEPARATOR)
      // split() with a capture group alternates text (even index) and separator (odd index).
      .map((part, index) => (index % 2 === 0 && part ? REDACTED : part))
      .join(""),
  );
}

// Query and fragment values are free text (a sign-up search by name, an auth code, a signed upload
// token), so every value is removed unless its parameter has been reviewed. A new one starts private.
const REVIEWED_PARAMS = new Set([
  "utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content",
  "tab", "view", "mode", "page", "pagesize", "formid",
  "paymentstatus", "waiverstatus", "spotconfirmed", "cancelled", "checkout",
  "v", "ver",
]);
const PARAM = /([?&#](?:amp;)?)([^=&#?;\s"'<>\/\\]+)=([^&#\s"'<>\\]*)/g;
const JWT = /eyJ[\w-]+\.[\w-]+\.[\w-]+/g;
const CONTACT_LINK = /\b(mailto|tel|sms):[^\s"'<>?&#\\]+/gi;

function redactPlain(value: string): string {
  return redactTokenSegments(value)
    .replace(PARAM, (match, delimiter: string, name: string, paramValue: string) =>
      !paramValue || REVIEWED_PARAMS.has(name.toLowerCase()) ? match : `${delimiter}${name}=${REDACTED}`,
    )
    .replace(JWT, REDACTED)
    .replace(CONTACT_LINK, (_match, scheme: string) => `${scheme}:${REDACTED}`);
}

const PERCENT_ESCAPE = /%([0-9a-f]{2})/gi;
const MAX_ENCODING_DEPTH = 5;

/** Undoes percent-encoding until nothing changes, without ever throwing; null when it is nested too deep. */
function fullyDecode(value: string): string | null {
  let current = value;
  for (let depth = 0; depth <= MAX_ENCODING_DEPTH; depth += 1) {
    const next = current.replace(PERCENT_ESCAPE, (_match, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)));
    if (next === current) return current;
    current = next;
  }
  return null;
}

/**
 * Returns `value` with every token and private parameter replaced by `[token]`. Fails closed: if a
 * secret is only visible after decoding, or anything goes wrong, the whole string is replaced.
 */
export function redactUrlSecrets(value: string): string {
  try {
    if (typeof value !== "string") return REDACTED;
    const redacted = redactPlain(value);
    if (!redacted.includes("%")) return redacted;
    const decoded = fullyDecode(redacted);
    return decoded !== null && redactPlain(decoded) === decoded ? redacted : REDACTED;
  } catch {
    return REDACTED;
  }
}

// Compressed replay payloads are gzip bytes held in a string. They were masked before compression, and
// editing them would corrupt the recording.
const GZIP_MAGIC = "\u001f\u008b";
const MAX_DEPTH = 512;

function redactDeep(value: unknown, depth: number): unknown {
  if (typeof value === "string") return value.startsWith(GZIP_MAGIC) ? value : redactUrlSecrets(value);
  if (typeof value !== "object" || value === null) return value;
  if (depth >= MAX_DEPTH) throw new Error("event is nested too deeply to check");
  if (value instanceof Date || value instanceof ArrayBuffer || ArrayBuffer.isView(value)) return value;
  // A URL, for one, has no fields of its own but serializes as its full address.
  const { toJSON } = value as { toJSON?: unknown };
  if (typeof toJSON === "function") return redactDeep(toJSON.call(value), depth + 1);

  let changed = false;
  if (Array.isArray(value)) {
    const items = value.map((item) => {
      const next = redactDeep(item, depth + 1);
      changed ||= next !== item;
      return next;
    });
    return changed ? items : value;
  }

  // Keys too: heatmap data is keyed by page URL.
  const entries = new Map<string, unknown>();
  for (const [key, item] of Object.entries(value)) {
    const nextKey = redactUrlSecrets(key);
    const next = redactDeep(item, depth + 1);
    changed ||= nextKey !== key || next !== item;
    // Two URLs can redact to one key; keep both pages' points.
    const existing = entries.get(nextKey);
    entries.set(nextKey, Array.isArray(existing) && Array.isArray(next) ? [...existing, ...next] : next);
  }
  return changed ? Object.fromEntries(entries) : value;
}

/**
 * Redacts every string and key in an analytics event without touching the original; returns the same
 * object when nothing changed. Throws if it cannot check the whole event, so the caller drops it.
 */
export function redactEvent<T>(event: T): T {
  return redactDeep(event, 0) as T;
}
