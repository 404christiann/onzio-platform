import { isUuid, requireSignupsAdminAuthorization, signupsFailure, signupsJson } from "@/lib/signups/admin-auth";
import { listFormSnapshots } from "@/lib/signups/forms-service";

export const dynamic = "force-dynamic";

// GET: the form's revision history (newest first, at most 50) for "Restore this version".
// The database checks the person and the club again before it answers.

export async function GET(request: Request, { params }: { params: Promise<{ formId: string }> }) {
  const auth = await requireSignupsAdminAuthorization(request);
  if (!auth.ok) return auth.response;
  const { club } = auth.context;
  const { formId } = await params;
  if (!isUuid(formId)) return signupsFailure("FORM_NOT_FOUND", 404);
  try {
    const snapshots = await listFormSnapshots(club.id, formId.toLowerCase());
    if (!snapshots) return signupsFailure("FORM_NOT_FOUND", 404);
    return signupsJson({ snapshots });
  } catch {
    return signupsFailure("DATABASE_OPERATION_FAILED", 500);
  }
}
