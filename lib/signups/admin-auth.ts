import { NextResponse } from "next/server";
import { readAdminPortal, type AdminPortalSettings } from "@/lib/admin-portal";
import { SIGNUPS_ASSISTANT_FLAG, SIGNUPS_V2_FLAG } from "@/lib/admin-route-manifest";
import { canMutateClubContent } from "@/lib/admin-tab-page";
import { requireFreshClubSession } from "@/lib/auth-session";
import { getClubContext, type ClubContext } from "@/lib/club-context";
import { ContractError } from "@/lib/contract-error";
import { createClient } from "@/lib/supabase-server";
import { signupsErrorMessage } from "@/lib/signups/rpc-errors";

// The one gate for every /api/admin/signups/** handler. In order: a fresh club session, the club
// from the request host (not archived), an owner or admin role (the database's assert_signups_admin
// and staff RLS read policies accept nothing else), the content-edit decision on write routes, and
// the club's admin_flags.signups_v2 switch (off answers 404, as if the API did not exist).

export type SignupsSupabaseClient = Awaited<ReturnType<typeof createClient>>;

export type SignupsAdminContext = {
  supabase: SignupsSupabaseClient;
  userId: string;
  club: ClubContext;
  portal: AdminPortalSettings;
};

export type SignupsAdminAuthorization =
  | { ok: true; context: SignupsAdminContext }
  | { ok: false; response: NextResponse };

export type SignupsAdminAuthorizationOptions = {
  /** Write routes: refuse cross-site requests and clubs that cannot change content right now. */
  requireContentMutation?: boolean;
  /**
   * Money buttons and cancel: refuse cross-site requests only. The database lets owners and admins
   * settle payments (assert_signups_admin) even while content editing is paused.
   */
  requireSameOrigin?: boolean;
  /** The Onzio assistant's routes: also need admin_flags.signups_assistant (off answers 404). */
  requireAssistant?: boolean;
};

const NO_STORE = { "Cache-Control": "no-store" } as const;

export function signupsJson(body: unknown, status = 200): NextResponse {
  return NextResponse.json(body, { status, headers: NO_STORE });
}

export function signupsFailure(code: string, status: number): NextResponse {
  return signupsJson({ error: { code, message: signupsErrorMessage(code) } }, status);
}

/** A refused write. `issues`, when given, name the parts of the form to fix. */
export function signupsWriteFailure(failure: { code: string; status: number; issues?: readonly unknown[] }): NextResponse {
  const { code, status, issues } = failure;
  return signupsJson({ error: { code, message: signupsErrorMessage(code), ...(issues ? { issues } : {}) } }, status);
}

function isCrossSite(request: Request): boolean {
  if (request.headers.get("sec-fetch-site") === "cross-site") return true;
  const origin = request.headers.get("origin");
  if (!origin) return false;
  const external = new URL(request.url);
  external.host = request.headers.get("host") ?? external.host;
  return origin !== external.origin;
}

export async function requireSignupsAdminAuthorization(
  request: Request,
  options: SignupsAdminAuthorizationOptions = {},
): Promise<SignupsAdminAuthorization> {
  const deny = (code: string, status: number) => ({ ok: false as const, response: signupsFailure(code, status) });
  if ((options.requireSameOrigin || options.requireContentMutation) && isCrossSite(request)) {
    return deny("FORBIDDEN", 403);
  }

  const supabase = await createClient();
  let userId: string;
  try {
    ({ userId } = await requireFreshClubSession(supabase));
  } catch (error) {
    const code = error instanceof ContractError && error.code === "SESSION_EXPIRED"
      ? "SESSION_EXPIRED"
      : "AUTHENTICATION_REQUIRED";
    return deny(code, 401);
  }

  let club: ClubContext;
  try {
    club = await getClubContext({ hostname: request.headers.get("host") ?? "", userId });
  } catch {
    return deny("CLUB_UNAVAILABLE", 403);
  }
  if (!club || club.lifecycle === "archived") return deny("CLUB_UNAVAILABLE", 403);
  if (club.role !== "owner" && club.role !== "admin") return deny("FORBIDDEN", 403);
  if (options.requireContentMutation && !canMutateClubContent(club)) {
    return deny("CONTENT_MUTATION_FORBIDDEN", 403);
  }

  const portal = await readAdminPortal(supabase, club.id);
  if (portal.flags[SIGNUPS_V2_FLAG] !== true) return deny("SIGNUPS_V2_DISABLED", 404);
  if (options.requireAssistant && portal.flags[SIGNUPS_ASSISTANT_FLAG] !== true) {
    return deny("SIGNUPS_ASSISTANT_DISABLED", 404);
  }

  return { ok: true, context: { supabase, userId, club, portal } };
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_PATTERN.test(value);
}

/** The client's operation id for one submit action, or a new one when it sent none. Null when invalid. */
export function resolveOperationId(value: unknown): string | null {
  if (value === undefined || value === null) return crypto.randomUUID();
  return isUuid(value) ? value.toLowerCase() : null;
}

/** The parsed JSON body, or undefined when the body is not JSON. */
export async function readJsonBody(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    return undefined;
  }
}
