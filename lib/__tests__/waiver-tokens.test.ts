import { describe, expect, it } from "vitest";
import {
  generateWaiverToken,
  hashAuditValue,
  hashWaiverContent,
  hashWaiverToken,
  isValidWaiverTokenFormat,
} from "@/lib/waiver-tokens";

const HEX_64 = /^[0-9a-f]{64}$/;

describe("waiver tokens", () => {
  it("generates 256-bit base64url tokens that pass the format check", () => {
    const tokens = new Set(Array.from({ length: 200 }, () => generateWaiverToken()));
    expect(tokens.size).toBe(200);
    for (const token of tokens) {
      expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(Buffer.from(token, "base64url")).toHaveLength(32);
      expect(isValidWaiverTokenFormat(token)).toBe(true);
    }
  });

  it.each([
    ["", false],
    ["short", false],
    ["a".repeat(31), false],
    ["a".repeat(32), true],
    ["a".repeat(128), true],
    ["a".repeat(129), false],
    [`${"a".repeat(40)}/..`, false],
    [`${"a".repeat(40)}=`, false],
    [`${"a".repeat(40)} `, false],
  ])("format check %j -> %s", (token, valid) => {
    expect(isValidWaiverTokenFormat(token)).toBe(valid);
  });

  it("hashes tokens deterministically to lowercase hex and never returns the token", () => {
    const token = generateWaiverToken();
    const hash = hashWaiverToken(token);
    expect(hash).toMatch(HEX_64);
    expect(hashWaiverToken(token)).toBe(hash);
    expect(hashWaiverToken(generateWaiverToken())).not.toBe(hash);
    expect(hash).not.toContain(token);
  });
});

describe("hashWaiverContent matches Postgres sha256(convert_to(body, 'UTF8'))", () => {
  it.each([
    ["", "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"],
    ["abc", "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"],
    ["Café ⚽ — 契約", "7f0152b50e45ec97f13a36a1625a617d80a24811c6464acff019f2f44c296953"],
  ])("%j", (body, digest) => {
    expect(hashWaiverContent(body)).toBe(digest);
  });

  it("is sensitive to whitespace and line endings", () => {
    expect(hashWaiverContent("I agree.\n")).not.toBe(hashWaiverContent("I agree."));
    expect(hashWaiverContent("a\r\nb")).not.toBe(hashWaiverContent("a\nb"));
  });
});

describe("hashAuditValue", () => {
  it("returns null for missing or blank values", () => {
    expect(hashAuditValue(null, "salt")).toBeNull();
    expect(hashAuditValue(undefined, "salt")).toBeNull();
    expect(hashAuditValue("   ", "salt")).toBeNull();
  });

  it("salts, trims, and never returns the raw value", () => {
    const ip = "203.0.113.7";
    const hash = hashAuditValue(ip, "salt-a");
    expect(hash).toMatch(HEX_64);
    expect(hash).not.toContain(ip);
    expect(hashAuditValue(` ${ip} `, "salt-a")).toBe(hash);
    expect(hashAuditValue(ip, "salt-b")).not.toBe(hash);
    expect(hash).toBe(hashWaiverContent(`salt-a:${ip}`));
  });
});
