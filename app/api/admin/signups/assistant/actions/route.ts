import { listHistory } from "@/lib/assistant/service";
import { isUuid, requireSignupsAdminAuthorization, signupsFailure, signupsJson } from "@/lib/signups/admin-auth";

export const dynamic = "force-dynamic";

// GET ?formId=: the assistant's last 50 change cards that were applied or met a conflict, newest first, for the club or for one form.

export async function GET(request: Request) {
  const auth = await requireSignupsAdminAuthorization(request, { requireAssistant: true });
  if (!auth.ok) return auth.response;
  const formId = new URL(request.url).searchParams.get("formId");
  if (formId !== null && !isUuid(formId)) return signupsFailure("FORM_NOT_FOUND", 404);
  try {
    return signupsJson({ actions: await listHistory(auth.context, formId?.toLowerCase() ?? null) });
  } catch {
    return signupsFailure("DATABASE_OPERATION_FAILED", 500);
  }
}
