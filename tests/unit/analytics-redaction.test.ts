import { describe, expect, it } from "vitest";

import { redactEvent, redactUrlSecrets } from "@/lib/analytics-redaction";

// Fake token in the real shape (43 base64url characters). Expected values are literals.
const T = "Abc123_def456-ghi789Jkl012mno345pqr678stu90";

describe("redactUrlSecrets: token pages", () => {
  it.each([
    ["absolute", `https://club.example.test/signup/status/${T}`, "https://club.example.test/signup/status/[token]"],
    ["relative", `/waiver/${T}`, "/waiver/[token]"],
    ["no leading slash", `waiver/${T}`, "waiver/[token]"],
    ["protocol relative", `//club.example.test/waiver/${T}`, "//club.example.test/waiver/[token]"],
    ["rewritten", `/_clubs/alpha/signup/status/${T}`, "/_clubs/alpha/signup/status/[token]"],
    ["encoded folder", `/%5Fclubs/alpha/waiver/${T}`, "/%5Fclubs/alpha/waiver/[token]"],
    ["trailing slash", `/waiver/${T}/`, "/waiver/[token]/"],
    ["extra segments", `/signup/status/${T}/print`, "/signup/status/[token]/[token]"],
    ["short or malformed token", "/waiver/nope", "/waiver/[token]"],
    ["upper case", `/WAIVER/${T}`, "/WAIVER/[token]"],
    ["query and fragment", `/signup/status/${T}?checkout=success#top`, "/signup/status/[token]?checkout=success#top"],
    ["inside a sentence", `Failed to fetch https://club.example.test/waiver/${T} twice`, "Failed to fetch https://club.example.test/waiver/[token] twice"],
    ["inside quotes", `<a href="/waiver/${T}">`, '<a href="/waiver/[token]">'],
  ])("%s", (_label, input, expected) => {
    expect(redactUrlSecrets(input)).toBe(expected);
  });

  it.each([
    "https://club.example.test/",
    "/signup/summer-camp",
    "/admin/signups/waivers",
    "/api/waivers/sign",
    "/%5Fclubs/[slug]/waiver/[token]",
    "Edit homepage",
    "",
  ])("leaves %j alone", (input) => {
    expect(redactUrlSecrets(input)).toBe(input);
  });
});

describe("redactUrlSecrets: query strings and fragments", () => {
  it.each([
    ["auth callback", "/admin/auth/callback?code=abc123&next=%2Fadmin", "/admin/auth/callback?code=[token]&next=[token]"],
    ["email link", "/admin/auth/callback?token_hash=h4sh&type=magiclink", "/admin/auth/callback?token_hash=[token]&type=[token]"],
    ["auth fragment", "/admin#access_token=aaa&refresh_token=bbb", "/admin#access_token=[token]&refresh_token=[token]"],
    ["signed storage url", "https://db.example.test/object/upload/sign/a.png?token=aaa.bbb", "https://db.example.test/object/upload/sign/a.png?token=[token]"],
    ["sign-up search by name", "/admin/signups/responses?q=Sam+Example&page=2", "/admin/signups/responses?q=[token]&page=2"],
    ["a parameter nobody has reviewed", "/admin/x?guardianName=Sam", "/admin/x?guardianName=[token]"],
    ["html-escaped ampersand", "/x?page=1&amp;token=aaa", "/x?page=1&amp;token=[token]"],
  ])("%s", (_label, input, expected) => {
    expect(redactUrlSecrets(input)).toBe(expected);
  });

  it.each([
    "/admin/payments?checkout=success",
    "/admin/signups/responses?page=3&pageSize=50&paymentStatus=paid",
    "https://club.example.test/?utm_source=flyer&utm_medium=qr&utm_campaign=spring",
    "/admin?tab=matches",
  ])("keeps reviewed parameters in %j", (input) => {
    expect(redactUrlSecrets(input)).toBe(input);
  });
});

