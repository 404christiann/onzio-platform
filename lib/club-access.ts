export type PublicAccess = "preview" | "live" | "grace" | "suspended";

type AccessInput = {
  lifecycle?: unknown;
  publicAccess?: unknown;
  public_access?: unknown;
  status?: unknown;
  paidThrough?: unknown;
  paid_through?: unknown;
};

const GRACE_PERIOD_MS = 20 * 24 * 60 * 60 * 1000;

function parseTime(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export function resolvePublicAccess(
  input: AccessInput,
  now = new Date(),
): PublicAccess {
  if (input.lifecycle === "archived") return "suspended";
  if (input.lifecycle === "onboarding") return "preview";

  const explicitAccess = input.publicAccess ?? input.public_access;
  if (
    explicitAccess === "preview" ||
    explicitAccess === "live" ||
    explicitAccess === "grace" ||
    explicitAccess === "suspended"
  ) {
    return explicitAccess;
  }

  if (input.status === "trialing") return "suspended";
  if (input.status === "active") {
    return "live";
  }

  const paidThrough = parseTime(input.paidThrough ?? input.paid_through);
  if (paidThrough !== null) {
    if (now.getTime() <= paidThrough) return "live";
    if (now.getTime() <= paidThrough + GRACE_PERIOD_MS) return "grace";
  }

  return "suspended";
}

export type PublicSiteState = "open" | "prelaunch" | "suspended";

/**
 * The single decider of whether a club's public site is visible. Its input is
 * the stored `public_access` (the value middleware reads at request time).
 * live|grace -> open; preview -> prelaunch (held until the club pays);
 * suspended or anything unrecognised -> suspended (fail closed).
 */
export function publicSiteState(access: unknown): PublicSiteState {
  if (access === "live" || access === "grace") return "open";
  if (access === "preview") return "prelaunch";
  return "suspended";
}

export function isPublicSiteOpen(access: unknown): boolean {
  return publicSiteState(access) === "open";
}

/**
 * Whether search engines may index a club's public site. A strict subset of
 * "open": only `live` qualifies. `grace` (past due, site still open to visitors)
 * is deliberately not indexed; whether it should be is an open decision.
 */
export function isPublicSiteIndexable(access: unknown): boolean {
  return publicSiteState(access) === "open" && access !== "grace";
}

/**
 * The admin capability onzio.club_access returns for a signed-in member
 * (the SQL decider, onzio_private.club_access_at). Optional on a club: absent
 * when it was not read (public resolution) or the read failed.
 */
export type AdminAccess = "edit" | "view" | "billing_only" | "none";

const ADMIN_ACCESS_VALUES: readonly AdminAccess[] = ["edit", "view", "billing_only", "none"];

export function parseAdminAccess(value: unknown): AdminAccess | undefined {
  return ADMIN_ACCESS_VALUES.find((candidate) => candidate === value);
}

type AdminClubAccess = {
  lifecycle: string;
  kind: string;
  publicAccess: string;
  adminAccess?: AdminAccess;
  // The decider's reason when it was read (e.g. operator_hold, suspended, grace).
  accessReason?: string;
};

/**
 * Whether the admin UI offers content editing. The decider's admin value wins
 * when it was read; otherwise the stored-value rule the admin used before
 * (onboarding, demo/test, or a live/grace latch). The database
 * (can_mutate_content) is the real gate either way.
 */
export function canMutateContentFor(club: AdminClubAccess): boolean {
  if (club.adminAccess !== undefined) return club.adminAccess === "edit";
  return (
    club.lifecycle === "onboarding" ||
    (club.lifecycle === "active" &&
      (club.kind === "demo" ||
        club.kind === "test" ||
        club.publicAccess === "live" ||
        club.publicAccess === "grace"))
  );
}

/**
 * Which billing banner the admin shell shows for a customer club.
 * "operator_hold": the site is paused by Onzio (the decider reason is
 * operator_hold). Not a billing problem.
 * "suspended": content changes are paused because billing is suspended (the
 * decider says billing_only for a reason other than an operator hold, or,
 * without a decider value, the stored latch is suspended).
 * "grace": billing needs attention but editing continues (stored grace, or a
 * stored suspended latch the clock overrode while the decider still says edit).
 * Without a decider value this is exactly the stored-value rule used before.
 */
export function adminBillingBanner(
  club: AdminClubAccess,
): "grace" | "suspended" | "operator_hold" | null {
  if (club.kind !== "customer") return null;
  if (club.accessReason === "operator_hold") return "operator_hold";
  if (club.adminAccess === undefined) {
    if (club.publicAccess === "grace") return "grace";
    if (club.publicAccess === "suspended") return "suspended";
    return null;
  }
  if (club.adminAccess === "billing_only") return "suspended";
  if (club.adminAccess === "edit" && (club.publicAccess === "grace" || club.publicAccess === "suspended")) {
    return "grace";
  }
  return null;
}
