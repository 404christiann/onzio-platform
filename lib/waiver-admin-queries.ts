import type { SupabaseClient } from "@supabase/supabase-js";
import {
  failWaiver,
  type WaiverListItem,
  type WaiverRequestItem,
  type WaiverRequestStatus,
  type WaiverSignatureItem,
  type WaiverVersionItem,
  waiverErrorFromDatabase,
} from "@/lib/waiver-contracts";

// Staff waiver reads (no writes, so the admin page can import them directly). Always the signed-in
// staff member's cookie client, so RLS (fresh session + active owner/admin) decides every read; the
// club id always comes from the host-resolved club context, never from the request.
// Writes live in lib/waiver-admin.ts, which re-exports these.

export type StaffClient = SupabaseClient<any, any, any>;
type DatabaseError = { code?: string; message?: string } | null;
type QueryResult<T> = { data: T | null; error: DatabaseError };

export type WaiverRow = {
  id: string;
  title: string;
  revision: number;
  current_version_id: string | null;
  archived_at: string | null;
  created_at: string;
  updated_at: string;
};

type VersionRow = {
  id: string;
  waiver_id: string;
  version_number: number;
  content_sha256: string;
  published_at: string;
  body?: string;
};

type RequestRow = {
  id: string;
  waiver_id: string;
  signup_id: string | null;
  recipient_email: string;
  sent_at: string;
  expires_at: string;
  revoked_at: string | null;
  last_reminded_at: string | null;
  reminder_count: number;
};

type SignatureRow = {
  id: string;
  waiver_id: string;
  waiver_version_id: string;
  content_sha256: string;
  signer_email: string;
  typed_name: string;
  signed_for_name: string | null;
  signup_id: string | null;
  request_id: string | null;
  signed_at: string;
};

export function onzioSchema(supabase: StaffClient) {
  return supabase.schema("onzio");
}

export function rows<T>(result: QueryResult<unknown>): T[] {
  if (result.error) throw waiverErrorFromDatabase(result.error);
  return (result.data as T[] | null) ?? [];
}

export function row<T>(result: QueryResult<unknown>): T | null {
  if (result.error) throw waiverErrorFromDatabase(result.error);
  return (result.data as T | null) ?? null;
}

