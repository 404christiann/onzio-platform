import { z } from "zod";
import { ContractError } from "@/lib/contract-error";

export const WAIVER_TITLE_MAX = 160;
export const WAIVER_BODY_MAX = 50_000;
export const WAIVER_REQUEST_DEFAULT_EXPIRY_DAYS = 14;
export const WAIVER_REQUEST_MAX_EXPIRY_DAYS = 90;

const uuid = z.uuid();
const revision = z.number().int().min(1);
const email = z.string().trim().min(3).max(320).email();
const sha256Hex = z.string().regex(/^[0-9a-f]{64}$/);
export const waiverTokenSchema = z.string().regex(/^[A-Za-z0-9_-]{32,128}$/);

export const publishWaiverVersionSchema = z
  .object({
    waiverId: uuid.optional(),
    title: z.string().trim().min(1).max(WAIVER_TITLE_MAX),
    body: z.string().min(1).max(WAIVER_BODY_MAX).refine((value) => value.trim().length > 0),
    operationId: uuid,
    /** The revision being replaced. Required with waiverId; a new waiver has none. */
    expectedRevision: revision.optional(),
  })
  .strict();

export const archiveWaiverSchema = z
  .object({ waiverId: uuid, expectedRevision: revision, operationId: uuid })
  .strict();

/** POST /api/admin/waivers: one discriminated body per action. */
export const waiverAdminActionSchema = z
  .discriminatedUnion("action", [
    publishWaiverVersionSchema.extend({ action: z.literal("publish") }).strict(),
    archiveWaiverSchema.extend({ action: z.literal("archive") }).strict(),
  ])
  .refine((body) => (body.waiverId === undefined) === (body.expectedRevision === undefined), {
    path: ["expectedRevision"],
  });

export const createWaiverRequestSchema = z
  .object({
    recipientEmail: email,
    expiresInDays: z
      .number()
      .int()
      .min(1)
      .max(WAIVER_REQUEST_MAX_EXPIRY_DAYS)
      .default(WAIVER_REQUEST_DEFAULT_EXPIRY_DAYS),
    sendEmail: z.boolean().default(true),
    signupId: uuid.nullable().optional(),
    operationId: uuid,
  })
  .strict();

export const signWaiverRequestSchema = z
  .object({
    token: waiverTokenSchema,
    waiverId: uuid,
    waiverVersionId: uuid,
    expectedContentSha256: sha256Hex,
    signerEmail: email,
    typedName: z.string().trim().min(2).max(160),
    signedForName: z.string().trim().max(160).nullable().optional(),
    consentAccepted: z.literal(true),
  })
  .strict();

export const waiverIdParamSchema = uuid;

export type PublishWaiverVersionInput = z.infer<typeof publishWaiverVersionSchema>;
export type ArchiveWaiverInput = z.infer<typeof archiveWaiverSchema>;
export type WaiverAdminAction = z.infer<typeof waiverAdminActionSchema>;
export type CreateWaiverRequestInput = z.infer<typeof createWaiverRequestSchema>;
export type SignWaiverRequestInput = z.infer<typeof signWaiverRequestSchema>;

// ---- Admin DTOs -------------------------------------------------------------------------------

export type WaiverVersionSummary = {
  id: string;
  versionNumber: number;
  contentSha256: string;
  publishedAt: string;
};

export type WaiverListItem = {
  id: string;
  title: string;
  revision: number;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
  currentVersion: WaiverVersionSummary | null;
  versionCount: number;
  requestCount: number;
  signatureCount: number;
};

export type WaiverVersionItem = WaiverVersionSummary & {
  body: string;
  isCurrent: boolean;
  signatureCount: number;
};

export type WaiverRequestStatus = "pending" | "signed" | "expired" | "revoked";

export type WaiverRequestItem = {
  id: string;
  signupId: string | null;
  recipientEmail: string;
  sentAt: string;
  expiresAt: string;
  revokedAt: string | null;
  lastRemindedAt: string | null;
  reminderCount: number;
  status: WaiverRequestStatus;
  signature: {
    id: string;
    typedName: string;
    signedForName: string | null;
    signedAt: string;
  } | null;
};

