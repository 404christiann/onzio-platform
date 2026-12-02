// The only TS caller of onzio.club_public_access and onzio.club_access (the
// single SQL access decider). Nothing here decides access itself: it reads one
// row, checks its shape and enums, and fails closed on anything else.
//
// Importable from middleware (edge): no "server-only", next/headers or React.
// Request-scoped cached helpers for server components live in
// lib/club-access-server.ts.

export type PublicSite = "open" | "prelaunch" | "closed";
export type AdminAccess = "edit" | "view" | "billing_only" | "none";
export type AccessReason =
  | "archived"
  | "onboarding"
  | "demo_or_test"
  | "live"
  | "grace"
  | "preview"
  | "suspended"
  | "unknown";

/** onzio.club_public_access: the public/routing decision. Callable by anon. */
export type PublicClubAccess = {
  publicSite: PublicSite;
  /** Open and live: the club-level half of the robots decision. */
  indexable: boolean;
  /** The admin is locked down to the payments/billing surface. */
  billingLocked: boolean;
};

/** onzio.club_access: the full row, for the admin path (member session or service role). */
export type ClubAccess = {
  publicSite: PublicSite;
  admin: AdminAccess;
  reason: AccessReason;
};

/**
 * An onzio-schema-scoped Supabase client (`client.schema("onzio")`), or any
 * object with the same `rpc` shape (tests).
 */
export type AccessRpcClient = {
  rpc(
    fn: "club_public_access" | "club_access",
    args: { p_club_id: string },
  ): PromiseLike<{ data: unknown; error: unknown }>;
};

const PUBLIC_SITES: readonly string[] = ["open", "prelaunch", "closed"];
const ADMIN_ACCESS: readonly string[] = ["edit", "view", "billing_only", "none"];
const REASONS: readonly string[] = [
  "archived",
  "onboarding",
  "demo_or_test",
  "live",
  "grace",
  "preview",
  "suspended",
  "unknown",
];

function isOneOf<T extends string>(values: readonly string[], value: unknown): value is T {
  return typeof value === "string" && values.includes(value);
}

function rows(fn: string, data: unknown): Record<string, unknown>[] {
  if (!Array.isArray(data)) throw new Error(`${fn} returned no row set`);
  return data.map((row) => {
    if (typeof row !== "object" || row === null) throw new Error(`${fn} returned an invalid row`);
    return row as Record<string, unknown>;
  });
}

/**
 * The club's public access. Exactly one valid row or it throws; callers treat a
 * throw as closed (404 / not open).
 */
export async function publicAccessFor(
  club: { id: string },
  client: AccessRpcClient,
): Promise<PublicClubAccess> {
  const { data, error } = await client.rpc("club_public_access", { p_club_id: club.id });
  if (error) throw new Error("club_public_access failed");
  const result = rows("club_public_access", data);
  if (result.length !== 1) throw new Error(`club_public_access returned ${result.length} rows`);
  const [row] = result;
  if (
    !isOneOf<PublicSite>(PUBLIC_SITES, row.public_site) ||
    typeof row.indexable !== "boolean" ||
    typeof row.billing_locked !== "boolean"
  ) {
    throw new Error("club_public_access returned an invalid row");
  }
  return {
    publicSite: row.public_site,
    indexable: row.indexable,
    billingLocked: row.billing_locked,
  };
}

/**
 * The full access row for the caller's session. `null` means no row: the club
 * is not readable for this user. Throws on an RPC error or invalid values.
 */
export async function accessFor(
  club: { id: string },
  client: AccessRpcClient,
): Promise<ClubAccess | null> {
  const { data, error } = await client.rpc("club_access", { p_club_id: club.id });
  if (error) throw new Error("club_access failed");
  const result = rows("club_access", data);
  if (result.length === 0) return null;
  if (result.length !== 1) throw new Error(`club_access returned ${result.length} rows`);
  const [row] = result;
  if (
    !isOneOf<PublicSite>(PUBLIC_SITES, row.public_site) ||
    !isOneOf<AdminAccess>(ADMIN_ACCESS, row.admin) ||
    !isOneOf<AccessReason>(REASONS, row.reason)
  ) {
    throw new Error("club_access returned an invalid row");
  }
  return { publicSite: row.public_site, admin: row.admin, reason: row.reason };
}
