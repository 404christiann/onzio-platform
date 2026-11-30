import { draftMode } from "next/headers";
import { redirect } from "next/navigation";
import { NextResponse } from "next/server";
import { requireFreshClubSession } from "@/lib/auth-session";
import { getClubContext } from "@/lib/club-context";
import { ContractError } from "@/lib/contract-error";
import { createClient } from "@/lib/supabase-server";
import { safeSameOriginRedirect } from "./safe-redirect";

// Lets a signed-in club member view the public site uncached. Draft mode is a cookie: while it is set
// Next bypasses the Data Cache and the Full Route Cache for that browser, so edits show immediately.
// This is the only place draft mode is read or written. Public routes, loaders and the club layout must
// not use draft mode, cookies or headers: that would force them dynamic and undo ISR.
//
//   GET|POST /api/admin/draft?mode=enable|disable[&redirect=/some/path]
//
// With redirect (a same-site path) the response redirects there; otherwise it returns JSON.

async function handle(request: Request) {
  const url = new URL(request.url);
  const mode = url.searchParams.get("mode");
  if (mode !== "enable" && mode !== "disable") {
    return NextResponse.json({ error: "INVALID_MODE" }, { status: 400, headers: { "Cache-Control": "no-store" } });
  }

  try {
    const supabase = await createClient();
    const { userId } = await requireFreshClubSession(supabase);
    const club = await getClubContext({ hostname: request.headers.get("host") ?? "", userId });
    if (!club.role) throw new ContractError("CLUB_MEMBER_REQUIRED");

    const draft = await draftMode();
    if (mode === "enable") draft.enable();
    else draft.disable();

  } catch (error) {
    const code = error instanceof ContractError ? error.code : "DRAFT_MODE_FAILED";
    const status = code === "AUTHENTICATION_REQUIRED" || code === "SESSION_EXPIRED"
      ? 401
      : error instanceof ContractError
        ? 403
        : 500;
    return NextResponse.json({ error: code }, { status, headers: { "Cache-Control": "no-store" } });
  }

  const redirectTo = url.searchParams.get("redirect");
  const safe = redirectTo ? safeSameOriginRedirect(redirectTo, request.url) : null;
  if (safe) redirect(safe);
  return NextResponse.json({ draft: mode === "enable" }, { headers: { "Cache-Control": "no-store" } });
}

export const GET = handle;
export const POST = handle;
