import { cache } from "react";
import { parseAdminAccess, type AdminAccess } from "@/lib/club-access";
import { failContract } from "@/lib/contract-error";
import { cachedPublicClubRead } from "@/lib/public-club-cache";
import { createClient } from "@/lib/supabase-server";
import { normalizeHostname } from "@/lib/tenant";
import {
  isActiveTemplateKey,
  parsePresentationDocument,
  templateKey,
  type ActiveTemplateKey,
} from "@/packages/presentation";

export type ClubContext = {
  id: string;
  slug: string;
  name: string;
  primaryDomain: string;
  lifecycle: "onboarding" | "active" | "archived";
  publicAccess: "preview" | "live" | "grace" | "suspended";
  kind: "customer" | "demo" | "test";
  stripePriceId: string | null;
  tier: "starter" | "pro";
  role: "owner" | "admin" | null;
  primaryColor: string | null;
  secondaryColor: string | null;
  presentationTemplateKey: ActiveTemplateKey | null;
  // Operator-only public-store toggle (onzio.clubs.store_enabled).
  storeEnabled: boolean;
  // The decider's admin capability (onzio.club_access) for a signed-in member.
  // Absent on public resolution or when the read fails; the admin then falls
  // back to the stored publicAccess (lib/club-access.ts canMutateContentFor).
  adminAccess?: AdminAccess;
  // The decider's reason when it was read (e.g. operator_hold). Absent with adminAccess.
  accessReason?: string;
};

// A query failure is not a miss: UNKNOWN_TENANT becomes a 404 that route-level ISR would cache for
// the whole revalidate window, with no club tag to clear it. Query errors throw a plain Error so
// the layout rethrows and Next keeps serving the last good page.
function failQuery(): never {
  throw new Error("club context query failed");
}

const TEST_CONTEXTS = {
  "alpha-onzio.vercel.app": {
    id: "11111111-1111-4111-8111-111111111111",
    slug: "alpha",
    name: "Alpha FC",
    primaryDomain: "alpha-onzio.vercel.app",
    lifecycle: "active",
    publicAccess: "live",
    kind: "test",
    stripePriceId: null,
    tier: "pro",
    primaryColor: "#111111",
    secondaryColor: "#E7001B",
    storeEnabled: true,
  },
  "bravo-onzio.vercel.app": {
    id: "22222222-2222-4222-8222-222222222222",
    slug: "bravo",
    name: "Bravo United",
    primaryDomain: "bravo-onzio.vercel.app",
    lifecycle: "onboarding",
    publicAccess: "preview",
    kind: "test",
    stripePriceId: null,
    tier: "starter",
    primaryColor: "#222222",
    secondaryColor: "#666666",
    storeEnabled: true,
  },
} as const;

const TEST_ROLES: Record<string, Record<string, "owner" | "admin">> = {
  "11111111-1111-4111-8111-111111111111": {
    "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1": "owner",
    "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2": "owner",
    "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3": "admin",
    "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa6": "admin",
  },
  "22222222-2222-4222-8222-222222222222": {
    "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa6": "owner",
    "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa7": "admin",
  },
};

// React's request-scoped cache() memoizes per (primitive) argument tuple for
// the duration of a single server render, so layout + metadata + page calls
// for the same tenant collapse to one resolution. Next.js seeds a fresh cache
// per incoming request, so nothing leaks across requests or users; outside a
// React dispatcher (e.g. vitest) cache() is a passthrough. The wrappers below
// normalize userId to null so every caller hits the same cache entry.
const resolveDatabaseContext = cache(
  async (hostname: string, userId: string | null): Promise<ClubContext> => {
    const { createClient, createPublicClient } = await import("@/lib/supabase-server");
    // Public (no user) resolution never touches request cookies; membership needs them.
    const supabase = userId ? await createClient() : createPublicClient();
    const onzio = supabase.schema("onzio");
    const { data: domain, error } = await onzio
      .from("club_domains")
      .select(
        "club_id, hostname, clubs!inner(id, slug, name, lifecycle, public_access, kind, stripe_price_id, tier, primary_color, secondary_color, store_enabled)",
      )
      .eq("hostname", hostname)
      .eq("environment", process.env.ONZIO_ENVIRONMENT!)
      .eq("active", true)
      .not("verified_at", "is", null)
      .maybeSingle();

    if (error) failQuery();
    if (!domain) failContract("UNKNOWN_TENANT");
    const clubValue = domain.clubs;
    const club = (Array.isArray(clubValue) ? clubValue[0] : clubValue) as {
      id: string;
      slug: string;
      name: string;
      lifecycle: ClubContext["lifecycle"];
      public_access: ClubContext["publicAccess"];
      kind: ClubContext["kind"];
      stripe_price_id: string | null;
      tier: ClubContext["tier"];
      primary_color: string | null;
      secondary_color: string | null;
      store_enabled: boolean;
    };

    const [{ data: primary }, membership, presentationTemplateKey, deciderAccess] =
      await Promise.all([
        onzio
          .from("club_domains")
          .select("hostname")
          .eq("club_id", club.id)
          .eq("environment", process.env.ONZIO_ENVIRONMENT!)
          .eq("is_primary", true)
          .eq("active", true)
          .not("verified_at", "is", null)
          .single(),
        userId
          ? onzio
              .from("club_members")
              .select("role")
              .eq("club_id", club.id)
              .eq("user_id", userId)
              .eq("status", "active")
              .maybeSingle()
              .then(({ data }) => data)
          : Promise.resolve(null),
        resolvePublishedPresentationTemplateKey(onzio, club.id),
        userId ? resolveDeciderAccess(club.id) : Promise.resolve({}),
      ]);

    let role: ClubContext["role"] = null;
    if (membership?.role === "owner" || membership?.role === "admin") {
      role = membership.role;
    }

    return {
      id: club.id,
      slug: club.slug,
      name: club.name,
      primaryDomain: primary?.hostname ?? hostname,
      lifecycle: club.lifecycle,
      publicAccess: club.public_access,
      kind: club.kind,
      stripePriceId: club.stripe_price_id,
      tier: club.tier,
      role,
      primaryColor: club.primary_color,
      secondaryColor: club.secondary_color,
      presentationTemplateKey,
      storeEnabled: club.store_enabled,
      ...deciderAccess,
    };
  },
);