function countBy<T>(items: T[], key: (item: T) => string | null): Map<string, number> {
  const counts = new Map<string, number>();
  for (const item of items) {
    const value = key(item);
    if (value) counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  return counts;
}

export async function requireWaiver(
  supabase: StaffClient,
  clubId: string,
  waiverId: string,
): Promise<WaiverRow> {
  const waiver = row<WaiverRow>(
    await onzioSchema(supabase)
      .from("waivers")
      .select("id,title,revision,current_version_id,archived_at,created_at,updated_at")
      .eq("club_id", clubId)
      .eq("id", waiverId)
      .maybeSingle(),
  );
  if (!waiver) failWaiver("WAIVER_NOT_FOUND");
  return waiver;
}

export async function listClubWaivers(
  supabase: StaffClient,
  clubId: string,
): Promise<WaiverListItem[]> {
  const db = onzioSchema(supabase);
  const [waivers, versions, requests, signatures] = await Promise.all([
    db
      .from("waivers")
      .select("id,title,revision,current_version_id,archived_at,created_at,updated_at")
      .eq("club_id", clubId)
      .order("created_at", { ascending: false }),
    db
      .from("waiver_versions")
      .select("id,waiver_id,version_number,content_sha256,published_at")
      .eq("club_id", clubId),
    db.from("waiver_requests").select("id,waiver_id").eq("club_id", clubId),
    db.from("waiver_signatures").select("id,waiver_id").eq("club_id", clubId),
  ]);
  const versionRows = rows<VersionRow>(versions);
  const versionsById = new Map(versionRows.map((version) => [version.id, version]));
  const versionCounts = countBy(versionRows, (version) => version.waiver_id);
  const requestCounts = countBy(rows<{ waiver_id: string }>(requests), (request) => request.waiver_id);
  const signatureCounts = countBy(rows<{ waiver_id: string }>(signatures), (signature) => signature.waiver_id);

  return rows<WaiverRow>(waivers).map((waiver) => {
    const current = waiver.current_version_id ? versionsById.get(waiver.current_version_id) : undefined;
    return {
      id: waiver.id,
      title: waiver.title,
      revision: waiver.revision,
      archivedAt: waiver.archived_at,
      createdAt: waiver.created_at,
      updatedAt: waiver.updated_at,
      currentVersion: current
        ? {
            id: current.id,
            versionNumber: current.version_number,
            contentSha256: current.content_sha256,
            publishedAt: current.published_at,
          }
        : null,
      versionCount: versionCounts.get(waiver.id) ?? 0,
      requestCount: requestCounts.get(waiver.id) ?? 0,
      signatureCount: signatureCounts.get(waiver.id) ?? 0,
    };
  });
}

export async function listWaiverVersions(
  supabase: StaffClient,
  clubId: string,
  waiverId: string,
): Promise<WaiverVersionItem[]> {
  const waiver = await requireWaiver(supabase, clubId, waiverId);
  const db = onzioSchema(supabase);
  const [versions, signatures] = await Promise.all([
    db
      .from("waiver_versions")
      .select("id,waiver_id,version_number,content_sha256,published_at,body")
      .eq("club_id", clubId)
      .eq("waiver_id", waiverId)
      .order("version_number", { ascending: false }),
    db
      .from("waiver_signatures")
      .select("id,waiver_version_id")
      .eq("club_id", clubId)
      .eq("waiver_id", waiverId),
  ]);
  const signatureCounts = countBy(
    rows<{ waiver_version_id: string }>(signatures),
    (signature) => signature.waiver_version_id,
  );
  return rows<VersionRow>(versions).map((version) => ({
    id: version.id,
    versionNumber: version.version_number,
    contentSha256: version.content_sha256,
    publishedAt: version.published_at,
    body: version.body ?? "",
    isCurrent: version.id === waiver.current_version_id,
    signatureCount: signatureCounts.get(version.id) ?? 0,
  }));
}

export function waiverRequestStatus(
  request: Pick<RequestRow, "revoked_at" | "expires_at">,
  signed: boolean,
  now: Date,
): WaiverRequestStatus {
  if (signed) return "signed";
  if (request.revoked_at !== null) return "revoked";
  if (new Date(request.expires_at).getTime() <= now.getTime()) return "expired";
  return "pending";
}

export async function listWaiverRequests(
  supabase: StaffClient,
  clubId: string,
  waiverId: string,
  now = new Date(),
): Promise<WaiverRequestItem[]> {
  await requireWaiver(supabase, clubId, waiverId);
  const db = onzioSchema(supabase);
  const [requests, signatures] = await Promise.all([
    db
      .from("waiver_requests")
      .select("id,waiver_id,signup_id,recipient_email,sent_at,expires_at,revoked_at,last_reminded_at,reminder_count")
      .eq("club_id", clubId)
      .eq("waiver_id", waiverId)
      .order("sent_at", { ascending: false }),
    db
      .from("waiver_signatures")
      .select("id,request_id,typed_name,signed_for_name,signed_at")
      .eq("club_id", clubId)
      .eq("waiver_id", waiverId)
      .not("request_id", "is", null)
      .order("signed_at", { ascending: true }),
  ]);
  const signaturesByRequest = new Map<string, Pick<SignatureRow, "id" | "typed_name" | "signed_for_name" | "signed_at">>();
  for (const signature of rows<SignatureRow>(signatures)) {
    if (signature.request_id && !signaturesByRequest.has(signature.request_id)) {
      signaturesByRequest.set(signature.request_id, signature);
    }
  }
  return rows<RequestRow>(requests).map((request) => {
    const signature = signaturesByRequest.get(request.id) ?? null;
    return {
      id: request.id,
      signupId: request.signup_id,
      recipientEmail: request.recipient_email,
      sentAt: request.sent_at,
      expiresAt: request.expires_at,
      revokedAt: request.revoked_at,
      lastRemindedAt: request.last_reminded_at,
      reminderCount: request.reminder_count ?? 0,
      status: waiverRequestStatus(request, signature !== null, now),
      signature: signature
        ? {
            id: signature.id,
            typedName: signature.typed_name,
            signedForName: signature.signed_for_name,
            signedAt: signature.signed_at,
          }
        : null,
    };
  });
}

export async function listWaiverSignatures(
  supabase: StaffClient,
  clubId: string,
  waiverId: string,
): Promise<WaiverSignatureItem[]> {
  await requireWaiver(supabase, clubId, waiverId);
  const db = onzioSchema(supabase);
  const [signatures, versions] = await Promise.all([
    db
      .from("waiver_signatures")
      .select("id,waiver_id,waiver_version_id,content_sha256,signer_email,typed_name,signed_for_name,signup_id,request_id,signed_at")
      .eq("club_id", clubId)
      .eq("waiver_id", waiverId)
      .order("signed_at", { ascending: false }),
    db
      .from("waiver_versions")
      .select("id,version_number")
      .eq("club_id", clubId)
      .eq("waiver_id", waiverId),
  ]);
  const versionNumbers = new Map(
    rows<{ id: string; version_number: number }>(versions).map((version) => [version.id, version.version_number]),
  );
  return rows<SignatureRow>(signatures).map((signature) => ({
    id: signature.id,
    waiverVersionId: signature.waiver_version_id,
    versionNumber: versionNumbers.get(signature.waiver_version_id) ?? null,
    contentSha256: signature.content_sha256,
    signerEmail: signature.signer_email,
    typedName: signature.typed_name,
    signedForName: signature.signed_for_name,
    signupId: signature.signup_id,
    requestId: signature.request_id,
    signedAt: signature.signed_at,
  }));
}
