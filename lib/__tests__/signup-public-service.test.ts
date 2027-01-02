import { beforeEach, describe, expect, it, vi } from "vitest";
import { hashWaiverContent } from "@/lib/waiver-tokens";
import { hashSignupStatusToken } from "@/lib/signups/public-tokens";
import {
  SIGNUP_PENDING_PAYMENT_NOTICE,
  SignupPublicError,
  submitSignupRequestSchema,
} from "@/lib/signups/public-contracts";
import { createPaymentProviderRegistry, type PaymentProviderAdapter } from "@/lib/signups/payment-provider";
import type { SignupConfirmationEmailInput, SignupEmailStatus } from "@/lib/email/send-signup-confirmation-email";

type Row = Record<string, unknown>;

const db = vi.hoisted(() => ({
  tables: {} as Record<string, Row[]>,
  rpc: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
  // onzio.form_accepting: false once every program or tryout using the form stopped taking sign-ups.
  formAccepting: vi.fn<(args: unknown) => Promise<boolean>>(),
  // onzio.form_links_accepting: the programs and tryouts part of that answer on its own.
  linksAccepting: vi.fn<(args: unknown) => Promise<boolean>>(),
  queries: [] as string[],
}));

const revalidateClub = vi.hoisted(() => vi.fn());
vi.mock("@/lib/revalidate-club", () => ({ revalidateClub }));

function fakeFrom(table: string) {
  db.queries.push(table);
  const filters: Array<(row: Row) => boolean> = [];
  let head = false;
  const run = () => (db.tables[table] ?? []).filter((row) => filters.every((filter) => filter(row)));
  const directWrite = () => {
    throw new Error(`direct write to ${table}`);
  };
  const builder: Record<string, unknown> = {
    select: (_columns: string, options?: { head?: boolean }) => {
      head = options?.head === true;
      return builder;
    },
    eq: (key: string, value: unknown) => {
      filters.push((row) => row[key] === value);
      return builder;
    },
    is: (key: string, value: unknown) => {
      filters.push((row) => (row[key] ?? null) === value);
      return builder;
    },
    in: (key: string, values: unknown[]) => {
      filters.push((row) => values.includes(row[key]));
      return builder;
    },
    or: (expression: string) => {
      const clauses = expression.split(",").map((clause) => {
        const [key, operator, value] = clause.split(".");
        if (operator !== "is" || value !== "true") throw new Error(`unsupported or clause ${clause}`);
        return (row: Row) => row[key] === true;
      });
      filters.push((row) => clauses.some((clause) => clause(row)));
      return builder;
    },
    order: () => builder,
    limit: () => builder,
    maybeSingle: async () => ({ data: run()[0] ?? null, error: null }),
    then: (onFulfilled: (value: unknown) => unknown, onRejected?: (reason: unknown) => unknown) =>
      Promise.resolve(head ? { data: null, count: run().length, error: null } : { data: run(), error: null }).then(
        onFulfilled,
        onRejected,
      ),
    insert: directWrite,
    update: directWrite,
    upsert: directWrite,
    delete: directWrite,
  };
  return builder;
}

const fakeClient = {
  schema: (name: string) => {
    if (name !== "onzio") throw new Error(`unexpected schema ${name}`);
    return {
      from: fakeFrom,
      rpc: async (...args: unknown[]) =>
        args[0] === "form_accepting"
          ? { data: await db.formAccepting(args[1]), error: null }
          : args[0] === "form_links_accepting"
            ? { data: await db.linksAccepting(args[1]), error: null }
            : db.rpc(...args),
    };
  },
} as unknown as SignupPublicServiceClient;

import {
  loadLinkedSignupForms,
  loadPublicSignupForm as loadFormWithClient,
  loadPublicSignupStatus as loadStatusWithClient,
  startPublicSignupCheckout as startCheckoutWithClient,
  submitPublicSignup as submitWithClient,
  type SignupPublicServiceClient,
} from "@/lib/signup-public-service";

const CLUB_A = "11111111-1111-4111-8111-111111111111";
const CLUB_B = "22222222-2222-4222-8222-222222222222";
const FORM_FREE = "f0000000-0000-4000-8000-000000000001";
const FORM_PAID = "f0000000-0000-4000-8000-000000000002";
const WAIVER = "33333333-3333-4333-8333-333333333333";
const VERSION = "44444444-4444-4444-8444-444444444444";
const OLD_VERSION = "44444444-4444-4444-8444-444444444440";
const PRICE = "55555555-5555-4555-8555-555555555551";
const PRICE_INACTIVE = "55555555-5555-4555-8555-555555555552";
const METHOD_MANUAL = "66666666-6666-4666-8666-666666666661";
const METHOD_STRIPE = "66666666-6666-4666-8666-666666666662";
const METHOD_DISABLED = "66666666-6666-4666-8666-666666666663";
const METHOD_UNATTACHED = "66666666-6666-4666-8666-666666666664";
const SIGNUP = "77777777-7777-4777-8777-777777777777";
const PAYMENT = "88888888-8888-4888-8888-888888888888";
const SUBMISSION = "99999999-9999-4999-8999-999999999999";
const NOW = "2026-12-19T12:00:00.000Z";
const BODY = "I understand the risks of participation.";
const TOKEN = "S".repeat(43);

