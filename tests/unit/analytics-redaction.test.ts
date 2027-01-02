import { describe, expect, it } from "vitest";

import { isTokenPagePath, redactEvent, redactUrlSecrets } from "@/lib/analytics-redaction";
import { FAKE_JWT, FAKE_TOKEN } from "@/tests/helpers/fake-secrets";

// Expected values are literals.
const T = FAKE_TOKEN;

describe("isTokenPagePath", () => {
  it.each([
    "/waiver", "/waiver/abc", "/signup/status", "/signup/status/abc", "/WAIVER/abc",
    "/_clubs/alpha/waiver/abc", "/%5Fclubs/alpha/signup/status/abc", "/%5fclubs/alpha/waiver",
  ])("is true for %s", (path) => {
    expect(isTokenPagePath(path)).toBe(true);
  });

  // Ordinary pages that only have the same words further along.
  it.each([
    "/signup/waiver", "/news/waiver", "/programs/waiver", "/signup/status-update", "/waivers", "/signup/summer-camp",
    "/admin/signups/waivers", "/_clubs/waiver", "/_clubs/alpha/news/waiver", "/x/_clubs/alpha/waiver/abc", "/api/waivers/sign",
  ])("is false for %s", (path) => {
    expect(isTokenPagePath(path)).toBe(false);
  });
});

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

// An encoded space, quote, ? # or & is still part of the path the server receives.
describe("redactUrlSecrets: everything after a token route", () => {
  const encoded = ["%20", "%22", "%27", "%3F", "%3f", "%23", "%26"];
  it.each(["waiver", "signup/status"].flatMap((route) => encoded.flatMap((code) => [
    [`/${route}/${code}${T}`, `/${route}/[token]`],
    [`/${route}/x${code}${T}`, `/${route}/[token]`],
  ])))("redacts %s", (input, expected) => {
    expect(redactUrlSecrets(input)).toBe(expected);
  });

  it.each([
    [`/waiver/${T};jsessionid=1, then`, "/waiver/[token] then"],
    [`/waiver/${T}|${T}&x`, "/waiver/[token]"],
    [`"/waiver/${T}" /news`, '"/waiver/[token]" /news'],
    [`</waiver/${T}>`, "</waiver/[token]>"],
  ])("goes as far as a literal ? # space quote or angle bracket: %s", (input, expected) => {
    expect(redactUrlSecrets(input)).toBe(expected);
  });
});

describe("redactUrlSecrets: parts of a query or fragment that nothing explains", () => {
  it.each([
    ["a second pair behind a semicolon", `/x?page=1;token=${T}`, "/x?page=1;token=[token]"],
    ["a value behind a semicolon", `/x?page=1;${T}`, "/x?page=1;[token]"],
    ["a name with a slash", `/x?a/b=${T}`, "/x?[token]"],
    ["a query with no name", `/x?${T}`, "/x?[token]"],
    ["a fragment with no name", `/x#${T}`, "/x#[token]"],
    ["a part with no name among named ones", `/x?tab=matches&${T}`, "/x?tab=matches&[token]"],
    ["a token used as a name", `/x?${T}=1`, "/x?[token]"],
    ["a query standing alone", `?${T}`, "?[token]"],
    ["a fragment standing alone", `#${T}`, "#[token]"],
    ["an address with no path", `https://club.example.test?${T}`, "https://club.example.test?[token]"],
    ["a relative address with no slash", `page?${T}`, "page?[token]"],
    ["a short code", "/x#482913", "/x#[token]"],
    ["a short word in a query", "/x?hunter", "/x?[token]"],
    ["a routed fragment", `/x#/reset/${T}`, "/x#[token]"],
    ["a JWT with no name", `/x#${FAKE_JWT}`, "/x#[token]"],
  ])("%s", (_label, input, expected) => {
    expect(redactUrlSecrets(input)).toBe(expected);
  });

  it.each(["/x#top", "/club#cinematic-main", "/admin?tab=matches#top", "Are you sure?", "Saved? Yes", "a ?? b"])(
    "keeps the plain anchor or ordinary text in %j",
    (input) => {
      expect(redactUrlSecrets(input)).toBe(input);
    },
  );
});

