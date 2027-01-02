import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  generateSignupStatusToken,
  hashSignupStatusToken,
  isValidSignupStatusTokenFormat,
} from "@/lib/signups/public-tokens";

describe("signup status tokens", () => {
  it("generates unique 256-bit base64url tokens that pass the format check", () => {
    const tokens = new Set(Array.from({ length: 50 }, () => generateSignupStatusToken()));
    expect(tokens.size).toBe(50);
    for (const token of tokens) {
      expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(Buffer.from(token, "base64url")).toHaveLength(32);
      expect(isValidSignupStatusTokenFormat(token)).toBe(true);
    }
  });

  it("accepts 32..128 URL-safe characters only", () => {
    expect(isValidSignupStatusTokenFormat("a".repeat(32))).toBe(true);
    expect(isValidSignupStatusTokenFormat("a_b-".repeat(32))).toBe(true);
    for (const value of [
      "a".repeat(31),
      "a".repeat(129),
      `${"a".repeat(40)}=`,
      `${"a".repeat(40)}/`,
      "../../admin/../../../../../../../",
      "",
      null,
      undefined,
      42,
    ]) {
      expect(isValidSignupStatusTokenFormat(value), String(value)).toBe(false);
    }
  });

  it("hashes to the 64-char lowercase hex SHA-256 the database stores", () => {
    const token = "Z".repeat(43);
    const hash = hashSignupStatusToken(token);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hash).toBe(createHash("sha256").update(token, "utf8").digest("hex"));
    expect(hashSignupStatusToken(token)).toBe(hash);
    expect(hashSignupStatusToken(`${token}a`)).not.toBe(hash);
  });
});