/**
 * The SQL decider's row for the signed-in caller (onzio.club_access, gated by
 * can_read_club). Never throws: an error or a missing row returns undefined so
 * callers fall back to what they did before. Copy and UI only, never a gate.
 */
export async function readClubAccess(
  clubId: string,
): Promise<{ publicSite: unknown; admin: unknown; reason: unknown } | undefined> {
  try {
    // Read-only decider lookup on a server-only client created here, carrying the
    // signed-in caller's session (so can_read_club applies as before).
    const supabase = await createClient();
    const { data, error } = await supabase.schema("onzio").rpc("club_access", { p_club_id: clubId });
    if (error || !Array.isArray(data) || data.length === 0) return undefined;
    const row = data[0] as { public_site?: unknown; admin?: unknown; reason?: unknown };
    return { publicSite: row.public_site, admin: row.admin, reason: row.reason };
  } catch {
    return undefined;
  }
}

// An unexpected admin value leaves adminAccess undefined, and the admin falls
// back to the stored publicAccess exactly as before.
async function resolveDeciderAccess(
  clubId: string,
): Promise<{ adminAccess?: AdminAccess; accessReason?: string }> {
  const row = await readClubAccess(clubId);
  if (!row) return {};
  const adminAccess = parseAdminAccess(row.admin);
  const accessReason = typeof row.reason === "string" && row.reason !== "" ? row.reason : undefined;
  return {
    ...(adminAccess ? { adminAccess } : {}),
    ...(accessReason ? { accessReason } : {}),
  };
}

async function resolvePublishedPresentationTemplateKey(
  onzio: ReturnType<Awaited<ReturnType<typeof import("@/lib/supabase-server").createClient>>["schema"]>,
  clubId: string,
): Promise<ClubContext["presentationTemplateKey"]> {
  const { data: state, error: stateError } = await onzio
    .from("presentation_state")
    .select("published_document_id")
    .eq("club_id", clubId)
    .maybeSingle();
  if (stateError && stateError.code !== "42501") failQuery();
  if (state && !state.published_document_id) return null;

  const publishedId = state?.published_document_id;
  if (publishedId) {
    const { data, error } = await onzio
      .from("presentation_documents")
      .select("configuration")
      .eq("club_id", clubId)
      .eq("id", publishedId)
      .maybeSingle();
    if (error) failQuery();
    if (!data) failContract("UNKNOWN_TENANT");
    return resolveActivePresentationTemplateKey(data.configuration);
  }

  const { createPublicClient } = await import("@/lib/supabase-server");
  const { data, error } = await createPublicClient().schema("onzio")
    .from("presentation_documents")
    .select("configuration")
    .eq("club_id", clubId)
    .maybeSingle();
  if (error) failQuery();
  if (!data) return null;
  return resolveActivePresentationTemplateKey(data.configuration);
}

export function resolveActivePresentationTemplateKey(configuration: unknown): ActiveTemplateKey {
  try {
    const document = parsePresentationDocument(configuration, { surface: "production" });
    const key = templateKey(document.template);
    if (isActiveTemplateKey(key)) return key;
  } catch {
    // A present but invalid or retired assignment cannot become a generic site.
  }
  failContract("UNKNOWN_TENANT");
}

const SLUG_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