function seed() {
  const form = {
    club_id: CLUB_A,
    description: "Weekly sessions.",
    participant_mode: "both",
    status: "open",
    archived_at: null,
  };
  db.tables = {
    forms: [
      { ...form, id: FORM_FREE, slug: "spring-camp", title: "Spring camp", capacity: null, collect_payment: false },
      { ...form, id: FORM_PAID, slug: "summer-league", title: "Summer league", capacity: 10, collect_payment: true },
      { ...form, id: "f0000000-0000-4000-8000-000000000003", slug: "draft-form", title: "Secret draft", status: "draft", capacity: null, collect_payment: false },
      { ...form, id: "f0000000-0000-4000-8000-000000000004", slug: "old-form", title: "Old archived", archived_at: NOW, capacity: null, collect_payment: false },
      { ...form, id: "f0000000-0000-4000-8000-000000000005", slug: "closed-form", title: "Closed camp", status: "closed", capacity: null, collect_payment: false },
      { ...form, club_id: CLUB_B, id: "f0000000-0000-4000-8000-000000000006", slug: "bravo-only", title: "Bravo form", capacity: null, collect_payment: false },
    ],
    form_fields: [FORM_FREE, FORM_PAID].flatMap((formId) => [
      { club_id: CLUB_A, form_id: formId, id: `${formId}-1`, field_key: "full_name", label: "Full name", field_type: "name", options: [], required: true, is_core: true, participant_scope: "all", position: 0 },
      { club_id: CLUB_A, form_id: formId, id: `${formId}-2`, field_key: "email", label: "Email", field_type: "email", options: [], required: true, is_core: true, participant_scope: "all", position: 1 },
      { club_id: CLUB_A, form_id: formId, id: `${formId}-3`, field_key: "guardian_name", label: "Guardian name", field_type: "name", options: [], required: true, is_core: false, participant_scope: "minor", position: 2 },
      { club_id: CLUB_A, form_id: formId, id: `${formId}-4`, field_key: "shirt_size", label: "Shirt size", field_type: "dropdown", options: ["S", "M", "L"], required: false, is_core: false, participant_scope: "all", position: 3 },
    ]),
    form_prices: [
      { club_id: CLUB_A, form_id: FORM_PAID, id: PRICE, label: "Full season", amount_cents: 12_500, active: true, position: 0 },
      { club_id: CLUB_A, form_id: FORM_PAID, id: PRICE_INACTIVE, label: "Early bird", amount_cents: 9_900, active: false, position: 1 },
    ],
    club_payment_methods: [
      { club_id: CLUB_A, id: METHOD_MANUAL, kind: "manual", provider: null, label: "Bank transfer", instructions: "Use your name as the reference.", link_url: "https://pay.example/club", enabled: true, position: 0 },
      { club_id: CLUB_A, id: METHOD_STRIPE, kind: "provider", provider: "stripe", label: "Pay online by card", instructions: null, link_url: null, enabled: true, position: 1 },
      { club_id: CLUB_A, id: METHOD_DISABLED, kind: "manual", provider: null, label: "Cash", instructions: null, link_url: null, enabled: false, position: 2 },
      { club_id: CLUB_A, id: METHOD_UNATTACHED, kind: "manual", provider: null, label: "Cheque", instructions: null, link_url: null, enabled: true, position: 3 },
    ],
    form_payment_methods: [METHOD_MANUAL, METHOD_STRIPE, METHOD_DISABLED].map((methodId) => ({
      club_id: CLUB_A,
      form_id: FORM_PAID,
      method_id: methodId,
    })),
    waivers: [
      { club_id: CLUB_A, id: WAIVER, title: "Season waiver", current_version_id: VERSION, archived_at: null },
      { club_id: CLUB_A, id: "33333333-3333-4333-8333-333333333334", title: "Archived waiver", current_version_id: VERSION, archived_at: NOW },
      { club_id: CLUB_A, id: "33333333-3333-4333-8333-333333333335", title: "Unpublished waiver", current_version_id: null, archived_at: null },
    ],
    form_waivers: [FORM_FREE, FORM_PAID].flatMap((formId) => [
      { club_id: CLUB_A, form_id: formId, waiver_id: WAIVER, position: 0 },
      { club_id: CLUB_A, form_id: formId, waiver_id: "33333333-3333-4333-8333-333333333334", position: 1 },
      { club_id: CLUB_A, form_id: formId, waiver_id: "33333333-3333-4333-8333-333333333335", position: 2 },
    ]),
    waiver_versions: [
      { club_id: CLUB_A, id: VERSION, waiver_id: WAIVER, version_number: 2, body: BODY, content_sha256: hashWaiverContent(BODY) },
      { club_id: CLUB_A, id: OLD_VERSION, waiver_id: WAIVER, version_number: 1, body: "Old text", content_sha256: hashWaiverContent("Old text") },
    ],
    signups: [],
    signup_list: [
      // Counted: a confirmed spot and an authorize-first hold. Not counted: cancelled, unpaid, other form.
      { club_id: CLUB_A, signup_id: "s1", form_id: FORM_PAID, cancelled_at: null, spot_confirmed: true, has_active_hold: false },
      { club_id: CLUB_A, signup_id: "s2", form_id: FORM_PAID, cancelled_at: null, spot_confirmed: false, has_active_hold: true },
      { club_id: CLUB_A, signup_id: "s3", form_id: FORM_PAID, cancelled_at: NOW, spot_confirmed: false, has_active_hold: false },
      { club_id: CLUB_A, signup_id: "s4", form_id: FORM_PAID, cancelled_at: null, spot_confirmed: false, has_active_hold: false },
      { club_id: CLUB_A, signup_id: "s5", form_id: FORM_FREE, cancelled_at: null, spot_confirmed: true, has_active_hold: false },
    ],
  };
  db.queries = [];
}

const sendEmail = vi.fn<(input: SignupConfirmationEmailInput) => Promise<SignupEmailStatus>>();

function defaultRpc() {
  db.rpc.mockImplementation(async (_fn: unknown, args: unknown) => {
    const paid = (args as Row).p_price_option_id !== null;
    return {
      data: {
        signup_id: SIGNUP,
        payment_id: paid ? PAYMENT : null,
        amount_cents: paid ? 12_500 : null,
        spot_confirmed_at: paid ? null : NOW,
        already_existed: false,
      },
      error: null,
    };
  });
}

