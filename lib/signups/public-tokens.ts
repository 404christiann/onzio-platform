import { createHash, randomBytes } from "node:crypto";

const SIGNUP_STATUS_TOKEN_BYTES = 32;
const SIGNUP_STATUS_TOKEN_PATTERN = /^[A-Za-z0-9_-]{32,128}$/;

/** A fresh 256-bit URL-safe status token (43 base64url chars). Only its hash is ever stored. */
export function generateSignupStatusToken(): string {
  return randomBytes(SIGNUP_STATUS_TOKEN_BYTES).toString("base64url");
}

export function isValidSignupStatusTokenFormat(token: unknown): token is string {
  return typeof token === "string" && SIGNUP_STATUS_TOKEN_PATTERN.test(token);
}

/** Lowercase hex SHA-256 of the raw token, the value stored in onzio.signups.status_token_hash. */
export function hashSignupStatusToken(rawToken: string): string {
  return createHash("sha256").update(rawToken, "utf8").digest("hex");
}
