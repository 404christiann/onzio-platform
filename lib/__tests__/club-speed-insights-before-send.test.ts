import { describe, expect, it } from "vitest";
import { stripSpeedInsightsUrl } from "@/lib/club-speed-insights";

const event = (url: string) => ({ type: "vital" as const, url });
const strip = (url: string) => stripSpeedInsightsUrl(event(url)).url;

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
