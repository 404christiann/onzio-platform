// Used only by the draft route. Returns a same-origin relative path (path+search+hash) or null.
// `value` is the already-decoded searchParams value, so %09 etc. arrive as real control characters.
export function safeSameOriginRedirect(value: string, requestUrl: string): string | null {
  if (/[\u0000- \u007f\\]/.test(value)) return null;
  if (!value.startsWith("/") || value.startsWith("//")) return null;
  let base: URL;
  let resolved: URL;
  try {
    base = new URL(requestUrl);
    resolved = new URL(value, base);
  } catch {
    return null;
  }
  if (resolved.origin !== base.origin || resolved.protocol !== base.protocol) return null;
  if (resolved.username || resolved.password) return null;
  if (resolved.pathname.startsWith("//")) return null;
  const out = resolved.pathname + resolved.search + resolved.hash;
  return out.startsWith("/") && !out.startsWith("//") ? out : null;
}
