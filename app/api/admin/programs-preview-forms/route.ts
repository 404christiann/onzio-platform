import { NextResponse } from "next/server";
import { requireFreshClubSession } from "@/lib/auth-session";
import { authorizeAdminAccess } from "@/lib/authorization";
import { getClubContext } from "@/lib/club-context";
import { codeSiteFor } from "@/lib/code-site";
import { ContractError } from "@/lib/contract-error";
import { loadEditorSignupForms } from "@/lib/signups/linked-forms";
import { createClient } from "@/lib/supabase-server";

export const dynamic = "force-dynamic";

/** The club's sign-up forms for the Programs editor: which can be linked, and what an open one shows. */
export async function GET(request: Request) {
  try {
    const supabase = await createClient();
    const { userId } = await requireFreshClubSession(supabase);
    const club = await getClubContext({ hostname: request.headers.get("host") ?? "", userId });
    if (!club || codeSiteFor(club) !== "diverse-city") return NextResponse.json({ error: { code: "PAGE_UNAVAILABLE" } }, { status: 404 });
    const memberships = club.role ? [{ userId, clubId: club.id, role: club.role, status: "active" }] : [];
    await authorizeAdminAccess({ club, userId, memberships, aal: "aal1", capability: "content" });
    const forms = await loadEditorSignupForms(supabase.schema("onzio"), club.id);
    return NextResponse.json(forms, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const code = error instanceof ContractError ? error.code : "DATABASE_OPERATION_FAILED";
    return NextResponse.json({ error: { code } }, { status: code === "AUTHENTICATION_REQUIRED" ? 401 : code === "DATABASE_OPERATION_FAILED" ? 500 : 403 });
  }
}
