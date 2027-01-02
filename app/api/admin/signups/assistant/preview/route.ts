import { z } from "zod";

import { askedSchema, pickNamesSchema } from "@/lib/assistant/pick-schema";
import { previewAsked } from "@/lib/assistant/service";
import {
  readJsonBody,
  requireSignupsAdminAuthorization,
  signupsFailure,
  signupsJson,
  signupsWriteFailure,
} from "@/lib/signups/admin-auth";

export const dynamic = "force-dynamic";

const uuid = z.uuid().transform((id) => id.toLowerCase());
const bodySchema = z.strictObject({ operationId: uuid, formId: uuid, asked: askedSchema, names: pickNamesSchema });

// POST { operationId, formId, asked, names }: the next card, when one message asked for several. Made from what staff
// asked for, on the form as it is now, without the AI. Nothing on the form changes. The operation id becomes the action's
// id, so sending the same preview twice gives one card.

export async function POST(request: Request) {
  const auth = await requireSignupsAdminAuthorization(request, { requireContentMutation: true, requireAssistant: true });
  if (!auth.ok) return auth.response;
  const body = bodySchema.safeParse(await readJsonBody(request));
  if (!body.success) return signupsFailure("INVALID_ASSISTANT_REQUEST", 400);
  const { operationId, ...asked } = body.data;
  try {
    const result = await previewAsked(auth.context, { actionId: operationId, ...asked });
    return result.ok ? signupsJson(result.shown) : signupsWriteFailure(result);
  } catch {
    return signupsFailure("DATABASE_OPERATION_FAILED", 500);
  }
}