export type WaiverSignatureItem = {
  id: string;
  waiverVersionId: string;
  versionNumber: number | null;
  contentSha256: string;
  signerEmail: string;
  typedName: string;
  signedForName: string | null;
  signupId: string | null;
  requestId: string | null;
  signedAt: string;
};

export type PublishWaiverResult = {
  waiverId: string;
  versionId: string;
  versionNumber: number;
  contentSha256: string;
};

export type WaiverEmailStatus =
  | { status: "sent"; messageId: string }
  | { status: "skipped"; reason: string }
  | { status: "failed"; error: string };

export type CreatedWaiverRequest = {
  requestId: string;
  waiverId: string;
  signupId: string | null;
  recipientEmail: string;
  expiresAt: string;
  /** Contains the raw token: returned once to the admin, never logged or stored. */
  signingUrl: string;
  emailStatus: WaiverEmailStatus;
};

// ---- Public signing DTOs ----------------------------------------------------------------------

export type PublicWaiverReceipt = {
  signatureId: string;
  waiverId: string;
  waiverTitle: string;
  waiverVersionId: string;
  versionNumber: number;
  contentSha256: string;
  signerEmail: string;
  typedName: string;
  signedForName: string | null;
  signedAt: string;
};

export type PublicWaiverReadyView = {
  request: { id: string; recipientEmail: string; expiresAt: string };
  waiver: { id: string; title: string };
  version: { id: string; versionNumber: number; body: string; contentSha256: string };
};

export type PublicWaiverState =
  | { status: "not_found" }
  | { status: "revoked" }
  | { status: "expired"; expiresAt: string }
  | { status: "unavailable" }
  | { status: "already_signed"; receipt: PublicWaiverReceipt }
  | ({ status: "ready" } & PublicWaiverReadyView);

export type SignWaiverResult = { alreadySigned: boolean; receipt: PublicWaiverReceipt };

// ---- Errors -----------------------------------------------------------------------------------

export const WAIVER_ERROR_STATUS = {
  INVALID_WAIVER_REQUEST: 400,
  AUTHENTICATION_REQUIRED: 401,
  SESSION_EXPIRED: 401,
  FORBIDDEN: 403,
  NOT_AUTHORIZED: 403,
  WAIVER_NOT_FOUND: 404,
  WAIVER_VERSION_NOT_FOUND: 404,
  WAIVER_REQUEST_NOT_FOUND: 404,
  SIGNUP_NOT_FOUND: 404,
  WAIVER_SITE_NOT_FOUND: 404,
  WAIVER_ARCHIVED: 409,
  REVISION_CONFLICT: 409,
  IDEMPOTENCY_CONFLICT: 409,
  WAIVER_NOT_PUBLISHED: 409,
  WAIVER_REQUEST_MISMATCH: 409,
  WAIVER_CONTENT_HASH_MISMATCH: 409,
  WAIVER_REQUEST_REPLAYED: 409,
  WAIVER_REQUEST_REVOKED: 410,
  WAIVER_REQUEST_EXPIRED: 410,
  WAIVER_OPERATION_FAILED: 500,
} as const;

export type WaiverErrorCode = keyof typeof WAIVER_ERROR_STATUS;

