import { describe, expect, it } from "vitest";

import { copyFeedbackFor, isPublicFormLinkLive, publicSignupFormPath, publicSignupFormUrl } from "../public-form-link";

describe("public sign-up form link", () => {
  it("builds the relative public path", () => {
    expect(publicSignupFormPath("fall-camp")).toBe("/signup/fall-camp");
  });

  it("builds the absolute URL and never doubles the slash", () => {
    expect(publicSignupFormUrl("https://alpha.example.test", "fall-camp")).toBe("https://alpha.example.test/signup/fall-camp");
    expect(publicSignupFormUrl("https://alpha.example.test/", "fall-camp")).toBe("https://alpha.example.test/signup/fall-camp");
    expect(publicSignupFormUrl("https://alpha.example.test//", "fall-camp")).not.toContain("//signup");
  });

  it("keeps a staging localhost origin with its port", () => {
    expect(publicSignupFormUrl("http://alpha.localhost:3000", "fall-camp")).toBe("http://alpha.localhost:3000/signup/fall-camp");
  });

  it("is live only for open, non-archived forms", () => {
    expect(isPublicFormLinkLive({ status: "open", archived: false })).toBe(true);
    expect(isPublicFormLinkLive({ status: "draft", archived: false })).toBe(false);
    expect(isPublicFormLinkLive({ status: "closed", archived: false })).toBe(false);
    expect(isPublicFormLinkLive({ status: "open", archived: true })).toBe(false);
    expect(isPublicFormLinkLive({ status: "closed", archived: true })).toBe(false);
  });

  it("derives copy feedback only for the URL the result belongs to", () => {
    const url = "https://alpha.example.test/signup/fall-camp";
    const other = "https://alpha.example.test/signup/spring-camp";
    expect(copyFeedbackFor(null, url)).toBe("idle");
    expect(copyFeedbackFor({ status: "copied", url }, url)).toBe("copied");
    expect(copyFeedbackFor({ status: "failed", url }, url)).toBe("failed");
    expect(copyFeedbackFor({ status: "copied", url }, other)).toBe("idle");
    expect(copyFeedbackFor({ status: "failed", url }, other)).toBe("idle");
  });
});