async function loadClubContextBySlug(slug: string, userId: string | null): Promise<ClubContext> {
    const { createClient, createPublicClient } = await import("@/lib/supabase-server");
    const supabase = userId ? await createClient() : createPublicClient();
    const onzio = supabase.schema("onzio");
    const { data: club, error } = await onzio
      .from("clubs")
      .select("id, slug, name, lifecycle, public_access, kind, stripe_price_id, tier, primary_color, secondary_color, store_enabled")
      .eq("slug", slug)
      .maybeSingle();
    if (error) failQuery();
    if (!club) failContract("UNKNOWN_TENANT");

    const [{ data: primary, error: primaryError }, membership, presentationTemplateKey, deciderAccess] =
      await Promise.all([
        onzio
          .from("club_domains")
          .select("hostname")
          .eq("club_id", club.id)
          .eq("environment", process.env.ONZIO_ENVIRONMENT!)
          .eq("is_primary", true)
          .eq("active", true)
          .not("verified_at", "is", null)
          .maybeSingle(),
        userId
          ? onzio
              .from("club_members")
              .select("role")
              .eq("club_id", club.id)
              .eq("user_id", userId)
              .eq("status", "active")
              .maybeSingle()
              .then(({ data }) => data)
          : Promise.resolve(null),
        resolvePublishedPresentationTemplateKey(onzio, club.id),
        userId ? resolveDeciderAccess(club.id) : Promise.resolve({}),
      ]);
    if (primaryError) failQuery();
    if (!primary) failContract("PRIMARY_DOMAIN_REQUIRED");

    let role: ClubContext["role"] = null;
    if (membership?.role === "owner" || membership?.role === "admin") {
      role = membership.role;
    }

    return {
      id: club.id,
      slug: club.slug,
      name: club.name,
      primaryDomain: primary.hostname,
      lifecycle: club.lifecycle as ClubContext["lifecycle"],
      publicAccess: club.public_access as ClubContext["publicAccess"],
      kind: club.kind as ClubContext["kind"],
      stripePriceId: club.stripe_price_id,
      tier: club.tier as ClubContext["tier"],
      role,
      primaryColor: club.primary_color,
      secondaryColor: club.secondary_color,
      presentationTemplateKey,
      storeEnabled: club.store_enabled,
      ...deciderAccess,
    };
}

// Signed-in (membership) resolution stays on the cookie client and is never cached. Public
// resolution (no user) finds the club id with a small uncached read, then serves the full context
// from the club-tagged Data Cache so revalidateClub() refreshes it.
const resolveClubContextBySlug = cache(
  async (slug: string, userId: string | null): Promise<ClubContext> => {
    if (!SLUG_PATTERN.test(slug)) failContract("UNKNOWN_TENANT");
    if (userId) return loadClubContextBySlug(slug, userId);

    const { createPublicClient } = await import("@/lib/supabase-server");
    const { data, error } = await createPublicClient()
      .schema("onzio")
      .from("clubs")
      .select("id")
      .eq("slug", slug)
      .maybeSingle();
    if (error) failQuery();
    if (!data) failContract("UNKNOWN_TENANT");
    return cachedPublicClubRead(data.id, ["club-context", slug], () => loadClubContextBySlug(slug, null));
  },
);

// One lookup for both entry points. Exactly one of hostname or slug must be present; passing both
// or neither is a caller bug, not a missing tenant, so it throws a plain Error (never a cached 404).
export async function getClubContext(
  input:
    | { hostname: string; userId?: string | null }
    | { slug: string; userId?: string | null },
): Promise<ClubContext> {
  const { hostname: rawHostname, slug, userId: rawUserId } = input as {
    hostname?: string;
    slug?: string;
    userId?: string | null;
  };
  if ((rawHostname === undefined) === (slug === undefined)) {
    throw new Error("getClubContext requires exactly one of hostname or slug");
  }
  const userId = rawUserId ?? null;
  if (slug !== undefined) return resolveClubContextBySlug(slug, userId);

  const hostname = normalizeHostname(rawHostname!);

  if (process.env.NODE_ENV === "test") {
    const club = TEST_CONTEXTS[hostname as keyof typeof TEST_CONTEXTS];
    if (!club) failContract("UNKNOWN_TENANT");
    return {
      ...club,
      role: userId ? TEST_ROLES[club.id]?.[userId] ?? null : null,
      presentationTemplateKey: null,
    };
  }

  if (hostname.endsWith(".localhost")) {
    return resolveClubContextBySlug(hostname.slice(0, -".localhost".length), userId);
  }
  if (
    hostname === "localhost" &&
    process.env.NODE_ENV === "development" &&
    process.env.ONZIO_LOCAL_TENANT_SLUG
  ) {
    return resolveClubContextBySlug(process.env.ONZIO_LOCAL_TENANT_SLUG, userId);
  }

  return resolveDatabaseContext(hostname, userId);
}