// Autocapture's only account of what was clicked. It is not a URL, though it has semicolons and equals signs.
describe("redactUrlSecrets: an elements chain", () => {
  it("is left as it is", () => {
    const chain = 'button:nth-child="2"nth-of-type="1";div:nth-child="1"nth-of-type="1";body:nth-child="2"';
    expect(redactUrlSecrets(chain)).toBe(chain);
  });
});

describe("redactUrlSecrets: a reviewed parameter carrying something token-like", () => {
  it.each([
    ["a token", `/x?tab=${T}`, "/x?tab=[token]"],
    ["a token among other words", `/x?utm_content=ref-${T}-b`, "/x?utm_content=[token]"],
    ["a JWT", `/x?utm_source=${FAKE_JWT}`, "/x?utm_source=[token]"],
    ["a query standing alone", `?view=${T}`, "?view=[token]"],
    ["a fragment", `/x#mode=${T}`, "/x#mode=[token]"],
    ["pairs with no leading ? or #", `page=2&tab=${T}`, "page=2&tab=[token]"],
    ["text that is not an address", `retry?mode=${T}`, "retry?mode=[token]"],
  ])("%s", (_label, input, expected) => {
    expect(redactUrlSecrets(input)).toBe(expected);
  });
});

describe("redactUrlSecrets: time", () => {
  it.each(["eyJ", "eyJ.", "-eyJ", "?a=b", "#", "a".repeat(42) + ".", "/x?"])(
    "checks a long run of %j in one pass",
    (chunk) => {
      const input = chunk.repeat(Math.ceil(120_000 / chunk.length));
      const started = performance.now();
      redactUrlSecrets(input);
      expect(performance.now() - started).toBeLessThan(750);
    },
  );

  it("still removes a JWT glued to the text before it", () => {
    expect(redactUrlSecrets(`sb-auth-${FAKE_JWT};`)).toBe("sb-auth-[token];");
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
    "/admin/signups/responses?formId=33333333-3333-4333-8333-333333333333",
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
    expect(redactUrlSecrets(`session ${FAKE_JWT} expired`)).toBe("session [token] expired");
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

describe("redactUrlSecrets: campaign links keep their page", () => {
  it.each([
    ["encoded ampersand", "https://club.example.test/?utm_source=ig&utm_campaign=Boys+%26+Girls", "https://club.example.test/?utm_source=ig&utm_campaign=[token]"],
    ["encoded hash", "/programs?utm_campaign=%231+camp", "/programs?utm_campaign=[token]"],
    ["encoded semicolon", "/programs?utm_campaign=camp%3B+u12", "/programs?utm_campaign=[token]"],
    ["encoded link with a query", "/?utm_content=https%3A%2F%2Fclub.example.test%2Fa%3Fkey%3Dvalue&utm_source=ig", "/?utm_content=[token]&utm_source=ig"],
    ["long readable slug", "/?utm_campaign=2027_spring_tryouts_u13_u14_boys_girls_instagram_story", "/?utm_campaign=2027_spring_tryouts_u13_u14_boys_girls_instagram_story"],
    ["token under a reviewed name", `/?utm_campaign=${T}`, "/?utm_campaign=[token]"],
    ["long unbroken lower-case value", `/?v=${"ab12".repeat(16)}`, "/?v=[token]"],
  ])("%s", (_label, input, expected) => {
    expect(redactUrlSecrets(input)).toBe(expected);
  });

  it.each([`/waiver/'${T}`, `/signup/status/x'${T}`, `/_clubs/alpha/waiver/'${T}'`])("redacts a token after an apostrophe: %s", (input) => {
    expect(redactUrlSecrets(input)).not.toContain(T);
  });
});
