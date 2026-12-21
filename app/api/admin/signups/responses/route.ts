import { requireSignupsAdminAuthorization, signupsFailure, signupsJson } from "@/lib/signups/admin-auth";
import { parseSignupListQuery } from "@/lib/signups/responses-schema";
import { listSignupResponses } from "@/lib/signups/responses-service";

export const dynamic = "force-dynamic";

// GET: one page of the club's sign-ups (onzio.signup_list), filtered and newest first.

export async function GET(request: Request) {
  const auth = await requireSignupsAdminAuthorization(request);
  if (!auth.ok) return auth.response;
  const { supabase, club } = auth.context;

  const query = parseSignupListQuery(new URL(request.url).searchParams);
  if (!query.ok) return signupsFailure("INVALID_REQUEST", 400);
  try {
    return signupsJson(await listSignupResponses(supabase, club.id, query.filters));
  } catch {
    return signupsFailure("DATABASE_OPERATION_FAILED", 500);
  }
}
