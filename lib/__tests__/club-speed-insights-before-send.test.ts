import { describe, expect, it } from "vitest";
import { stripSpeedInsightsUrl } from "@/lib/club-speed-insights";
import { FAKE_TOKEN } from "@/tests/helpers/fake-secrets";

const event = (url: string) => ({ type: "vital" as const, url });
const strip = (url: string) => stripSpeedInsightsUrl(event(url))?.url;

describe("stripSpeedInsightsUrl", () => {
  it("strips a registration ?token= and keeps the path", () => {
    expect(strip("https://club.example/register/status?token=secret-123")).toBe("https://club.example/register/status");
  });

  it("strips ?checkout= and keeps the path", () => {
    expect(strip("https://club.example/shop?checkout=success&session_id=cs_test_1")).toBe("https://club.example/shop");
  });

  it("strips utm params and keeps the path", () => {
    expect(strip("https://club.example/programs?utm_source=newsletter&utm_medium=email&utm_campaign=fall"))
      .toBe("https://club.example/programs");
  });

  it("strips the hash", () => {
    expect(strip("https://club.example/about#coaches")).toBe("https://club.example/about");
  });

  it("strips a token and a hash together and keeps the path", () => {
    expect(strip("https://club.example/register/status?token=secret-123#details")).toBe("https://club.example/register/status");
    expect(strip("https://club.example/register/status#details?token=secret-123")).toBe("https://club.example/register/status");
  });

  it("keeps origin and path for absolute URLs", () => {
    expect(strip("http://rose-city.localhost:3000/teams/u12?x=1")).toBe("http://rose-city.localhost:3000/teams/u12");
  });

  it("keeps the path for relative URLs", () => {
    expect(strip("/register/status?token=secret-123#top")).toBe("/register/status");
  });

  it("leaves a URL with no query or hash unchanged", () => {
    expect(strip("https://club.example/contact")).toBe("https://club.example/contact");
    expect(strip("/contact")).toBe("/contact");
  });

  it("keeps the other event fields", () => {
    expect(stripSpeedInsightsUrl(event("/a?b=c"))).toEqual({ type: "vital", url: "/a" });
  });
});

// Fake token in the real shape.
const TOKEN = FAKE_TOKEN;

describe("stripSpeedInsightsUrl: token pages", () => {
  it.each([
    [`https://club.example.test/signup/status/${TOKEN}?checkout=success`, "https://club.example.test/signup/status/[token]"],
    [`https://club.example.test/waiver/${TOKEN}#sign`, "https://club.example.test/waiver/[token]"],
    [`/_clubs/alpha/waiver/${TOKEN}`, "/_clubs/alpha/waiver/[token]"],
    [`https://club.example.test/waiver%2F${TOKEN}`, "https://club.example.test/waiver%2F[token]"],
  ])("removes the token from the path of %s", (input, expected) => {
    expect(strip(input)).toBe(expected);
  });

  it("removes the token from the route, which is the raw path when Next cannot name it", () => {
    expect(stripSpeedInsightsUrl({ ...event(`/waiver/${TOKEN}`), route: `/waiver/${TOKEN}/extra` }))
      .toEqual({ type: "vital", url: "/waiver/[token]", route: "/waiver/[token]/[token]" });
    expect(stripSpeedInsightsUrl({ ...event("/news/a-story"), route: "/news/[articleSlug]" }))
      .toEqual({ type: "vital", url: "/news/a-story", route: "/news/[articleSlug]" });
  });

  it("drops an event it cannot read", () => {
    expect(stripSpeedInsightsUrl({ type: "vital", url: undefined as unknown as string })).toBeNull();
  });
});