const ERROR_MESSAGES: Record<WaiverErrorCode, string> = {
  INVALID_WAIVER_REQUEST: "The request is not valid.",
  AUTHENTICATION_REQUIRED: "Sign in to continue.",
  SESSION_EXPIRED: "Your session expired. Sign in again.",
  FORBIDDEN: "You do not have access to this club's waivers.",
  NOT_AUTHORIZED: "You do not have access to this club's waivers.",
  WAIVER_NOT_FOUND: "This waiver was not found.",
  WAIVER_VERSION_NOT_FOUND: "This waiver version was not found.",
  WAIVER_REQUEST_NOT_FOUND: "This waiver link was not found.",
  SIGNUP_NOT_FOUND: "This sign-up was not found.",
  WAIVER_SITE_NOT_FOUND: "This club site was not found.",
  WAIVER_ARCHIVED: "This waiver is archived.",
  REVISION_CONFLICT: "Someone else changed this waiver. Reload the page to see the latest version, then try again.",
  IDEMPOTENCY_CONFLICT: "This action could not be confirmed. Reload the page and try again.",
  WAIVER_NOT_PUBLISHED: "This waiver is not currently available.",
  WAIVER_REQUEST_MISMATCH: "This waiver link does not match the sign-up.",
  WAIVER_CONTENT_HASH_MISMATCH: "The waiver text changed. Reload the page and review it again.",
  WAIVER_REQUEST_REPLAYED: "This link was already created and cannot be shown again. Issue a new link.",
  WAIVER_REQUEST_REVOKED: "This waiver link was revoked.",
  WAIVER_REQUEST_EXPIRED: "This waiver link has expired.",
  WAIVER_OPERATION_FAILED: "The waiver action could not be completed.",
};

export class WaiverError extends Error {
  readonly code: WaiverErrorCode;
  readonly status: number;

  constructor(code: WaiverErrorCode, message = ERROR_MESSAGES[code]) {
    super(message);
    this.name = "WaiverError";
    this.code = code;
    this.status = WAIVER_ERROR_STATUS[code];
  }
}

export function failWaiver(code: WaiverErrorCode): never {
  throw new WaiverError(code);
}

const RPC_CODES: WaiverErrorCode[] = [
  "WAIVER_VERSION_NOT_FOUND",
  "WAIVER_REQUEST_NOT_FOUND",
  "WAIVER_REQUEST_REVOKED",
  "WAIVER_REQUEST_EXPIRED",
  "WAIVER_REQUEST_MISMATCH",
  "WAIVER_CONTENT_HASH_MISMATCH",
  "WAIVER_NOT_FOUND",
  "WAIVER_ARCHIVED",
  "REVISION_CONFLICT",
  "IDEMPOTENCY_CONFLICT",
  "WAIVER_NOT_PUBLISHED",
  "SIGNUP_NOT_FOUND",
  "INVALID_WAIVER_REQUEST",
  "NOT_AUTHORIZED",
  "FORBIDDEN",
];

type DatabaseErrorLike = { code?: unknown; message?: unknown } | null | undefined;

/** Maps a Postgres/PostgREST error from an M1b waiver RPC or query to a deterministic WaiverError. */
export function waiverErrorFromDatabase(error: DatabaseErrorLike): WaiverError {
  const message = typeof error?.message === "string" ? error.message : "";
  const known = RPC_CODES.find((code) => message.includes(code));
  if (known) return new WaiverError(known);
  if (error?.code === "42501") return new WaiverError("FORBIDDEN");
  if (error?.code === "22023" || error?.code === "23514") return new WaiverError("INVALID_WAIVER_REQUEST");
  return new WaiverError("WAIVER_OPERATION_FAILED");
}

/** Any thrown value (WaiverError, auth ContractError, unknown) as an HTTP error body + status. */
export function waiverErrorResponseBody(error: unknown): {
  status: number;
  body: { error: { code: string; message: string } };
} {
  if (error instanceof WaiverError) {
    return { status: error.status, body: { error: { code: error.code, message: error.message } } };
  }
  if (error instanceof ContractError) {
    // Authorization contract failures (lib/authorization.ts, lib/auth-session.ts).
    const status = error.code === "AUTHENTICATION_REQUIRED" || error.code === "SESSION_EXPIRED"
      ? 401
      : error.code === "UNKNOWN_TENANT"
        ? 404
        : 403;
    const message = status === 401
      ? ERROR_MESSAGES.AUTHENTICATION_REQUIRED
      : status === 404
        ? ERROR_MESSAGES.WAIVER_SITE_NOT_FOUND
        : ERROR_MESSAGES.FORBIDDEN;
    return { status, body: { error: { code: error.code, message } } };
  }
  return {
    status: 500,
    body: { error: { code: "WAIVER_OPERATION_FAILED", message: ERROR_MESSAGES.WAIVER_OPERATION_FAILED } },
  };
}
