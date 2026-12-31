import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SignupPublicError } from "@/lib/signups/public-contracts";

const mocks = vi.hoisted(() => ({ submitPublicSignup: vi.fn(), startPublicSignupCheckout: vi.fn() }));

vi.mock("@/lib/signup-public-service", () => ({
  submitPublicSignup: mocks.submitPublicSignup,
  startPublicSignupCheckout: mocks.startPublicSignupCheckout,
}));

import { POST as startCheckout } from "@/app/api/signups/checkout/route";
import { POST as submitSignup } from "@/app/api/signups/submit/route";
import { isPublicTenantPath } from "@/lib/public-tenant-paths";
import { ROBOTS_INDEX, ROBOTS_NOINDEX, robotsDirective } from "@/lib/robots";
import { requiresTenantFallback } from "@/middleware";

const CLUB = "11111111-1111-4111-8111-111111111111";
const OTHER_CLUB = "22222222-2222-4222-8222-222222222222";
const SIGNUP = "77777777-7777-4777-8777-777777777777";
const TOKEN = "S".repeat(43);

const BODY = {
  formSlug: "spring-camp",
  submissionId: "99999999-9999-4999-8999-999999999999",
  participantType: "adult",
  contactEmail: "parent@example.com",
  answers: { full_name: "Pat Example" },
  priceOptionId: null,
  paymentMethodId: null,
  inlineWaivers: [],
};

function post(payload: unknown, host = "alpha-onzio.vercel.app") {
  return submitSignup(new Request(`https://${host}/api/signups/submit`, {
    method: "POST",
    headers: { host, "content-type": "application/json" },
    body: typeof payload === "string" ? payload : JSON.stringify(payload),
  }));
}

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

describe("POST /api/signups/submit", () => {
  it("returns 201 for a new signup with the host-resolved club and no-store", async () => {
    const body = {
      signupId: SIGNUP,
      alreadyExisted: false,
      spotStatus: "confirmed",
      statusUrl: `/signup/status/${TOKEN}`,
      paymentAction: { kind: "none" },
    };
    mocks.submitPublicSignup.mockResolvedValue({ httpStatus: 201, body });
    const response = await post(BODY);
    expect(response.status).toBe(201);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual(body);
    expect(mocks.submitPublicSignup).toHaveBeenCalledWith({
      clubId: CLUB,
      clubName: "Alpha FC",
      publicBaseUrl: "https://alpha-onzio.vercel.app",
      request: BODY,
    });
  });

  it("returns 200 for an idempotent replay", async () => {
    mocks.submitPublicSignup.mockResolvedValue({
      httpStatus: 200,
      body: { signupId: SIGNUP, alreadyExisted: true, spotStatus: "pending_payment", statusUrl: null, paymentAction: { kind: "none" } },
    });
    const response = await post(BODY);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toMatchObject({ alreadyExisted: true, statusUrl: null });
  });

  it.each([
    ["client clubId", { ...BODY, clubId: OTHER_CLUB }],
    ["client clubSlug", { ...BODY, clubSlug: "bravo" }],
    ["client club_id", { ...BODY, club_id: OTHER_CLUB }],
    ["missing submissionId", { ...BODY, submissionId: undefined }],
    ["malformed form slug", { ...BODY, formSlug: "../admin" }],
    ["bad email", { ...BODY, contactEmail: "nope" }],
    ["not JSON", "{"],
    ["null body", null],
  ])("rejects %s with 400 and no-store", async (_label, payload) => {
    const response = await post(payload);
    expect(response.status).toBe(400);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toMatchObject({ error: { code: "INVALID_SIGNUP_REQUEST" } });
    expect(mocks.submitPublicSignup).not.toHaveBeenCalled();
  });

  it("resolves the club from the host only and rejects unknown or non-public clubs with 404", async () => {
    for (const host of ["unknown.example", "bravo-onzio.vercel.app"]) {
      const response = await post(BODY, host);
      expect(response.status).toBe(404);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(await response.json()).toMatchObject({ error: { code: "SIGNUP_SITE_NOT_FOUND" } });
    }
    expect(mocks.submitPublicSignup).not.toHaveBeenCalled();
  });

  it.each([
    ["FORM_NOT_FOUND", 404],
    ["FORM_NOT_OPEN", 409],
    ["FORM_FULL", 409],
    ["SUBMISSION_CONFLICT", 409],
    ["WAIVER_VERSION_CHANGED", 409],
    ["WAIVER_VERSION_NOT_FOUND", 409],
    ["INVALID_PARTICIPANT_TYPE", 400],
    ["UNEXPECTED_PRICE_OPTION", 400],
    ["INLINE_WAIVER_NOT_ATTACHED", 400],
  ] as const)("maps %s to %i", async (code, status) => {
    mocks.submitPublicSignup.mockRejectedValue(new SignupPublicError(code));
    const response = await post(BODY);
    expect(response.status).toBe(status);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toMatchObject({ error: { code, message: expect.any(String) } });
  });

  it("returns field errors with a 400", async () => {
    mocks.submitPublicSignup.mockRejectedValue(
      new SignupPublicError("INVALID_SIGNUP_ANSWERS", { fieldErrors: { full_name: "Full name is required." } }),
    );
    const response = await post(BODY);
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: { code: "INVALID_SIGNUP_ANSWERS", message: expect.any(String), fieldErrors: { full_name: "Full name is required." } },
    });
  });

  it("returns a generic 500 that does not echo the failure", async () => {
    mocks.submitPublicSignup.mockRejectedValue(new Error(`leaked ${TOKEN}`));
    const response = await post(BODY);
    expect(response.status).toBe(500);
    const text = await response.text();
    expect(text).toContain("SIGNUP_OPERATION_FAILED");
    expect(text).not.toContain(TOKEN);
  });
});

