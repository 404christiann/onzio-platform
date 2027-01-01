import { previewChange } from "@/lib/assistant/service";
import {
  readJsonBody,
  requireSignupsAdminAuthorization,
  resolveOperationId,
  signupsFailure,
  signupsJson,
  signupsWriteFailure,
} from "@/lib/signups/admin-auth";

export const dynamic = "force-dynamic";

// POST { change, operationId? }: the change card for one form. Nothing on the form changes. The operation id becomes
// the action's id, so sending the same preview twice gives one card.

export async function POST(request: Request) {
  const auth = await requireSignupsAdminAuthorization(request, { requireContentMutation: true, requireAssistant: true });
  if (!auth.ok) return auth.response;
  const body = (await readJsonBody(request)) as { change?: unknown; operationId?: unknown } | null | undefined;
  const actionId = body && typeof body === "object" ? resolveOperationId(body.operationId) : null;
  if (!body || !actionId) return signupsFailure("INVALID_ASSISTANT_REQUEST", 400);
  try {
    const result = await previewChange(auth.context, { actionId, change: body.change });
    return result.ok ? signupsJson({ actionId: result.actionId, card: result.card }) : signupsWriteFailure(result);
  } catch {
    return signupsFailure("DATABASE_OPERATION_FAILED", 500);
  }
}
