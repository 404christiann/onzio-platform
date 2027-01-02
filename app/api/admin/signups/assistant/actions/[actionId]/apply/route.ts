import { applyAction } from "@/lib/assistant/service";
import {
  isUuid,
  requireSignupsAdminAuthorization,
  signupsFailure,
  signupsJson,
  signupsWriteFailure,
} from "@/lib/signups/admin-auth";
import { signupsErrorMessage } from "@/lib/signups/rpc-errors";

export const dynamic = "force-dynamic";

// POST, with no body: apply a change card as it was shown. Safe to send again: it never writes twice. When the form
// changed since the preview, answers 409 with a fresh card for the same change, or the reason there is none.

export async function POST(request: Request, { params }: { params: Promise<{ actionId: string }> }) {
  const auth = await requireSignupsAdminAuthorization(request, { requireContentMutation: true, requireAssistant: true });
  if (!auth.ok) return auth.response;
  const { actionId } = await params;
  if (!isUuid(actionId)) return signupsFailure("ASSISTANT_ACTION_NOT_FOUND", 404);
  try {
    const result = await applyAction(auth.context, actionId.toLowerCase());
    if (result.ok) {
      const { status, actionId: id, formId, revision } = result;
      return signupsJson({ status, actionId: id, formId, revision });
    }
    if (!("fresh" in result)) return signupsWriteFailure(result);
    const { code, status, fresh } = result;
    return signupsJson(
      {
        error: { code, message: signupsErrorMessage(code) },
        fresh: fresh.ok ? { actionId: fresh.actionId, card: fresh.card } : null,
        reason: fresh.ok ? null : { code: fresh.code, message: signupsErrorMessage(fresh.code) },
      },
      status,
    );
  } catch {
    // The write may have gone through. The same request finds out.
    return signupsFailure("ASSISTANT_UNCONFIRMED", 503);
  }
}
