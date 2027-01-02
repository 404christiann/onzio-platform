import { describe, expect, it } from "vitest";

import { redactWebAnalyticsEvent } from "@/lib/web-analytics";
import { FAKE_TOKEN } from "@/tests/helpers/fake-secrets";

// Fake token in the real shape.
const TOKEN = FAKE_TOKEN;
const send = (url: string) => redactWebAnalyticsEvent({ type: "pageview" as const, url })?.url;

describe("redactWebAnalyticsEvent", () => {
  it("removes tokens and fragments from a page view", () => {
    expect(send(`https://club.example.test/signup/status/${TOKEN}?checkout=success#top`))
      .toBe("https://club.example.test/signup/status/[token]?checkout=success");
    expect(send(`https://club.example.test/waiver/${TOKEN}`)).toBe("https://club.example.test/waiver/[token]");
  });

  it("removes typed values from an admin address and keeps campaign attribution", () => {
    expect(send("https://club.example.test/admin/signups/responses?q=Sam+Example"))
      .toBe("https://club.example.test/admin/signups/responses?q=[token]");
    expect(send("https://club.example.test/?utm_source=flyer&utm_campaign=spring"))
      .toBe("https://club.example.test/?utm_source=flyer&utm_campaign=spring");
  });

  it("keeps the other fields and drops an event it cannot read", () => {
    expect(redactWebAnalyticsEvent({ type: "event", url: "/a" })).toEqual({ type: "event", url: "/a" });
    expect(redactWebAnalyticsEvent({ type: "event", url: null as unknown as string })).toBeNull();
  });
});