beforeEach(() => {
  db.formAccepting.mockReset().mockResolvedValue(true);
  seed();
  defaultRpc();
  sendEmail.mockResolvedValue({ status: "skipped", reason: "Resend is not configured." });
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

function loadForm(formSlug: string, clubId = CLUB_A) {
  return loadFormWithClient({ clubId, formSlug, client: fakeClient });
}

function loadStatus(rawToken: string, preferredMethodId: string | null = null, clubId = CLUB_A, checkoutReturned = false) {
  return loadStatusWithClient({ clubId, rawToken, preferredMethodId, checkoutReturned, client: fakeClient });
}

const signature = (overrides: Row = {}) => ({
  waiverId: WAIVER,
  waiverVersionId: VERSION,
  contentSha256: hashWaiverContent(BODY),
  typedName: "Sam Guardian",
  signedForName: "Pat Example",
  consentAccepted: true,
  ...overrides,
});

const FREE_REQUEST = {
  formSlug: "spring-camp",
  submissionId: SUBMISSION,
  participantType: "minor",
  contactEmail: "parent@example.com",
  answers: {
    full_name: "Pat Example",
    email: "parent@example.com",
    guardian_name: "Sam Guardian",
    shirt_size: "M",
    injected: "dropped",
  },
  priceOptionId: null,
  paymentMethodId: null,
  inlineWaivers: [signature()],
};

const PAID_REQUEST = {
  ...FREE_REQUEST,
  formSlug: "summer-league",
  participantType: "adult",
  answers: { full_name: "Pat Example", email: "parent@example.com" },
  priceOptionId: PRICE,
  paymentMethodId: METHOD_MANUAL,
  inlineWaivers: [signature({ typedName: "Pat Example", signedForName: null })],
};

function submit(request: Row, providers?: ReturnType<typeof createPaymentProviderRegistry>) {
  return submitWithClient({
    clubId: CLUB_A,
    clubName: "Alpha FC",
    publicBaseUrl: "https://alpha.example",
    request: submitSignupRequestSchema.parse(request),
    client: fakeClient,
    paymentProviders: providers,
    sendConfirmationEmail: sendEmail,
  });
}

async function expectSignupError(promise: Promise<unknown>, code: string) {
  await expect(promise).rejects.toBeInstanceOf(SignupPublicError);
  await expect(promise).rejects.toMatchObject({ code });
}

describe("loadLinkedSignupForms", () => {
  const load = (formIds: string[], clubId = CLUB_A) => loadLinkedSignupForms(clubId, formIds, fakeClient);

  it("returns only what the program and tryout pages show, for this club's forms, and nothing of a draft", async () => {
    const ids = (db.tables.forms as Row[]).map((form) => form.id as string);
    expect(Object.fromEntries(await load(ids))).toEqual({
      [FORM_FREE]: { id: FORM_FREE, slug: "spring-camp", amountsCents: [], full: false },
      [FORM_PAID]: { id: FORM_PAID, slug: "summer-league", amountsCents: [12_500], full: false },
      // Archived, and closed by hand: nothing but that they are closed.
      "f0000000-0000-4000-8000-000000000004": { id: "f0000000-0000-4000-8000-000000000004", state: "closed" },
      "f0000000-0000-4000-8000-000000000005": { id: "f0000000-0000-4000-8000-000000000005", state: "closed" },
    });
  });

  it("says when a form opens before its open date, and closed past its close date, whatever its stored status", async () => {
    const free = (db.tables.forms as Row[]).find((form) => form.id === FORM_FREE)!;
    const [past, future] = [new Date(Date.now() - 60_000).toISOString(), new Date(Date.now() + 60_000).toISOString()];
    const open = { id: FORM_FREE, slug: "spring-camp", amountsCents: [], full: false };
    for (const [opens_at, closes_at, shown] of [
      [past, future, open],
      // With what the page shows once it opens, because a cached page can outlive that moment.
      [future, null, { id: FORM_FREE, state: "scheduled", opensAt: future, onceOpen: open }],
      [null, past, { id: FORM_FREE, state: "closed" }],
    ] as const) {
      Object.assign(free, { opens_at, closes_at });
      expect((await load([FORM_FREE])).get(FORM_FREE)).toEqual(shown);
    }
  });

  it("is full once confirmed spots and holds reach the limit", async () => {
    (db.tables.forms as Row[]).find((form) => form.id === FORM_PAID)!.capacity = 2;
    expect((await load([FORM_PAID])).get(FORM_PAID)).toMatchObject({ full: true });
  });

  it("asks the database nothing when no form is linked", async () => {
    expect((await load([])).size).toBe(0);
    expect(db.queries).toEqual([]);
  });
});

describe("loadPublicSignupForm", () => {
  it("is closed when the programs and tryouts using the form stopped taking sign-ups", async () => {
    db.formAccepting.mockResolvedValue(false);
    expect(await loadForm("spring-camp")).toEqual({ status: "closed", form: { title: "Spring camp" } });
    expect(db.formAccepting).toHaveBeenCalledExactlyOnceWith({ p_club_id: CLUB_A, p_form_id: FORM_FREE });
  });

  it("says when a published form opens, unless something else keeps it closed", async () => {
    const hours = (count: number) => new Date(Date.now() + count * 3_600_000).toISOString();
    const free = (db.tables.forms as Row[]).find((form) => form.id === FORM_FREE)!;
    const closed = { status: "closed", form: { title: "Spring camp" } };
    const opens_at = hours(24);
    db.formAccepting.mockResolvedValue(false);
    db.linksAccepting.mockResolvedValue(true);

    Object.assign(free, { opens_at, closes_at: null });
    expect(await loadForm("spring-camp")).toEqual({ status: "scheduled", form: { title: "Spring camp", opensAt: opens_at } });
    await expectSignupError(submit({ ...FREE_REQUEST, formSlug: "spring-camp" }), "FORM_NOT_OPEN");

    // The program or tryout using it is closed.
    db.linksAccepting.mockResolvedValue(false);
    expect(await loadForm("spring-camp")).toEqual(closed);

    // Past its close date, still stored as open.
    db.linksAccepting.mockResolvedValue(true);
    Object.assign(free, { opens_at: hours(-48), closes_at: hours(-24) });
    expect(await loadForm("spring-camp")).toEqual(closed);

    // Closed by hand before it ever opened.
    Object.assign(free, { opens_at, closes_at: null, status: "closed" });
    expect(await loadForm("spring-camp")).toEqual(closed);
  });

  it("returns the open form with scoped fields, active prices, enabled attached methods and signable waivers", async () => {
    const state = await loadForm("summer-league");
    expect(state.status).toBe("open");
    if (state.status !== "open") return;
    const { form } = state;
    expect(form).toMatchObject({
      id: FORM_PAID,
      title: "Summer league",
      participantMode: "both",
      capacity: 10,
      spotsLeft: 8,
      isFull: false,
      collectPayment: true,
    });
    expect(form.fields.map((field) => field.key)).toEqual(["full_name", "email", "guardian_name", "shirt_size"]);
    expect(form.fields[3].options).toEqual([
      { value: "S", label: "S" },
      { value: "M", label: "M" },
      { value: "L", label: "L" },
    ]);
    expect(form.prices).toEqual([{ id: PRICE, label: "Full season", amountCents: 12_500 }]);
    expect(form.paymentMethods.map((method) => [method.id, method.kind])).toEqual([
      [METHOD_MANUAL, "manual"],
      [METHOD_STRIPE, "provider"],
    ]);
    expect(form.waivers).toEqual([
      {
        waiverId: WAIVER,
        title: "Season waiver",
        versionId: VERSION,
        versionNumber: 2,
        body: BODY,
        contentSha256: hashWaiverContent(BODY),
      },
    ]);
  });

  it("reports a full form", async () => {
    (db.tables.forms[1] as Row).capacity = 2;
    const state = await loadForm("summer-league");
    expect(state).toMatchObject({ status: "open", form: { spotsLeft: 0, isFull: true } });
  });

  it("skips capacity counting and payment reads for an uncapped free form", async () => {
    const state = await loadForm("spring-camp");
    expect(state).toMatchObject({ status: "open", form: { capacity: null, spotsLeft: null, isFull: false, prices: [], paymentMethods: [] } });
    expect(db.queries).not.toContain("signup_list");
    expect(db.queries).not.toContain("form_prices");
  });

  it("hides draft, archived, missing and other-club forms, and shows only the title when closed", async () => {
    for (const slug of ["draft-form", "old-form", "missing"]) {
      expect(await loadForm(slug)).toEqual({ status: "not_found" });
    }
    expect(await loadForm("bravo-only")).toEqual({ status: "not_found" });
    expect(await loadForm("closed-form")).toEqual({ status: "closed", form: { title: "Closed camp" } });
  });

  it("refuses a form whose published waiver fails its digest check", async () => {
    (db.tables.waiver_versions[0] as Row).body = "Tampered text";
    expect(await loadForm("spring-camp")).toEqual({ status: "unavailable", form: { title: "Spring camp" } });
  });
});

describe("submitPublicSignup", () => {
  it("records a free signup through submit_signup with a hashed token and sanitized answers", async () => {
    const result = await submit(FREE_REQUEST);
    expect(result.httpStatus).toBe(201);
    expect(result.body).toMatchObject({
      signupId: SIGNUP,
      alreadyExisted: false,
      spotStatus: "confirmed",
      paymentAction: { kind: "none" },
    });
    const match = /^\/signup\/status\/([A-Za-z0-9_-]{43})$/.exec(result.body.statusUrl ?? "");
    expect(match).not.toBeNull();
    const rawToken = match![1];

    expect(db.rpc).toHaveBeenCalledTimes(1);
    const [fn, args] = db.rpc.mock.calls[0] as [string, Row];
    expect(fn).toBe("submit_signup");
    expect(args).toEqual({
      p_club_id: CLUB_A,
      p_form_id: FORM_FREE,
      p_submission_id: SUBMISSION,
      p_participant_type: "minor",
      p_answers: { full_name: "Pat Example", email: "parent@example.com", guardian_name: "Sam Guardian", shirt_size: "M" },
      p_contact_email: "parent@example.com",
      p_price_option_id: null,
      p_status_token_hash: hashSignupStatusToken(rawToken),
      p_inline_waivers: [
        { waiver_id: WAIVER, waiver_version_id: VERSION, typed_name: "Sam Guardian", signed_for_name: "Pat Example" },
      ],
    });
    expect(JSON.stringify(db.rpc.mock.calls)).not.toContain(rawToken);

    expect(sendEmail).toHaveBeenCalledTimes(1);
    expect(sendEmail.mock.calls[0][0]).toMatchObject({
      signupId: SIGNUP,
      recipientEmail: "parent@example.com",
      clubName: "Alpha FC",
      formTitle: "Spring camp",
      statusLabel: "Confirmed",
      statusUrl: `https://alpha.example/signup/status/${rawToken}`,
      paymentMethod: null,
    });
  });

  it("records a manual-payment signup as pending payment with the method on the status link", async () => {
    const result = await submit(PAID_REQUEST);
    expect(result.httpStatus).toBe(201);
    expect(result.body.spotStatus).toBe("pending_payment");
    expect(result.body.statusUrl).toMatch(new RegExp(`^/signup/status/[A-Za-z0-9_-]{43}\\?method=${METHOD_MANUAL}$`));
    expect(result.body.paymentAction).toEqual({
      kind: "manual",
      methodId: METHOD_MANUAL,
      label: "Bank transfer",
      instructions: "Use your name as the reference.",
      linkUrl: "https://pay.example/club",
    });
    expect((db.rpc.mock.calls[0] as [string, Row])[1]).toMatchObject({ p_price_option_id: PRICE, p_form_id: FORM_PAID });
    expect(sendEmail.mock.calls[0][0]).toMatchObject({
      statusLabel: SIGNUP_PENDING_PAYMENT_NOTICE,
      statusUrl: `https://alpha.example${result.body.statusUrl}`,
      paymentMethod: { label: "Bank transfer", instructions: "Use your name as the reference.", linkUrl: "https://pay.example/club" },
    });
  });

  it("redirects to an injected provider checkout with manual capture on a capped form", async () => {
    const createCheckout = vi.fn<PaymentProviderAdapter["createCheckout"]>().mockResolvedValue({
      kind: "redirect",
      provider: "stripe",
      checkoutUrl: "https://checkout.example/session/abc",
      providerCheckoutId: "cs_test_abc",
    });
    const providers = createPaymentProviderRegistry({ stripe: { provider: "stripe", createCheckout, resumeCheckout: vi.fn() } });
    const result = await submit({ ...PAID_REQUEST, paymentMethodId: METHOD_STRIPE }, providers);

    expect(result.httpStatus).toBe(201);
    expect(result.body.paymentAction).toEqual({
      kind: "redirect",
      provider: "stripe",
      checkoutUrl: "https://checkout.example/session/abc",
    });
    expect(result.body.statusUrl).toMatch(/^\/signup\/status\/[A-Za-z0-9_-]{43}$/);
    const statusUrl = `https://alpha.example${result.body.statusUrl}`;
    expect(createCheckout).toHaveBeenCalledWith({
      clubId: CLUB_A,
      signupId: SIGNUP,
      paymentId: PAYMENT,
      formId: FORM_PAID,
      formTitle: "Summer league",
      methodId: METHOD_STRIPE,
      amountCents: 12_500,
      currency: "usd",
      captureMode: "manual",
      contactEmail: "parent@example.com",
      successUrl: `${statusUrl}?checkout=success`,
      cancelUrl: `${statusUrl}?checkout=cancelled`,
      statusUrl,
    });
    expect(sendEmail.mock.calls[0][0]).toMatchObject({ statusUrl, statusLabel: SIGNUP_PENDING_PAYMENT_NOTICE });
  });

  it("uses automatic capture on an uncapped form", async () => {
    (db.tables.forms[1] as Row).capacity = null;
    const createCheckout = vi.fn<PaymentProviderAdapter["createCheckout"]>().mockResolvedValue({
      kind: "redirect",
      provider: "stripe",
      checkoutUrl: "https://checkout.example/session/abc",
      providerCheckoutId: "cs_test_abc",
    });
    await submit({ ...PAID_REQUEST, paymentMethodId: METHOD_STRIPE }, createPaymentProviderRegistry({ stripe: { provider: "stripe", createCheckout, resumeCheckout: vi.fn() } }));
    expect(createCheckout.mock.calls[0][0].captureMode).toBe("automatic");
  });

  it("falls back to the status page when the provider is not configured or the adapter throws", async () => {
    const unconfigured = await submit({ ...PAID_REQUEST, paymentMethodId: METHOD_STRIPE });
    expect(unconfigured.httpStatus).toBe(201);
    expect(unconfigured.body.spotStatus).toBe("pending_payment");
    expect(unconfigured.body.paymentAction).toEqual({
      kind: "provider_pending",
      provider: "stripe",
      statusUrl: unconfigured.body.statusUrl,
    });

    const throwing = createPaymentProviderRegistry({
      stripe: { provider: "stripe", createCheckout: vi.fn().mockRejectedValue(new Error("provider down")), resumeCheckout: vi.fn() },
    });
    const failed = await submit({ ...PAID_REQUEST, paymentMethodId: METHOD_STRIPE }, throwing);
    expect(failed.httpStatus).toBe(201);
    expect(failed.body.paymentAction.kind).toBe("provider_pending");
  });

  it("refreshes the club's pages when a free sign-up takes one of a limited number of spots", async () => {
    revalidateClub.mockReset();
    await submit(FREE_REQUEST);
    // No limit, so the form can't fill up.
    expect(revalidateClub).not.toHaveBeenCalled();

    (db.tables.forms[0] as Row).capacity = 2;
    expect((await submit(FREE_REQUEST)).httpStatus).toBe(201);
    expect(revalidateClub.mock.calls).toEqual([[CLUB_A]]);

    // An unpaid sign-up holds no spot yet; its payment refreshes the pages.
    revalidateClub.mockClear();
    await submit(PAID_REQUEST);
    expect(revalidateClub).not.toHaveBeenCalled();
  });

  it("keeps a recorded sign-up when the pages can't be refreshed", async () => {
    revalidateClub.mockReset();
    revalidateClub.mockImplementationOnce(() => { throw new Error("no cache here"); });
    (db.tables.forms[0] as Row).capacity = 2;
    expect((await submit(FREE_REQUEST)).httpStatus).toBe(201);
    expect(sendEmail).toHaveBeenCalledTimes(1);
  });

  it("replays an existing submission with 200, no status link and no second email", async () => {
    db.rpc.mockResolvedValue({
      data: { signup_id: SIGNUP, payment_id: PAYMENT, amount_cents: 12_500, spot_confirmed_at: null, already_existed: true },
      error: null,
    });
    const result = await submit(PAID_REQUEST);
    expect(result).toEqual({
      httpStatus: 200,
      body: { signupId: SIGNUP, alreadyExisted: true, spotStatus: "pending_payment", statusUrl: null, paymentAction: { kind: "none" } },
    });
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("returns the saved sign-up to a retry after the form closed, changed or was archived", async () => {
    db.tables.signups = [{ club_id: CLUB_A, id: SIGNUP, form_id: FORM_FREE, submission_id: SUBMISSION, spot_confirmed_at: NOW }];
    const free = (db.tables.forms as Row[]).find((form) => form.id === FORM_FREE)!;
    const past = new Date(Date.now() - 60_000).toISOString();
    for (const change of [{ closes_at: past }, { status: "closed" }, { archived_at: NOW }, { slug: "a-new-link" }]) {
      Object.assign(free, { closes_at: null, status: "open", archived_at: null, slug: "spring-camp" }, change);
      // The answers no longer have to fit the form either: they were checked when the family signed up.
      expect(await submit({ ...FREE_REQUEST, answers: {}, inlineWaivers: [] }), JSON.stringify(change)).toEqual({
        httpStatus: 200,
        body: { signupId: SIGNUP, alreadyExisted: true, spotStatus: "confirmed", statusUrl: null, paymentAction: { kind: "none" } },
      });
    }
    expect(db.rpc).not.toHaveBeenCalled();
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("refuses a submission id saved for another form, and finds none saved by another club", async () => {
    db.tables.signups = [{ club_id: CLUB_A, id: SIGNUP, form_id: FORM_PAID, submission_id: SUBMISSION, spot_confirmed_at: NOW }];
    await expectSignupError(submit(FREE_REQUEST), "SUBMISSION_CONFLICT");
    db.tables.signups = [{ club_id: CLUB_B, id: SIGNUP, form_id: FORM_FREE, submission_id: SUBMISSION, spot_confirmed_at: NOW }];
    expect((await submit(FREE_REQUEST)).httpStatus).toBe(201);
  });

  it("keeps the signup when the confirmation email fails or throws", async () => {
    sendEmail.mockResolvedValueOnce({ status: "failed", error: "rate limited" });
    expect((await submit(FREE_REQUEST)).httpStatus).toBe(201);
    sendEmail.mockRejectedValueOnce(new Error("socket hang up"));
    expect((await submit(FREE_REQUEST)).httpStatus).toBe(201);
  });

  it.each([
    ["FORM_FULL", "P0001"],
    ["FORM_NOT_OPEN", "P0001"],
    ["SUBMISSION_CONFLICT", "23505"],
    ["WAIVER_VERSION_NOT_FOUND", "P0002"],
    ["INLINE_WAIVER_NOT_ATTACHED", "22023"],
  ])("maps a %s database rejection", async (code, sqlState) => {
    db.rpc.mockResolvedValue({ data: null, error: { code: sqlState, message: code } });
    await expectSignupError(submit(PAID_REQUEST), code);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("rejects closed, draft, archived and missing forms before calling the database", async () => {
    await expectSignupError(submit({ ...FREE_REQUEST, formSlug: "closed-form" }), "FORM_NOT_OPEN");
    for (const formSlug of ["draft-form", "old-form", "missing", "bravo-only"]) {
      await expectSignupError(submit({ ...FREE_REQUEST, formSlug }), "FORM_NOT_FOUND");
    }
    expect(db.rpc).not.toHaveBeenCalled();
  });

  it.each([
    ["participant type", () => {
      (db.tables.forms[0] as Row).participant_mode = "adult_only";
      return FREE_REQUEST;
    }, "INVALID_PARTICIPANT_TYPE"],
    ["missing required answer", () => ({ ...FREE_REQUEST, answers: { full_name: "Pat Example", email: "parent@example.com" } }), "INVALID_SIGNUP_ANSWERS"],
    ["contact email differs from the core email field", () => ({ ...FREE_REQUEST, contactEmail: "other@example.com" }), "INVALID_SIGNUP_ANSWERS"],
    ["price on a free form", () => ({ ...FREE_REQUEST, priceOptionId: PRICE }), "UNEXPECTED_PRICE_OPTION"],
    ["method on a free form", () => ({ ...FREE_REQUEST, paymentMethodId: METHOD_MANUAL }), "UNEXPECTED_PAYMENT_METHOD"],
    ["missing price", () => ({ ...PAID_REQUEST, priceOptionId: null }), "INVALID_PRICE_OPTION"],
    ["inactive price", () => ({ ...PAID_REQUEST, priceOptionId: PRICE_INACTIVE }), "INVALID_PRICE_OPTION"],
    ["missing method", () => ({ ...PAID_REQUEST, paymentMethodId: null }), "INVALID_PAYMENT_METHOD"],
    ["disabled method", () => ({ ...PAID_REQUEST, paymentMethodId: METHOD_DISABLED }), "INVALID_PAYMENT_METHOD"],
    ["unattached method", () => ({ ...PAID_REQUEST, paymentMethodId: METHOD_UNATTACHED }), "INVALID_PAYMENT_METHOD"],
    ["no enabled methods", () => {
      db.tables.form_payment_methods = [];
      return PAID_REQUEST;
    }, "PAYMENT_METHODS_UNAVAILABLE"],
    ["missing waiver signature", () => ({ ...FREE_REQUEST, inlineWaivers: [] }), "WAIVER_SIGNATURE_REQUIRED"],
    ["old waiver version", () => ({ ...FREE_REQUEST, inlineWaivers: [signature({ waiverVersionId: OLD_VERSION })] }), "WAIVER_VERSION_CHANGED"],
    ["waiver digest mismatch", () => ({ ...FREE_REQUEST, inlineWaivers: [signature({ contentSha256: hashWaiverContent("Old text") })] }), "WAIVER_VERSION_CHANGED"],
    ["minor without any name to sign for", () => {
      Object.assign(db.tables.form_fields[0] as Row, { field_key: "nickname", is_core: false });
      return {
        ...FREE_REQUEST,
        answers: { ...FREE_REQUEST.answers, nickname: "Pat" },
        inlineWaivers: [signature({ signedForName: "  " })],
      };
    }, "INVALID_INLINE_WAIVER"],
    ["duplicate waiver signature", () => ({ ...FREE_REQUEST, inlineWaivers: [signature(), signature()] }), "INVALID_INLINE_WAIVER"],
    ["unattached waiver", () => ({
      ...FREE_REQUEST,
      inlineWaivers: [signature(), signature({ waiverId: "33333333-3333-4333-8333-333333333334" })],
    }), "INLINE_WAIVER_NOT_ATTACHED"],
  ] as const)("rejects %s before calling the database", async (_label, build, code) => {
    await expectSignupError(submit(build() as Row), code);
    expect(db.rpc).not.toHaveBeenCalled();
  });

  it("returns field errors for invalid answers", async () => {
    await expect(submit({ ...FREE_REQUEST, answers: { ...FREE_REQUEST.answers, shirt_size: "XL" } })).rejects.toMatchObject({
      code: "INVALID_SIGNUP_ANSWERS",
      fieldErrors: { shirt_size: expect.any(String) },
    });
  });

  it("signs a minor's waiver for the participant on the sign-up, not for a name the browser sends", async () => {
    await submit({ ...FREE_REQUEST, inlineWaivers: [signature({ signedForName: "Other Sibling" })] });
    await submit({ ...FREE_REQUEST, inlineWaivers: [signature({ signedForName: null })] });
    for (const call of db.rpc.mock.calls as Array<[string, Row]>) {
      expect(call[1].p_inline_waivers).toEqual([expect.objectContaining({ signed_for_name: "Pat Example" })]);
    }
  });

  it("finds the participant's question whatever it was renamed to, never another name question", async () => {
    Object.assign(db.tables.form_fields[0] as Row, { field_key: "athlete_s_full_name", label: "Athlete's full name" });
    Object.assign(db.tables.form_fields[2] as Row, { field_key: "full_name", label: "Parent's full name" });
    await submit({
      ...FREE_REQUEST,
      answers: { ...FREE_REQUEST.answers, full_name: "Sam Guardian", athlete_s_full_name: "Pat Example" },
      inlineWaivers: [signature({ signedForName: "Someone Else" })],
    });
    expect((db.rpc.mock.calls[0] as [string, Row])[1].p_inline_waivers).toEqual([
      expect.objectContaining({ signed_for_name: "Pat Example" }),
    ]);
  });

  it("keeps the typed name for a minor when the form does not ask for the participant's name", async () => {
    Object.assign(db.tables.form_fields[0] as Row, { field_key: "nickname", is_core: false });
    await submit({
      ...FREE_REQUEST,
      answers: { ...FREE_REQUEST.answers, nickname: "Pat" },
      inlineWaivers: [signature({ signedForName: " Pat Example " })],
    });
    expect((db.rpc.mock.calls[0] as [string, Row])[1].p_inline_waivers).toEqual([
      expect.objectContaining({ signed_for_name: "Pat Example" }),
    ]);
  });

  it("lets an adult sign a waiver without a signed-for name", async () => {
    const result = await submit(PAID_REQUEST);
    expect(result.httpStatus).toBe(201);
    expect((db.rpc.mock.calls[0] as [string, Row])[1].p_inline_waivers).toEqual([
      { waiver_id: WAIVER, waiver_version_id: VERSION, typed_name: "Pat Example", signed_for_name: null },
    ]);
  });
});

function seedStatus(overrides: Row = {}) {
  db.tables.signups = [{ club_id: CLUB_A, id: SIGNUP, form_id: FORM_PAID, status_token_hash: hashSignupStatusToken(TOKEN) }];
  db.tables.signup_list = [
    {
      club_id: CLUB_A,
      signup_id: SIGNUP,
      form_id: FORM_PAID,
      form_title: "Summer league",
      form_capacity: 10,
      form_collect_payment: true,
      participant_type: "minor",
      answers: { full_name: "Pat Example", email: "parent@example.com", guardian_name: "Sam Guardian", retired_field: true },
      contact_email: "parent@example.com",
      price_label: "Full season",
      amount_cents: 12_500,
      spot_confirmed_at: null,
      spot_confirmed: false,
      cancelled_at: null,
      submitted_at: NOW,
      payment_id: PAYMENT,
      payment_status: "unpaid",
      payment_method_label: null,
      amount_refunded_cents: 0,
      payment_confirmed_at: null,
      has_active_hold: false,
      waiver_statuses: [
        {
          waiver_id: WAIVER,
          waiver_title: "Season waiver",
          signed: true,
          match_kind: "email",
          signature_id: "sig-1",
          waiver_version_id: OLD_VERSION,
          signed_at: NOW,
          typed_name: "Sam Guardian",
          signed_for_name: "Pat Example",
        },
        {
          waiver_id: "33333333-3333-4333-8333-333333333335",
          waiver_title: "Medical form",
          signed: false,
          match_kind: null,
          signature_id: null,
          waiver_version_id: null,
          signed_at: null,
          typed_name: null,
          signed_for_name: null,
        },
      ],
      ...overrides,
    },
  ];
}

/** Ten other families hold the form's ten spots. */
function fillSpots() {
  db.tables.signup_list = [
    ...db.tables.signup_list,
    ...Array.from({ length: 10 }, (_, index) => ({
      club_id: CLUB_A, signup_id: `full-${index}`, form_id: FORM_PAID, cancelled_at: null, spot_confirmed: true, has_active_hold: false,
    })),
  ];
}

describe("loadPublicSignupStatus", () => {
  it("returns not_found for a malformed token without touching the database", async () => {
    expect(await loadStatus("short")).toEqual({ status: "not_found" });
    expect(await loadStatus("../../admin")).toEqual({ status: "not_found" });
    expect(db.queries).toEqual([]);
  });

  it("returns not_found for an unknown token and for another club's token", async () => {
    seedStatus();
    expect(await loadStatus("T".repeat(43))).toEqual({ status: "not_found" });
    expect(await loadStatus(TOKEN, null, CLUB_B)).toEqual({ status: "not_found" });
  });

  it("renders a pending signup with labelled answers, payment instructions and waiver receipts", async () => {
    seedStatus();
    const state = await loadStatus(TOKEN, METHOD_MANUAL);
    expect(state.status).toBe("found");
    if (state.status !== "found") return;
    const { view } = state;
    expect(view).toMatchObject({
      signupId: SIGNUP,
      formTitle: "Summer league",
      participantType: "minor",
      contactEmail: "parent@example.com",
      priceLabel: "Full season",
      amountCents: 12_500,
      spotStatus: "pending_payment",
      payment: { status: "unpaid", amountCents: 12_500, amountRefundedCents: 0, confirmedAt: null },
      highlightedMethodId: METHOD_MANUAL,
      isFull: false,
      onlinePayment: "available",
    });
    expect(view.answers).toEqual([
      { key: "full_name", label: "Full name", value: "Pat Example" },
      { key: "email", label: "Email", value: "parent@example.com" },
      { key: "guardian_name", label: "Guardian name", value: "Sam Guardian" },
      { key: "retired_field", label: "retired_field", value: "Yes" },
    ]);
    expect(view.manualMethods.map((method) => method.id)).toEqual([METHOD_MANUAL]);
    expect(view.waivers).toEqual([
      {
        waiverId: WAIVER,
        title: "Season waiver",
        signed: true,
        matchKind: "email",
        versionNumber: 1,
        typedName: "Sam Guardian",
        signedForName: "Pat Example",
        signedAt: NOW,
      },
      {
        waiverId: "33333333-3333-4333-8333-333333333335",
        title: "Medical form",
        signed: false,
        matchKind: null,
        versionNumber: null,
        typedName: null,
        signedForName: null,
        signedAt: null,
      },
    ]);
  });

  it("ignores a method hint that is not an enabled manual method on the form", async () => {
    seedStatus();
    for (const hint of [METHOD_STRIPE, METHOD_UNATTACHED, METHOD_DISABLED, "not-a-uuid"]) {
      const state = await loadStatus(TOKEN, hint);
      expect(state.status === "found" && state.view.highlightedMethodId).toBeNull();
    }
  });

  it.each([
    ["confirmed", { spot_confirmed_at: NOW, payment_status: "paid", payment_confirmed_at: NOW }],
    ["hold_in_progress", { has_active_hold: true }],
    ["pending_payment", {}],
    ["cancelled", { cancelled_at: NOW, spot_confirmed_at: NOW }],
  ] as const)("derives %s", async (spotStatus, overrides) => {
    seedStatus(overrides);
    const state = await loadStatus(TOKEN);
    expect(state.status === "found" && state.view.spotStatus).toBe(spotStatus);
    if (state.status === "found" && spotStatus !== "pending_payment") {
      expect(state.view.onlinePayment).toBeNull();
      expect(state.view.isFull).toBe(false);
    }
  });

  it("says the form is full, and offers no payment, when the spots ran out first", async () => {
    seedStatus();
    fillSpots();
    const state = await loadStatus(TOKEN, null, CLUB_A, true);
    expect(state.status === "found" && state.view).toMatchObject({ spotStatus: "pending_payment", isFull: true, onlinePayment: null });
  });

  it("offers no online payment when the form has no enabled provider method", async () => {
    seedStatus();
    db.tables.form_payment_methods = [{ club_id: CLUB_A, form_id: FORM_PAID, method_id: METHOD_MANUAL }];
    const state = await loadStatus(TOKEN);
    expect(state.status === "found" && state.view.onlinePayment).toBeNull();
  });

  it("says the payment is being confirmed after checkout, until the attempt settles", async () => {
    seedStatus();
    const attempt = { club_id: CLUB_A, payment_id: PAYMENT, outcome: "open", expires_at: new Date(Date.now() + 60_000).toISOString() };
    db.tables.signup_payment_attempts = [attempt];
    const onlinePayment = async (returned: boolean) => {
      const state = await loadStatus(TOKEN, null, CLUB_A, returned);
      return state.status === "found" && state.view.onlinePayment;
    };
    expect(await onlinePayment(true)).toBe("confirming");
    // Opened from the email instead: the checkout may simply have been left.
    expect(await onlinePayment(false)).toBe("available");
    // Not known yet, so it must not say Full either.
    fillSpots();
    expect(await onlinePayment(true)).toBe("confirming");
    db.tables.signup_list = db.tables.signup_list.slice(0, 1);
    // A bank payment can fail days later: past the checkout's lifetime, Pay now asks the provider again.
    db.tables.signup_payment_attempts = [{ ...attempt, expires_at: new Date(Date.now() - 1).toISOString() }];
    expect(await onlinePayment(true)).toBe("available");
    // A released attempt took no money, so an old ?checkout=success link still lets them pay.
    db.tables.signup_payment_attempts = [{ ...attempt, outcome: "cancelled" }];
    expect(await onlinePayment(true)).toBe("available");
  });

  it("shows a refunded payment receipt", async () => {
    seedStatus({ spot_confirmed_at: NOW, payment_status: "refunded", amount_refunded_cents: 2_500, payment_confirmed_at: NOW, payment_method_label: "Bank transfer" });
    const state = await loadStatus(TOKEN);
    expect(state.status === "found" && state.view.payment).toEqual({
      status: "refunded",
      amountCents: 12_500,
      amountRefundedCents: 2_500,
      confirmedAt: NOW,
      methodLabel: "Bank transfer",
    });
  });
});

describe("startPublicSignupCheckout", () => {
  const resumeCheckout = vi.fn<PaymentProviderAdapter["resumeCheckout"]>();
  const start = (rawToken = TOKEN, clubId = CLUB_A) =>
    startCheckoutWithClient({
      clubId,
      publicBaseUrl: "https://alpha.example/",
      rawToken,
      client: fakeClient,
      paymentProviders: createPaymentProviderRegistry({ stripe: { provider: "stripe", createCheckout: vi.fn(), resumeCheckout } }),
    });

  beforeEach(() => {
    resumeCheckout.mockReset().mockResolvedValue({
      kind: "redirect", provider: "stripe", checkoutUrl: "https://checkout.example/session/new", providerCheckoutId: "cs_new",
    });
    seedStatus();
  });

  it("opens checkout for the recorded amount and comes back to the same status page", async () => {
    // The price changed after the family signed up; they still owe what they agreed to.
    (db.tables.form_prices[0] as Row).amount_cents = 99_900;
    expect(await start()).toEqual({ kind: "redirect", checkoutUrl: "https://checkout.example/session/new" });
    const statusUrl = `https://alpha.example/signup/status/${TOKEN}`;
    expect(resumeCheckout).toHaveBeenCalledWith({
      clubId: CLUB_A,
      signupId: SIGNUP,
      paymentId: PAYMENT,
      formId: FORM_PAID,
      formTitle: "Summer league",
      methodId: METHOD_STRIPE,
      amountCents: 12_500,
      currency: "usd",
      captureMode: "manual",
      contactEmail: "parent@example.com",
      successUrl: `${statusUrl}?checkout=success`,
      cancelUrl: `${statusUrl}?checkout=cancelled`,
      statusUrl,
    });
    expect(db.rpc).not.toHaveBeenCalled();
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("captures at once on a form without a spot limit", async () => {
    seedStatus({ form_capacity: null });
    await start();
    expect(resumeCheckout.mock.calls[0][0].captureMode).toBe("automatic");
  });

  it("finds nothing for a malformed, unknown or other club's token", async () => {
    await expectSignupError(start("short"), "SIGNUP_NOT_FOUND");
    await expectSignupError(start("T".repeat(43)), "SIGNUP_NOT_FOUND");
    await expectSignupError(start(TOKEN, CLUB_B), "SIGNUP_NOT_FOUND");
    expect(resumeCheckout).not.toHaveBeenCalled();
  });

  it.each([
    ["paid", { payment_status: "paid", spot_confirmed_at: NOW }],
    ["waived", { payment_status: "waived", spot_confirmed_at: NOW }],
    ["refunded", { payment_status: "refunded" }],
    ["cancelled", { cancelled_at: NOW }],
    ["free", { payment_id: null, payment_status: null, amount_cents: null, spot_confirmed_at: NOW }],
  ] as const)("refuses a %s sign-up", async (_label, overrides) => {
    seedStatus(overrides);
    await expectSignupError(start(), "PAYMENT_NOT_DUE");
    expect(resumeCheckout).not.toHaveBeenCalled();
  });

  it("refuses when the form no longer collects payment", async () => {
    seedStatus({ form_collect_payment: false });
    await expectSignupError(start(), "PAYMENT_NOT_DUE");
    expect(resumeCheckout).not.toHaveBeenCalled();
  });

  it("waits instead of charging twice while a card hold is active", async () => {
    seedStatus({ has_active_hold: true });
    expect(await start()).toEqual({ kind: "processing" });
    expect(resumeCheckout).not.toHaveBeenCalled();
  });

  it("refuses when the spots ran out, before or while checkout opens", async () => {
    resumeCheckout.mockResolvedValue({ kind: "full", provider: "stripe" });
    await expectSignupError(start(), "FORM_FULL");
    resumeCheckout.mockClear();
    fillSpots();
    await expectSignupError(start(), "FORM_FULL");
    expect(resumeCheckout).not.toHaveBeenCalled();
  });

  it("refuses when staff cancelled the sign-up while checkout opened", async () => {
    resumeCheckout.mockResolvedValue({ kind: "not_due", provider: "stripe" });
    await expectSignupError(start(), "PAYMENT_NOT_DUE");
  });

  it("passes on a payment the provider is still processing", async () => {
    resumeCheckout.mockResolvedValue({ kind: "processing", provider: "stripe" });
    expect(await start()).toEqual({ kind: "processing" });
  });

  it("says checkout is unavailable when the club or the provider cannot take the payment", async () => {
    resumeCheckout.mockResolvedValue({ kind: "unavailable", provider: "stripe", reason: "provider_not_configured", statusUrl: "" });
    await expectSignupError(start(), "CHECKOUT_UNAVAILABLE");
    resumeCheckout.mockRejectedValue(new Error("stripe down"));
    await expectSignupError(start(), "CHECKOUT_UNAVAILABLE");
    db.tables.form_payment_methods = [{ club_id: CLUB_A, form_id: FORM_PAID, method_id: METHOD_MANUAL }];
    await expectSignupError(start(), "PAYMENT_METHODS_UNAVAILABLE");
  });
});
