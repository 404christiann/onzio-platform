// Short-lived, per-instance memo of "which club is this host" for middleware.
// Identity only (id, slug, lifecycle, isPrimaryDomain, how it resolved). Never put
// the live runtime-access RPC result here: suspension and holds must take effect on the next
// request, not after the TTL. Misses are never stored, so a newly attached domain
// resolves as soon as it is verified.

export type CachedTenantIdentity = {
  id: string;
  slug: string;
  lifecycle: string;
  publicAccess: string;
  isPrimaryDomain: boolean;
  /** "slug": *.localhost / local dev / Rose City preview host. "domain": verified club_domains row. */
  via: "slug" | "domain";
};

export const PUBLIC_TENANT_CACHE_TTL_MS = 12_000;
const MAX_ENTRIES = 500;

const entries = new Map<string, { expiresAt: number; identity: CachedTenantIdentity }>();

// Unit tests mock the database per test, so the cache is off under vitest unless a
// test opts in with ONZIO_TENANT_CACHE_IN_TEST=1.
function enabled(): boolean {
  return process.env.NODE_ENV !== "test" || process.env.ONZIO_TENANT_CACHE_IN_TEST === "1";
}

function keyFor(hostname: string): string {
  return `${process.env.ONZIO_ENVIRONMENT ?? ""}:${hostname}`;
}

export function readCachedTenant(hostname: string, now = Date.now()): CachedTenantIdentity | null {
  if (!enabled()) return null;
  const key = keyFor(hostname);
  const hit = entries.get(key);
  if (!hit) return null;
  if (hit.expiresAt <= now) {
    entries.delete(key);
    return null;
  }
  return hit.identity;
}

export function writeCachedTenant(hostname: string, identity: CachedTenantIdentity, now = Date.now()): void {
  if (!enabled()) return;
  if (entries.size >= MAX_ENTRIES) {
    for (const [key, value] of entries) if (value.expiresAt <= now) entries.delete(key);
    if (entries.size >= MAX_ENTRIES) entries.clear();
  }
  entries.set(keyFor(hostname), { expiresAt: now + PUBLIC_TENANT_CACHE_TTL_MS, identity });
}

export function resetPublicTenantCache(): void {
  entries.clear();
}
