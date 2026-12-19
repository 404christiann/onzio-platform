import { sendWaiverRequestEmail } from "@/lib/email/send-waiver-request-email";
import {
  onzioSchema,
  requireWaiver,
  row,
  type StaffClient,
} from "@/lib/waiver-admin-queries";
import {
  type CreateWaiverRequestInput,
  type CreatedWaiverRequest,
  failWaiver,
  type PublishWaiverResult,
  type PublishWaiverVersionInput,
  type WaiverEmailStatus,
  waiverErrorFromDatabase,
} from "@/lib/waiver-contracts";
import { generateWaiverToken, hashWaiverContent, hashWaiverToken } from "@/lib/waiver-tokens";

// Staff waiver data and RPC layer. Always the signed-in staff member's cookie client (never
// service_role), so RLS and assert_signups_editor decide every call; the club id always comes from
// the host-resolved club context, never from the request. Reads live in lib/waiver-admin-queries.ts
// (write-free, importable by the admin page) and are re-exported here.

export {
  listClubWaivers,
  listWaiverRequests,
  listWaiverSignatures,
  listWaiverVersions,
  waiverRequestStatus,
} from "@/lib/waiver-admin-queries";

export async function publishClubWaiverVersion(
  supabase: StaffClient,
  clubId: string,
  input: PublishWaiverVersionInput,
): Promise<PublishWaiverResult> {
  const { data, error } = await onzioSchema(supabase).rpc("publish_waiver_version", {
    p_club_id: clubId,
    p_waiver_id: input.waiverId ?? null,
    p_title: input.title,
    p_body: input.body,
    p_operation_id: input.operationId,
  });
  if (error) throw waiverErrorFromDatabase(error);
  const result = data as {
    waiver_id?: string;
    version_id?: string;
    version_number?: number;
    content_sha256?: string;
  } | null;
  if (!result?.waiver_id || !result.version_id || typeof result.version_number !== "number") {
    failWaiver("WAIVER_OPERATION_FAILED");
  }
  // Postgres computed the digest; it must match the exact text the admin submitted.
  if (result.content_sha256 !== hashWaiverContent(input.body)) {
    failWaiver("WAIVER_CONTENT_HASH_MISMATCH");
  }
  return {
    waiverId: result.waiver_id,
    versionId: result.version_id,
    versionNumber: result.version_number,
    contentSha256: result.content_sha256,
  };
}

/** Archive, never delete: versions, requests and signatures reference the waiver. */
export async function archiveClubWaiver(
  supabase: StaffClient,
  clubId: string,
  waiverId: string,
  now = new Date(),
): Promise<void> {
  const waiver = await requireWaiver(supabase, clubId, waiverId);
  if (waiver.archived_at !== null) failWaiver("WAIVER_ARCHIVED");
  const archived = row<{ id: string }>(
    await onzioSchema(supabase)
      .from("waivers")
      .update({ archived_at: now.toISOString() })
      .eq("club_id", clubId)
      .eq("id", waiverId)
      .is("archived_at", null)
      .select("id")
      .maybeSingle(),
  );
  if (!archived) failWaiver("WAIVER_ARCHIVED");
}

/**
 * Issues a standalone signing link. The raw token exists only in this call and the returned
 * signingUrl; the database stores its SHA-256. A resend is a fresh request with a fresh token.
 */
export async function createClubWaiverRequest(
  supabase: StaffClient,
  clubId: string,
  waiverId: string,
  input: CreateWaiverRequestInput,
  publicBaseUrl: string,
  context: { clubName: string; now?: Date },
): Promise<CreatedWaiverRequest> {
  const waiver = await requireWaiver(supabase, clubId, waiverId);
  if (waiver.archived_at !== null || !waiver.current_version_id) failWaiver("WAIVER_NOT_PUBLISHED");

  const now = context.now ?? new Date();
  const rawToken = generateWaiverToken();
  const tokenHash = hashWaiverToken(rawToken);
  const expiresAt = new Date(now.getTime() + input.expiresInDays * 24 * 60 * 60 * 1000).toISOString();

  const { data, error } = await onzioSchema(supabase).rpc("create_waiver_request", {
    p_club_id: clubId,
    p_waiver_id: waiverId,
    p_recipient_email: input.recipientEmail,
    p_token_hash: tokenHash,
    p_expires_at: expiresAt,
    p_signup_id: input.signupId ?? null,
    p_operation_id: input.operationId,
  });
  if (error) throw waiverErrorFromDatabase(error);
  const result = data as {
    request_id?: string;
    waiver_id?: string;
    signup_id?: string | null;
    expires_at?: string;
  } | null;
  if (!result?.request_id || !result.waiver_id || !result.expires_at) {
    failWaiver("WAIVER_OPERATION_FAILED");
  }

  // A replayed operation id returns the first call's receipt, whose token this call never saw.
  const stored = row<{ token_hash: string; recipient_email: string }>(
    await onzioSchema(supabase)
      .from("waiver_requests")
      .select("token_hash,recipient_email")
      .eq("club_id", clubId)
      .eq("id", result.request_id)
      .maybeSingle(),
  );
  if (!stored || stored.token_hash !== tokenHash) failWaiver("WAIVER_REQUEST_REPLAYED");

  const signingUrl = `${publicBaseUrl.replace(/\/+$/, "")}/waiver/${rawToken}`;
  const emailStatus: WaiverEmailStatus = input.sendEmail
    ? await sendWaiverRequestEmail({
        requestId: result.request_id,
        recipientEmail: stored.recipient_email,
        clubName: context.clubName,
        waiverTitle: waiver.title,
        expiresAt: result.expires_at,
        signingUrl,
      })
    : { status: "skipped", reason: "Email sending was turned off for this link." };

  return {
    requestId: result.request_id,
    waiverId: result.waiver_id,
    signupId: result.signup_id ?? null,
    recipientEmail: stored.recipient_email,
    expiresAt: result.expires_at,
    signingUrl,
    emailStatus,
  };
}