describe("POST /api/signups/checkout", () => {
  const pay = (payload: unknown, host = "alpha-onzio.vercel.app") =>
    startCheckout(new Request(`https://${host}/api/signups/checkout`, {
      method: "POST",
      headers: { host, "content-type": "application/json" },
      body: typeof payload === "string" ? payload : JSON.stringify(payload),
    }));

  // The status page sends Referrer-Policy: no-referrer, under which a non-CORS POST carries Origin: null.
  it("accepts checkout and submit with Origin: null and no Referer", async () => {
    mocks.startPublicSignupCheckout.mockResolvedValue({ kind: "redirect", checkoutUrl: "https://checkout.example/session/new" });
    mocks.submitPublicSignup.mockResolvedValue({ httpStatus: 201, body: { signupId: SIGNUP } });
    const bare = (path: string, payload: unknown) =>
      new Request(`https://alpha-onzio.vercel.app${path}`, {
        method: "POST",
        headers: { host: "alpha-onzio.vercel.app", origin: "null", "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
    const checkout = bare("/api/signups/checkout", { statusToken: TOKEN });
    expect(checkout.headers.get("origin")).toBe("null");
    expect((await startCheckout(checkout)).status).toBe(200);
    expect((await submitSignup(bare("/api/signups/submit", BODY))).status).toBe(201);
  });

  it("starts checkout for the token within the host's club, never cached", async () => {
    const body = { kind: "redirect", checkoutUrl: "https://checkout.example/session/new" };
    mocks.startPublicSignupCheckout.mockResolvedValue(body);
    const response = await pay({ statusToken: TOKEN });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual(body);
    expect(mocks.startPublicSignupCheckout).toHaveBeenCalledWith({
      clubId: CLUB,
      publicBaseUrl: "https://alpha-onzio.vercel.app",
      rawToken: TOKEN,
    });
  });

  it.each([
    ["no token", {}],
    ["a client amount", { statusToken: TOKEN, amountCents: 1 }],
    ["a client club", { statusToken: TOKEN, clubId: OTHER_CLUB }],
    ["an oversized token", { statusToken: "a".repeat(129) }],
    ["not JSON", "{"],
  ])("rejects %s with 400", async (_label, payload) => {
    mocks.startPublicSignupCheckout.mockClear();
    const response = await pay(payload);
    expect(response.status).toBe(400);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(mocks.startPublicSignupCheckout).not.toHaveBeenCalled();
  });

  it("answers 404 for an unknown or closed club site", async () => {
    for (const host of ["unknown.example", "bravo-onzio.vercel.app"]) {
      expect((await pay({ statusToken: TOKEN }, host)).status).toBe(404);
    }
  });

  it.each([
    ["SIGNUP_NOT_FOUND", 404],
    ["PAYMENT_NOT_DUE", 409],
    ["FORM_FULL", 409],
    ["CHECKOUT_UNAVAILABLE", 503],
  ] as const)("maps %s to %i", async (code, status) => {
    mocks.startPublicSignupCheckout.mockRejectedValue(new SignupPublicError(code));
    const response = await pay({ statusToken: TOKEN });
    expect(response.status).toBe(status);
    expect(await response.json()).toMatchObject({ error: { code, message: expect.any(String) } });
  });

  it("never echoes the token in a failure", async () => {
    mocks.startPublicSignupCheckout.mockRejectedValue(new Error(`leaked ${TOKEN}`));
    const response = await pay({ statusToken: TOKEN });
    expect(response.status).toBe(500);
    expect(await response.text()).not.toContain(TOKEN);
  });
});

describe("public sign-up path wiring", () => {
  it("matches /signup/<slug> and /signup/status/<token> only when well formed", () => {
    expect(isPublicTenantPath("/signup/spring-camp")).toBe(true);
    expect(isPublicTenantPath("/signup/u12")).toBe(true);
    expect(isPublicTenantPath(`/signup/status/${TOKEN}`)).toBe(true);
    for (const path of [
      "/signup",
      "/signup/",
      "/signup/Spring-Camp",
      "/signup/spring--camp",
      "/signup/-camp",
      "/signup/spring-camp/extra",
      "/signup/../admin",
      "/signup/status/short",
      `/signup/status/${TOKEN}/extra`,
      `/signup/status/${"a".repeat(129)}`,
      `/signups/status/${TOKEN}`,
    ]) {
      expect(isPublicTenantPath(path), path).toBe(false);
    }
  });

  it("never indexes the sign-up form or status pages", () => {
    const live = {
      vercelEnv: "production",
      host: "alpha.example",
      publicAccess: "live",
      isPrimaryDomain: true,
    } as const;
    expect(robotsDirective({ ...live, path: "/" })).toBe(ROBOTS_INDEX);
    expect(robotsDirective({ ...live, path: "/signup/spring-camp" })).toBe(ROBOTS_NOINDEX);
    expect(robotsDirective({ ...live, path: `/signup/status/${TOKEN}` })).toBe(ROBOTS_NOINDEX);
  });

  it("holds the public sign-up APIs with the site and keeps them off the tenant fallback", () => {
    expect(requiresTenantFallback("/api/signups/submit")).toBe(false);
    expect(requiresTenantFallback("/api/signups/checkout")).toBe(false);
    const source = readFileSync(resolve(process.cwd(), "middleware.ts"), "utf8");
    expect(source).toContain('(pathname === "/api/signups/submit" && method === "POST")');
    expect(source).toContain('(pathname === "/api/signups/checkout" && method === "POST")');
  });

  it("keeps both pages dynamic and never sets robots directives itself", () => {
    for (const file of [
      "app/%5Fclubs/[slug]/signup/[formSlug]/page.tsx",
      "app/%5Fclubs/[slug]/signup/status/[token]/page.tsx",
      "app/api/signups/submit/route.ts",
      "app/api/signups/checkout/route.ts",
    ]) {
      const source = readFileSync(resolve(process.cwd(), file), "utf8");
      expect(source).toContain('export const dynamic = "force-dynamic";');
      expect(source).not.toMatch(/robots|X-Robots-Tag/i);
    }
  });
});
