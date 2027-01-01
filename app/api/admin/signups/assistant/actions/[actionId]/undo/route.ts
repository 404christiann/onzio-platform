import { undoAction } from "@/lib/assistant/service";
import {
  isUuid,
  readJsonBody,
  requireSignupsAdminAuthorization,
  signupsFailure,
  signupsJson,
} from "@/lib/signups/admin-auth";
import { signupsErrorMessage } from "@/lib/signups/rpc-errors";

export const dynamic = "force-dynamic";

// POST { confirmReopen?: true }: put the form back as it was before an applied change. Refused once anything else
// has changed the form. Answers REOPEN_CONFIRMATION_REQUIRED when the form could take sign-ups again, now or later,
// until the request carries confirmReopen: true.

export async function POST(request: Request, { params }: { params: Promise<{ actionId: string }> }) {
  const auth = await requireSignupsAdminAuthorization(request, { requireContentMutation: true, requireAssistant: true });
  if (!auth.ok) return auth.response;
  const { actionId } = await params;
  if (!isUuid(actionId)) return signupsFailure("ASSISTANT_ACTION_NOT_FOUND", 404);
  const body = (await readJsonBody(request)) as { confirmReopen?: unknown } | null | undefined;
  try {
    const result = await undoAction(auth.context, { actionId: actionId.toLowerCase(), confirmReopen: body?.confirmReopen === true });
    if (!result.ok) {
      const { code, status, restores, slug, issues } = result;
      return signupsJson({ error: { code, message: signupsErrorMessage(code), restores, slug, issues } }, status);
    }
    const { status, actionId: id, formId, revision, staysClosed } = result;
    return signupsJson({ status, actionId: id, formId, revision, staysClosed });
  } catch {
    return signupsFailure("ASSISTANT_UNCONFIRMED", 503);
  }
}
