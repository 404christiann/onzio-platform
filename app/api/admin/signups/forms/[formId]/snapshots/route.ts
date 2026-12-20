import { isUuid, requireSignupsAdminAuthorization, signupsFailure, signupsJson } from "@/lib/signups/admin-auth";
import { listFormSnapshots } from "@/lib/signups/forms-service";

export const dynamic = "force-dynamic";

// GET: the form's revision history (newest first, at most 50) for "Restore this version".
// Authorization runs first; listFormSnapshots then proves the form is this club's with the
// person's own client before its scoped service-role read.

export async function GET(request: Request, { params }: { params: Promise<{ formId: string }> }) {
  const auth = await requireSignupsAdminAuthorization(request);
  if (!auth.ok) return auth.response;
  const { supabase, club } = auth.context;
  const { formId } = await params;
  if (!isUuid(formId)) return signupsFailure("FORM_NOT_FOUND", 404);
  try {
    const snapshots = await listFormSnapshots(supabase, club.id, formId.toLowerCase());
    if (!snapshots) return signupsFailure("FORM_NOT_FOUND", 404);
    return signupsJson({ snapshots });
  } catch {
    return signupsFailure("DATABASE_OPERATION_FAILED", 500);
  }
}