describe("redactUrlSecrets: nested and encoded URLs", () => {
  it.each([
    ["URL inside a query parameter", `/admin/login?redirect=${encodeURIComponent(`https://club.example.test/waiver/${T}`)}`],
    ["doubly nested", `/a?redirect=${encodeURIComponent(`/b?next=${encodeURIComponent(`/signup/status/${T}`)}`)}`],
    ["encoded path", `https%3A%2F%2Fclub.example.test%2Fsignup%2Fstatus%2F${T}`],
    ["twice-encoded path", `https%253A%252F%252Fclub.example.test%252Fwaiver%252F${T}`],
    ["encoded route letters", `/%77aiver/${T}`],
    ["hidden in a reviewed parameter", `/?utm_source=${encodeURIComponent(`/waiver/${T}`)}`],
    ["query encoded into a path", `/x%3Ftoken%3D${T}`],
    ["backslashes", `https://club.example.test\\waiver\\${T}`],
  ])("never lets the secret through: %s", (_label, input) => {
    const out = redactUrlSecrets(input);
    expect(out).not.toContain(T);
    expect(out).toContain("[token]");
  });
});

describe("redactUrlSecrets: other secrets", () => {
  it("removes a bare JWT", () => {
    expect(redactUrlSecrets("session eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ4In0.c2lnbmF0dXJl expired")).toBe("session [token] expired");
  });

  it("removes the address from mailto and tel links", () => {
    expect(redactUrlSecrets("mailto:parent@example.test")).toBe("mailto:[token]");
    expect(redactUrlSecrets('<a href="tel:+15550100">')).toBe('<a href="tel:[token]">');
  });
});

describe("redactUrlSecrets: fails closed", () => {
  it.each([
    "%E0%A4%A",
    "%",
    "/waiver/%zz",
    `/signup/status/${T}%`,
    "?".repeat(5000),
    `/waiver/${"a".repeat(200_000)}`,
  ])("never throws on malformed input %#", (input) => {
    expect(() => redactUrlSecrets(input)).not.toThrow();
    expect(redactUrlSecrets(input)).not.toContain(T);
  });

  it("returns the placeholder for something that is not a string", () => {
    expect(redactUrlSecrets(undefined as unknown as string)).toBe("[token]");
    expect(redactUrlSecrets({ toString: () => `/waiver/${T}` } as unknown as string)).toBe("[token]");
  });
});

describe("redactEvent", () => {
  const url = `https://club.example.test/waiver/${T}`;
  const clean = "https://club.example.test/waiver/[token]";

  it("redacts every string in an event, however deep, including object keys", () => {
    const event = {
      event: "$autocapture",
      properties: {
        $current_url: url,
        $pathname: `/waiver/${T}`,
        $referrer: url,
        $initial_referrer: url,
        $session_entry_url: url,
        $elements: [{ tag_name: "a", attr__href: `/waiver/${T}` }],
        $heatmap_data: { [url]: [{ x: 1, y: 2, type: "click" }] },
        $performance_entries: [[{ name: url }]],
      },
      $set: { latest: url },
      $set_once: { $initial_current_url: url },
    };

    expect(redactEvent(event)).toEqual({
      event: "$autocapture",
      properties: {
        $current_url: clean,
        $pathname: "/waiver/[token]",
        $referrer: clean,
        $initial_referrer: clean,
        $session_entry_url: clean,
        $elements: [{ tag_name: "a", attr__href: "/waiver/[token]" }],
        $heatmap_data: { [clean]: [{ x: 1, y: 2, type: "click" }] },
        $performance_entries: [[{ name: clean }]],
      },
      $set: { latest: clean },
      $set_once: { $initial_current_url: clean },
    });
    expect(event.properties.$current_url).toBe(url);
  });

  it("returns the same object when there is nothing to remove", () => {
    const event = { event: "$snapshot", timestamp: new Date(0), properties: { n: 1, ok: true, none: null } };
    expect(redactEvent(event)).toBe(event);
  });

  it("keeps dates and redacts URL objects, which serialize as text", () => {
    const at = new Date(0);
    const out = redactEvent({ at, href: new URL(url) }) as unknown as { at: Date; href: string };
    expect(out.at).toBe(at);
    expect(out.href).toBe(clean);
  });

  it("does not rewrite compressed replay data, which was masked before it was compressed", () => {
    // gzip bytes held as a latin1 string; by chance they can look like a query string.
    const compressed = "\u001f\u008b\u0008\u0000?a=b&token=zzz";
    const event = { event: "$snapshot", properties: { $snapshot_data: [{ type: 2, data: compressed }] } };
    expect(redactEvent(event)).toBe(event);
  });

  it("throws rather than return anything it could not check", () => {
    const loop: Record<string, unknown> = { url };
    loop.self = loop;
    expect(() => redactEvent(loop)).toThrow();
  });
});
