import { createServiceRoleClient } from "@/lib/supabase-service-role";
import {
  failWaiver,
  type PublicWaiverReceipt,
  type PublicWaiverState,
  type SignWaiverRequestInput,
  type SignWaiverResult,
  waiverErrorFromDatabase,
} from "@/lib/waiver-contracts";
import {
  hashAuditValue,
  hashWaiverContent,
  hashWaiverToken,
  isValidWaiverTokenFormat,
} from "@/lib/waiver-tokens";

// Public waiver signing. The only waiver module on the service-role boundary: every query is
// scoped by the club resolved from the trusted host (never a client-supplied club), and
// onzio.sign_waiver is granted to service_role only.

type DatabaseError = { code?: string; message?: string } | null;
type QueryResult<T> = { data: T | null; error: DatabaseError };

type RequestRow = {
  id: string;
  waiver_id: string;
  signup_id: string | null;
  recipient_email: string;
  expires_at: string;
  revoked_at: string | null;
};

type SignatureRow = {
  id: string;
  waiver_id: string;
  waiver_version_id: string;
  content_sha256: string;
  signer_email: string;
  typed_name: string;
  signed_for_name: string | null;
  signed_at: string;
};

type WaiverRow = {
  id: string;
  title: string;
  current_version_id: string | null;
  archived_at: string | null;
};

type VersionRow = {
  id: string;
  waiver_id: string;
  version_number: number;
  body: string;
  content_sha256: string;
};

type SignWaiverRpcResult = {
  signature_id: string;
  waiver_id: string;
  waiver_version_id: string;
  content_sha256: string;
  signup_id: string | null;
  request_id: string | null;
  signed_at: string;
  already_signed?: boolean;
};

export type WaiverAuditContext = {
  ipAddress?: string | null;
  userAgent?: string | null;
};

type ServiceClient = ReturnType<typeof createServiceRoleClient>;
type Onzio = ReturnType<ServiceClient["schema"]>;

/** Optional injected client (tests); defaults to the service-role client. */
export type WaiverServiceClient = Pick<ServiceClient, "schema">;

function serviceSchema(client?: WaiverServiceClient): Onzio {
  return (client ?? createServiceRoleClient()).schema("onzio") as Onzio;
}

function read<T>(result: QueryResult<unknown>): T | null {
  if (result.error) throw waiverErrorFromDatabase(result.error);
  return (result.data as T | null) ?? null;
}

function isExpired(expiresAt: string, now: Date): boolean {
  return new Date(expiresAt).getTime() <= now.getTime();
}

async function loadRequest(onzio: Onzio, clubId: string, tokenHash: string) {
  return read<RequestRow>(
    await onzio
      .from("waiver_requests")
      .select("id,waiver_id,signup_id,recipient_email,expires_at,revoked_at")
      .eq("club_id", clubId)
      .eq("token_hash", tokenHash)
      .maybeSingle(),
  );
}

async function loadRequestSignature(onzio: Onzio, clubId: string, requestId: string) {
  return read<SignatureRow>(
    await onzio
      .from("waiver_signatures")
      .select("id,waiver_id,waiver_version_id,content_sha256,signer_email,typed_name,signed_for_name,signed_at")
      .eq("club_id", clubId)
      .eq("request_id", requestId)
      .order("signed_at", { ascending: true })
      .limit(1)
      .maybeSingle(),
  );
}

async function loadSignatureById(onzio: Onzio, clubId: string, signatureId: string) {
  return read<SignatureRow>(
    await onzio
      .from("waiver_signatures")
      .select("id,waiver_id,waiver_version_id,content_sha256,signer_email,typed_name,signed_for_name,signed_at")
      .eq("club_id", clubId)
      .eq("id", signatureId)
      .maybeSingle(),
  );
}

async function loadWaiver(onzio: Onzio, clubId: string, waiverId: string) {
  return read<WaiverRow>(
    await onzio
      .from("waivers")
      .select("id,title,current_version_id,archived_at")
      .eq("club_id", clubId)
      .eq("id", waiverId)
      .maybeSingle(),
  );
}

