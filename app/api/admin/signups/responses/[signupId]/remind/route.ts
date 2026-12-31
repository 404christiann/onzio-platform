import { canMutateClubContent } from "@/lib/admin-tab-page";
import { revalidateClub } from "@/lib/revalidate-club";
import {
  isUuid,
  readJsonBody,
  requireSignupsAdminAuthorization,
  resolveOperationId,
  signupsFailure,
  signupsJson,
} from "@/lib/signups/admin-auth";
import { parseActionBody, reminderBodySchema } from "@/lib/signups/responses-schema";
import {
  getSignupListRow,
  latestWaiverRequestSentAt,
  REMINDER_COOLDOWN_MS,
  sendPaymentReminder,
} from "@/lib/signups/responses-service";
import { verifiedClubRequestOrigin } from "@/lib/stripe-config";
import { createClubWaiverRequest } from "@/lib/waiver-admin";
import { WaiverError } from "@/lib/waiver-contracts";

export const dynamic = "force-dynamic";

// POST: send one reminder for a sign-up.
// - kind "payment": an email with the amount due and the form's manual ways to pay, for an unpaid,
//   active sign-up with no card hold. Never a status link (only its hash is stored). At most one
//   per sign-up every five minutes.
// - kind "waiver": a fresh signing link for one unsigned waiver, through the waivers module
//   (createClubWaiverRequest), which needs content editing allowed. At most one per sign-up and
//   waiver every five minutes, from the links already sent.

const WAIVER_ERROR_CODES: Record<string, { code: string; status: number }> = {
  WAIVER_NOT_PUBLISHED: { code: "WAIVER_NOT_PUBLISHED", status: 422 },
  WAIVER_ARCHIVED: { code: "WAIVER_NOT_PUBLISHED", status: 422 },
  WAIVER_NOT_FOUND: { code: "REMINDER_NOT_APPLICABLE", status: 422 },
  WAIVER_REQUEST_REPLAYED: { code: "WAIVER_REQUEST_REPLAYED", status: 409 },
  IDEMPOTENCY_CONFLICT: { code: "IDEMPOTENCY_CONFLICT", status: 409 },
  SIGNUP_NOT_FOUND: { code: "SIGNUP_NOT_FOUND", status: 404 },
  FORBIDDEN: { code: "FORBIDDEN", status: 403 },
  NOT_AUTHORIZED: { code: "FORBIDDEN", status: 403 },
  INVALID_WAIVER_REQUEST: { code: "INVALID_SIGNUP_ACTION_REQUEST", status: 400 },
};

export async function POST(request: Request, { params }: { params: Promise<{ signupId: string }> }) {
  const auth = await requireSignupsAdminAuthorization(request, { requireSameOrigin: true });
  if (!auth.ok) return auth.response;
  const { supabase, club } = auth.context;
  const { signupId: rawSignupId } = await params;
  if (!isUuid(rawSignupId)) return signupsFailure("SIGNUP_NOT_FOUND", 404);
  const signupId = rawSignupId.toLowerCase();

  const body = parseActionBody(reminderBodySchema, await readJsonBody(request));
  const operationId = body ? resolveOperationId(body.operationId) : null;
  if (!body || !operationId) return signupsFailure("INVALID_SIGNUP_ACTION_REQUEST", 400);
  // A waiver link is a content change (assert_signups_editor); a payment reminder is not.
  if (body.kind === "waiver" && !canMutateClubContent(club)) return signupsFailure("CONTENT_MUTATION_FORBIDDEN", 403);

  let signup;
  try {
    signup = await getSignupListRow(supabase, club.id, signupId);
  } catch {
    return signupsFailure("DATABASE_OPERATION_FAILED", 500);
  }
  if (!signup) return signupsFailure("SIGNUP_NOT_FOUND", 404);

  if (body.kind === "payment") {
    let outcome;
    try {
      outcome = await sendPaymentReminder(supabase, { clubId: club.id, clubName: club.name, signup, reminderId: operationId });
    } catch {
      return signupsFailure("DATABASE_OPERATION_FAILED", 500);
    }
    if (!outcome.ok) return signupsFailure(outcome.code, outcome.code === "REMINDER_COOLDOWN_ACTIVE" ? 429 : 422);
    revalidateClub(club.id);
    return signupsJson({ kind: "payment", emailStatus: outcome.emailStatus });
  }

  const waiverId = body.waiverId;
  const status = signup.waiver_statuses.find((entry) => entry.waiver_id === waiverId);
  if (signup.cancelled_at !== null || !status || status.signed) return signupsFailure("REMINDER_NOT_APPLICABLE", 422);

  let lastSentAt;
  try {
    lastSentAt = await latestWaiverRequestSentAt(supabase, club.id, signupId, waiverId);
  } catch {
    return signupsFailure("DATABASE_OPERATION_FAILED", 500);
  }
  if (lastSentAt && Date.now() - new Date(lastSentAt).getTime() < REMINDER_COOLDOWN_MS) {
    return signupsFailure("REMINDER_COOLDOWN_ACTIVE", 429);
  }

  const publicBaseUrl = verifiedClubRequestOrigin({
    primaryDomain: club.primaryDomain,
    clubSlug: club.slug,
    requestHost: request.headers.get("host"),
  });
  try {
    const created = await createClubWaiverRequest(
      supabase,
      club.id,
      waiverId,
      {
        recipientEmail: signup.contact_email,
        signupId: signup.signup_id,
        expiresInDays: 14,
        sendEmail: true,
        operationId,
      },
      publicBaseUrl,
      { clubName: club.name },
    );
    revalidateClub(club.id);
    return signupsJson(
      {
        kind: "waiver",
        requestId: created.requestId,
        waiverId: created.waiverId,
        expiresAt: created.expiresAt,
        signingUrl: created.signingUrl,
        emailStatus: created.emailStatus,
      },
      201,
    );
  } catch (error) {
    const mapped = error instanceof WaiverError ? WAIVER_ERROR_CODES[error.code] : undefined;
    return mapped ? signupsFailure(mapped.code, mapped.status) : signupsFailure("DATABASE_OPERATION_FAILED", 500);
  }
}
