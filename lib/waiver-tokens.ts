import { createHash, randomBytes } from "node:crypto";

const WAIVER_TOKEN_BYTES = 32;
const WAIVER_TOKEN_PATTERN = /^[A-Za-z0-9_-]{32,128}$/;

function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

/** A fresh 256-bit URL-safe token (43 base64url chars). Only its hash is ever stored. */
export function generateWaiverToken(): string {
  return randomBytes(WAIVER_TOKEN_BYTES).toString("base64url");
}

export function isValidWaiverTokenFormat(token: string): boolean {
  return typeof token === "string" && WAIVER_TOKEN_PATTERN.test(token);
}

/** Lowercase hex SHA-256 of the raw token, the value stored in waiver_requests.token_hash. */
export function hashWaiverToken(rawToken: string): string {
  return sha256Hex(rawToken);
}

/** Matches Postgres encode(sha256(convert_to(body, 'UTF8')), 'hex'). */
export function hashWaiverContent(body: string): string {
  return sha256Hex(body);
}

/** Salted digest for audit metadata, so a raw IP or user agent is never stored. */
export function hashAuditValue(
  value: string | null | undefined,
  salt: string,
): string | null {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  return sha256Hex(`${salt}:${trimmed}`);
}