async function loadVersion(onzio: Onzio, clubId: string, waiverId: string, versionId: string) {
  return read<VersionRow>(
    await onzio
      .from("waiver_versions")
      .select("id,waiver_id,version_number,body,content_sha256")
      .eq("club_id", clubId)
      .eq("waiver_id", waiverId)
      .eq("id", versionId)
      .maybeSingle(),
  );
}

async function receiptForSignature(
  onzio: Onzio,
  clubId: string,
  signature: SignatureRow,
): Promise<PublicWaiverReceipt> {
  const [waiver, version] = await Promise.all([
    loadWaiver(onzio, clubId, signature.waiver_id),
    loadVersion(onzio, clubId, signature.waiver_id, signature.waiver_version_id),
  ]);
  return {
    signatureId: signature.id,
    waiverId: signature.waiver_id,
    waiverTitle: waiver?.title ?? "Waiver",
    waiverVersionId: signature.waiver_version_id,
    versionNumber: version?.version_number ?? 0,
    contentSha256: signature.content_sha256,
    signerEmail: signature.signer_email,
    typedName: signature.typed_name,
    signedForName: signature.signed_for_name,
    signedAt: signature.signed_at,
  };
}

function hasIntactDigest(version: VersionRow): boolean {
  return hashWaiverContent(version.body) === version.content_sha256;
}

/** Resolves a standalone link for the public signing page. Never throws for a bad token. */
export async function resolveStandaloneWaiverByToken(input: {
  clubId: string;
  rawToken: string;
  now?: Date;
  client?: WaiverServiceClient;
}): Promise<PublicWaiverState> {
  if (!isValidWaiverTokenFormat(input.rawToken)) return { status: "not_found" };
  const now = input.now ?? new Date();
  const onzio = serviceSchema(input.client);

  const request = await loadRequest(onzio, input.clubId, hashWaiverToken(input.rawToken));
  if (!request) return { status: "not_found" };

  // A signed link keeps showing its receipt, even after it expires.
  const signature = await loadRequestSignature(onzio, input.clubId, request.id);
  if (signature) {
    return { status: "already_signed", receipt: await receiptForSignature(onzio, input.clubId, signature) };
  }

  if (request.revoked_at !== null) return { status: "revoked" };
  if (isExpired(request.expires_at, now)) return { status: "expired", expiresAt: request.expires_at };

  const waiver = await loadWaiver(onzio, input.clubId, request.waiver_id);
  if (!waiver || waiver.archived_at !== null || !waiver.current_version_id) {
    return { status: "unavailable" };
  }
  const version = await loadVersion(onzio, input.clubId, waiver.id, waiver.current_version_id);
  if (!version) return { status: "unavailable" };
  if (!hasIntactDigest(version)) {
    console.error("waiver version digest mismatch", { waiverVersionId: version.id });
    return { status: "unavailable" };
  }

  return {
    status: "ready",
    request: { id: request.id, recipientEmail: request.recipient_email, expiresAt: request.expires_at },
    waiver: { id: waiver.id, title: waiver.title },
    version: {
      id: version.id,
      versionNumber: version.version_number,
      body: version.body,
      contentSha256: version.content_sha256,
    },
  };
}

function auditSalt(): string {
  const configured = process.env.WAIVER_AUDIT_HASH_SALT?.trim();
  if (configured) return configured;
  // Derived, never the key itself: a stable server-only secret per deployment.
  return hashWaiverContent(`waiver-audit:${process.env.SUPABASE_SERVICE_ROLE_KEY ?? ""}`);
}

async function recordSignatureAudit(
  onzio: Onzio,
  clubId: string,
  signature: SignWaiverRpcResult,
  auditContext: WaiverAuditContext,
) {
  const salt = auditSalt();
  try {
    const { error } = await onzio.from("audit_events").insert({
      club_id: clubId,
      actor_user_id: null,
      // audit_events.actor_type is constrained to staff/system actors; the public signer is
      // recorded in the payload instead.
      actor_type: "system",
      operation: "waiver_signed",
      resource_type: "waiver_signature",
      resource_id: signature.signature_id,
      request_id: signature.request_id,
      payload: {
        actor: "public_signer",
        waiver_id: signature.waiver_id,
        waiver_version_id: signature.waiver_version_id,
        request_id: signature.request_id,
        content_sha256: signature.content_sha256,
        ip_hash: hashAuditValue(auditContext.ipAddress, salt),
        user_agent_hash: hashAuditValue(auditContext.userAgent, salt),
      },
    });
    if (error) console.warn("waiver audit insert failed", { code: error.code ?? null });
  } catch {
    console.warn("waiver audit insert failed", { code: null });
  }
}

