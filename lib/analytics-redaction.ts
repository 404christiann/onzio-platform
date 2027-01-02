/**
 * Removes private values from URLs before they reach an analytics vendor or Onzio's own page counter.
 * Pure (no SDK, no DOM), so PostHog, Vercel, the page beacon and the middleware all share one definition
 * of what is secret.
 */

export const REDACTED = "[token]";

// A slash or backslash, plain or percent-encoded any number of times (%2F, %252F, ...).
const SEPARATOR = String.raw`(?:\/|\\|%(?:25)*(?:2f|5c))`;

// The only routes with a token in the path: app/%5Fclubs/[slug]/{waiver,signup/status}/[token].
// No prefix is required, so custom domains, /_clubs/<slug>/ and /%5Fclubs/ all match. Everything after
// the route goes, up to a literal ? # space double quote or angle bracket: an encoded one is still path,
// and so is an apostrophe, which browsers leave as it is.
const TOKEN_ROUTE = new RegExp(
  `(waiver|signup(?:${SEPARATOR})+status)(${SEPARATOR}[^?#\\s"<>]*)`,
  "gi",
);
const SPLIT_ON_SEPARATOR = new RegExp(`(${SEPARATOR})`, "i");
// Anchored: /news/waiver is an ordinary page.
const TOKEN_PAGE = /^(?:\/(?:_clubs|%5fclubs)\/[^/]+)?\/(?:waiver|signup\/status)(?:\/|$)/i;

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
// As long as our tokens.
const TOKEN_LENGTH_RUN = /[A-Za-z0-9_-]{43,}/g;
// The app's in-page anchors are short lower-case words, which a token, a code or an id is not.
const PLAIN_ANCHOR = /^(?=.{1,32}$)[a-z]+(?:-[a-z]+)*$/;
const PARAM_NAME = /^[\w.+%[\]-]{1,64}$/;
// A semicolon separates too, so that a reviewed name cannot carry a second pair along in its value.
const PART_DELIMITER = /(&amp;|[?#&;])/i;
const RUN_OF_TEXT = /[^\s"'<>]+/g;
// In other text only a pair with a value counts: an elements chain is full of ";tag:nth-child=".
const LOOSE_PAIR = /([?&#;](?:amp;)?)([^=&#?;\s"'<>\/\\]+=[^&#;\s"'<>\\]+)/g;
const JWT_CHARACTERS = /[\w.-]+/g;
const CONTACT_LINK = /\b(mailto|tel|sms):[^\s"'<>?&#\\]+/gi;

// Works on whole runs and their dot-separated parts: a pattern that restarts at every "eyJ" is quadratic.
function redactJwts(value: string): string {
  return value.replace(JWT_CHARACTERS, (run) => {
    if (!run.includes("eyJ")) return run;
    const parts = run.split(".");
    const kept: string[] = [];
    for (let index = 0; index < parts.length; index += 1) {
      const start = parts[index].indexOf("eyJ");
      if (start >= 0 && parts[index + 1] && parts[index + 2]) {
        kept.push(parts[index].slice(0, start) + REDACTED);
        index += 2;
      } else {
        kept.push(parts[index]);
      }
    }
    return kept.join(".");
  });
}

// A long lower-case slug of separate words is a campaign name; a random token has capitals or no breaks.
const isLongToken = (run: string): boolean => /[A-Z]/.test(run) || !/[_-]/.test(run);

const looksSecret = (text: string): boolean =>
  (text.match(TOKEN_LENGTH_RUN) ?? []).some(isLongToken) || redactJwts(text) !== text;

/** Whether a value hides a delimiter behind encoding, so that decoding it would start another part. */
function hidesDelimiter(value: string): boolean {
  if (!value.includes("%")) return false;
  const decoded = fullyDecode(value);
  return decoded === null || /[?#&;]/.test(decoded);
}

/** One part of a query or fragment: kept only if it is explained, as a reviewed pair or a plain anchor. */
function redactPart(part: string, delimiter: string): string {
  if (!part || part === REDACTED) return part;
  const equals = part.indexOf("=");
  if (equals < 0) return delimiter === "#" && PLAIN_ANCHOR.test(part) ? part : REDACTED;
  const name = part.slice(0, equals);
  const value = part.slice(equals + 1);
  if (!PARAM_NAME.test(name) || looksSecret(name)) return REDACTED;
  if (!value || value === REDACTED) return part;
  return REVIEWED_PARAMS.has(name.toLowerCase()) && !looksSecret(value) && !hidesDelimiter(value) ? part : `${name}=${REDACTED}`;
}

function redactQueries(value: string): string {
  return value.replace(RUN_OF_TEXT, (run) => {
    const start = run.search(/[?#]/);
    if (start >= 0) {
      const head = run.slice(0, start);
      const tail = run.slice(start);
      // An address, a path, a query standing alone, or anything carrying something token-like: every
      // part must be explained. Other text, such as a question in a sentence, only loses its pairs.
      if (!head || /[\/\\]/.test(head) || looksSecret(tail)) {
        // split() with a capture group alternates part (even index) and delimiter (odd index).
        const pieces = tail.split(PART_DELIMITER);
        return head + pieces.map((piece, i) => (i % 2 ? piece : redactPart(piece, pieces[i - 1] ?? ""))).join("");
      }
    }
    return run.replace(LOOSE_PAIR, (_match, delimiter: string, pair: string) => delimiter + redactPart(pair, delimiter));
  });
}

function redactPlain(value: string): string {
  return redactJwts(redactQueries(redactTokenSegments(value)))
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