/** Signs a standalone link once. A repeat submission returns the existing receipt. */
export async function submitStandaloneWaiverSignature(input: {
  clubId: string;
  input: SignWaiverRequestInput;
  auditContext?: WaiverAuditContext;
  now?: Date;
  client?: WaiverServiceClient;
}): Promise<SignWaiverResult> {
  const { clubId, input: body } = input;
  const now = input.now ?? new Date();
  if (!isValidWaiverTokenFormat(body.token)) failWaiver("WAIVER_REQUEST_NOT_FOUND");
  const tokenHash = hashWaiverToken(body.token);
  const onzio = serviceSchema(input.client);

  const request = await loadRequest(onzio, clubId, tokenHash);
  if (!request) failWaiver("WAIVER_REQUEST_NOT_FOUND");

  const existing = await loadRequestSignature(onzio, clubId, request.id);
  if (existing) {
    return { alreadySigned: true, receipt: await receiptForSignature(onzio, clubId, existing) };
  }

  if (request.waiver_id !== body.waiverId) failWaiver("WAIVER_REQUEST_NOT_FOUND");
  if (request.revoked_at !== null) failWaiver("WAIVER_REQUEST_REVOKED");
  if (isExpired(request.expires_at, now)) failWaiver("WAIVER_REQUEST_EXPIRED");

  const waiver = await loadWaiver(onzio, clubId, body.waiverId);
  if (!waiver || waiver.archived_at !== null) failWaiver("WAIVER_NOT_PUBLISHED");

  const version = await loadVersion(onzio, clubId, body.waiverId, body.waiverVersionId);
  if (!version) failWaiver("WAIVER_VERSION_NOT_FOUND");
  if (version.content_sha256 !== body.expectedContentSha256 || !hasIntactDigest(version)) {
    failWaiver("WAIVER_CONTENT_HASH_MISMATCH");
  }

  const signedForName = body.signedForName?.trim() || null;
  const typedName = body.typedName.trim();
  const signerEmail = body.signerEmail.trim();
  const rpc = await onzio.rpc("sign_waiver", {
    p_club_id: clubId,
    p_waiver_id: body.waiverId,
    p_waiver_version_id: version.id,
    p_signer_email: signerEmail,
    p_typed_name: typedName,
    p_signed_for_name: signedForName,
    p_signup_id: request.signup_id,
    p_request_token_hash: tokenHash,
  });
  if (rpc.error) throw waiverErrorFromDatabase(rpc.error);
  const signature = rpc.data as SignWaiverRpcResult | null;
  if (!signature?.signature_id) failWaiver("WAIVER_OPERATION_FAILED");

  if (signature.already_signed === true) {
    // Lost a race (or repeated the link): the database returned the stored signature. Report what
    // was actually stored, and do not audit a second signing.
    const stored = await loadSignatureById(onzio, clubId, signature.signature_id);
    if (!stored) failWaiver("WAIVER_OPERATION_FAILED");
    return { alreadySigned: true, receipt: await receiptForSignature(onzio, clubId, stored) };
  }

  await recordSignatureAudit(onzio, clubId, signature, input.auditContext ?? {});

  return {
    alreadySigned: false,
    receipt: {
      signatureId: signature.signature_id,
      waiverId: signature.waiver_id,
      waiverTitle: waiver.title,
      waiverVersionId: signature.waiver_version_id,
      versionNumber: version.version_number,
      contentSha256: signature.content_sha256,
      signerEmail,
      typedName,
      signedForName,
      signedAt: signature.signed_at,
    },
  };
}
