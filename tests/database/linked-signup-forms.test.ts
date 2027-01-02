import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { Client } from "pg";
import WebSocket from "ws";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CLUB_IDS, USER_IDS } from "../fixtures/entities";
import { assertSafeTestEnvironment } from "../helpers/environment";
import { localPostgresConfig } from "../helpers/local-postgres";
import { createLocalClients, requirePlannedDatabase, type LocalClients } from "../helpers/supabase";

// SIGNUPS P10-1: the program and tryout pages, read as an anonymous visitor against the real database.
// onzio.forms stays closed to visitors; only the server's summary of an open, linked form reaches them.

vi.mock("@/lib/supabase", () => ({ supabase: {} }));

import { fetchProgramBySlug, fetchTryouts } from "@/lib/queries";
import { loadLinkedSignupForms, loadPublicSignupForm, submitPublicSignup } from "@/lib/signup-public-service";
import { submitSignupRequestSchema } from "@/lib/signups/public-contracts";
import { loadEditorSignupForms } from "@/lib/signups/linked-forms";

const sendEmail = vi.fn(async () => ({ status: "skipped", reason: "not in tests" }) as const);
const CLUB = CLUB_IDS.alpha;
const TODAY = "2027-03-01";
type AnonClient = Parameters<typeof fetchTryouts>[1];

let clients: LocalClients;
let formId: string;
let slug: string;
let programId: string;
let tryoutId: string;

async function must<T extends { error: { message: string } | null }>(query: PromiseLike<T>): Promise<T> {
  const result = await query;
  expect(result.error?.message).toBeUndefined();
  return result;
}

const loadForms: typeof loadLinkedSignupForms = (clubId, ids) =>
  loadLinkedSignupForms(clubId, ids, { schema: () => clients.service } as never);
const program = () => fetchProgramBySlug(CLUB, slug, clients.anon as unknown as AnonClient, loadForms);
const tryout = async () =>
  (await fetchTryouts(CLUB, clients.anon as unknown as AnonClient, TODAY, loadForms)).find((row) => row.id === tryoutId);
/** A staff session under RLS, signed with the local stack's own key. */
function signedIn(userId: string) {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const now = Math.floor(Date.now() / 1_000);
  const unsigned = `${encode({ alg: "HS256", typ: "JWT" })}.${encode({
    aud: "authenticated", exp: now + 3_600, iat: now, sub: userId, role: "authenticated", aal: "aal1",
    session_id: randomUUID(), amr: [{ method: "otp", timestamp: now }],
  })}`;
  const secret = process.env.SUPABASE_TEST_JWT_SECRET ?? "super-secret-jwt-token-with-at-least-32-characters-long";
  const token = `${unsigned}.${createHmac("sha256", secret).update(unsigned).digest("base64url")}`;
  return createClient(assertSafeTestEnvironment().supabaseUrl, process.env.SUPABASE_TEST_ANON_KEY ?? "local-anon-key-not-configured", {
    auth: { persistSession: false, autoRefreshToken: false },
    db: { schema: "onzio" },
    global: { headers: { Authorization: `Bearer ${token}` } },
    realtime: { transport: WebSocket as unknown as typeof globalThis.WebSocket },
  });
}
const editorForms = (userId: string) =>
  loadEditorSignupForms(signedIn(userId) as unknown as Parameters<typeof loadEditorSignupForms>[0], CLUB);
const publicForm = () => loadPublicSignupForm({ clubId: CLUB, formSlug: slug, client: { schema: () => clients.service } as never });
/**
 * Only submit_signup writes sign-ups for the app, so the test adds and removes its own row as the database
 * owner. Sign-up records refuse deletes outside a purge, hence the purge flag, which ends with the connection.
 */
const asOwner = async (sql: string, values: unknown[]) => {
  const db = new Client(localPostgresConfig());
  await db.connect();
  try {
    await db.query("select set_config('onzio.purging', 'true', false)");
    await db.query(sql, values);
  } finally {
    await db.end();
  }
};
const signUp = () => asOwner(
  `insert into onzio.signups (club_id, form_id, submission_id, participant_type, answers, contact_email, status_token_hash, spot_confirmed_at)
   values ($1, $2, $3, 'adult', '{}', 'family@example.test', $4, now())`,
  [CLUB, formId, randomUUID(), randomBytes(32).toString("hex")],
);

beforeEach(async () => {
  assertSafeTestEnvironment();
  clients = createLocalClients();
  await requirePlannedDatabase(clients.service);
  formId = randomUUID();
  programId = randomUUID();
  tryoutId = randomUUID();
  slug = `linked-${formId.slice(0, 8)}`;
  await must(clients.service.from("forms").insert({
    club_id: CLUB, id: formId, slug, title: "Linked form", status: "open", capacity: 1, collect_payment: true,
  }));
  await must(clients.service.from("form_prices").insert([
    { club_id: CLUB, form_id: formId, label: "Player", amount_cents: 4_000, active: true, position: 0 },
    { club_id: CLUB, form_id: formId, label: "Sibling", amount_cents: 2_500, active: true, position: 1 },
    { club_id: CLUB, form_id: formId, label: "Old price", amount_cents: 100, active: false, position: 2 },
  ]));
  await must(clients.service.from("programs").insert({
    club_id: CLUB, id: programId, slug, display_title: "Linked program", status: "active", registration_form_id: formId,
    external_cta_label: "Join", external_cta_href: "https://register.example.test/program",
  }));
  await must(clients.service.from("tryouts").insert({
    club_id: CLUB, id: tryoutId, headline: "Linked tryout", status: "open", registration_form_id: formId,
  }));
});

afterEach(async () => {
  await clients.service.from("tryouts").delete().eq("id", tryoutId);
  await clients.service.from("programs").delete().eq("id", programId);
  await asOwner("delete from onzio.signups where form_id = $1", [formId]);
  await clients.service.from("forms").delete().eq("id", formId);
});

describe("linked sign-up forms on the public pages", () => {
  it("shows visitors the open form without letting them read onzio.forms", async () => {
    const direct = await clients.anon.from("forms").select("id").eq("id", formId);
    expect(direct.data ?? []).toEqual([]);

    expect((await program())?.signupForm).toEqual({ href: `/signup/${slug}`, label: "Join", full: false });
    expect(await tryout()).toMatchObject({
      status: "open", costText: "From $25", signupForm: { href: `/signup/${slug}`, label: "Register now", full: false },
    });
  });

  it("says full once every spot is taken", async () => {
    await signUp();
    expect((await program())?.signupForm).toMatchObject({ full: true });
    expect(await tryout()).toMatchObject({ status: "closed", costText: "From $25", signupForm: { full: true } });
    expect(await publicForm()).toMatchObject({ status: "open", form: { isFull: true } });
  });

  it.each([
    ["closed", { status: "closed", closed_at: new Date().toISOString() }],
    ["draft", { status: "draft" }],
    ["archived", { status: "closed", closed_at: new Date().toISOString(), archived_at: new Date().toISOString() }],
  ])("does not offer a %s form, and falls back to the link", async (_name, change) => {
    await must(clients.service.from("forms").update(change).eq("id", formId));
    expect(await program()).toMatchObject({ signupForm: null, externalCta: { href: "https://register.example.test/program" } });
    expect((await tryout())?.signupForm).toBeNull();
  });

  it("closes the form's own page once both the program and the tryout stopped taking sign-ups", async () => {
    await must(clients.service.from("programs").update({ sign_ups_closed: true }).eq("id", programId));
    expect(await publicForm()).toMatchObject({ status: "open" });
    await must(clients.service.from("tryouts").update({ status: "closed" }).eq("id", tryoutId));
    expect(await publicForm()).toEqual({ status: "closed", form: { title: "Linked form" } });
  });

  it("returns the original sign-up to a retry sent after the close date, and still refuses a new one", async () => {
    // A free form with no limit, open until it is closed below.
    await must(clients.service.from("forms").update({ collect_payment: false, capacity: null }).eq("id", formId));
    await must(clients.service.from("form_fields").insert({
      club_id: CLUB, form_id: formId, field_key: "player_name", label: "Player name", field_type: "name", required: true, is_core: true,
    }));
    const send = (submissionId: string) => submitPublicSignup({
      clubId: CLUB, clubName: "Alpha FC", publicBaseUrl: "https://alpha.example.test",
      request: submitSignupRequestSchema.parse({
        formSlug: slug, submissionId, participantType: "adult", contactEmail: "family@example.test",
        answers: { player_name: "Pat Example" }, priceOptionId: null, paymentMethodId: null, inlineWaivers: [],
      }),
      client: { schema: () => clients.service } as never,
      sendConfirmationEmail: sendEmail,
    });
    const submissionId = randomUUID();
    const first = await send(submissionId);
    expect(first).toMatchObject({ httpStatus: 201, body: { alreadyExisted: false, spotStatus: "confirmed" } });

    await must(clients.service.from("forms").update({ closes_at: new Date(Date.now() - 60_000).toISOString() }).eq("id", formId));
    for (const stored of ["open", "closed"]) {
      // The daily job has not run yet, and then it has.
      if (stored === "closed") await must(clients.service.from("forms").update({ status: "closed", closed_at: new Date().toISOString() }).eq("id", formId));
      expect(await send(submissionId)).toMatchObject({
        httpStatus: 200, body: { signupId: first.body.signupId, alreadyExisted: true, spotStatus: "confirmed" },
      });
      await expect(send(randomUUID())).rejects.toMatchObject({ code: "FORM_NOT_OPEN" });
      // The database gives the same answer by itself, for a retry that arrives as the form closes.
      const direct = await clients.service.rpc("submit_signup", {
        p_club_id: CLUB, p_form_id: formId, p_submission_id: submissionId, p_participant_type: "adult", p_answers: { player_name: "Pat Example" },
        p_contact_email: "family@example.test", p_price_option_id: null, p_status_token_hash: randomBytes(32).toString("hex"), p_inline_waivers: [],
      });
      expect(direct.data).toMatchObject({ signup_id: first.body.signupId, already_existed: true });
    }
    expect((await clients.service.from("signups").select("id").eq("form_id", formId)).data).toHaveLength(1);
    expect(sendEmail).toHaveBeenCalledOnce();
  });

  it("says closed after the form's close date, and the day a form opens before it, when there is no other way to sign up", async () => {
    await must(clients.service.from("programs").update({ external_cta_label: "", external_cta_href: "" }).eq("id", programId));
    const at = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();
    await must(clients.service.from("forms").update({ closes_at: at(-1) }).eq("id", formId));
    expect(await tryout()).toMatchObject({ status: "closed", signupForm: null, signUpsOpenAt: null });
    expect(await program()).toMatchObject({ signUpsClosed: true, signupForm: null, signUpsOpenAt: null });

    const opensAt = at(5);
    await must(clients.service.from("forms").update({ opens_at: opensAt, closes_at: null }).eq("id", formId));
    for (const page of [await tryout(), await program()]) expect(Date.parse(page!.signUpsOpenAt!)).toBe(Date.parse(opensAt));
    expect(await tryout()).toMatchObject({ status: "upcoming", signupForm: null });
    // What both pages change to at that moment is what they show once the form is open.
    const onceOpen = { tryout: (await tryout())!.onceOpen, program: (await program())!.onceOpen };
    expect((await program())?.signUpsClosed).toBe(false);
    await must(clients.service.from("forms").update({ opens_at: at(-1) }).eq("id", formId));
    const open = await tryout();
    expect(onceOpen.tryout).toEqual({ status: "open", costText: open!.costText, signupForm: open!.signupForm });
    expect(open!.signupForm).toMatchObject({ full: false });
    expect(onceOpen.program).toEqual({ signupForm: (await program())!.signupForm });
    expect((await program())!.onceOpen).toBeNull();
  });

  it("lists the club's forms for its own staff and nobody else", async () => {
    await signUp();
    const own = await editorForms(USER_IDS.ownerAal2);
    expect(own.options).toContainEqual(expect.objectContaining({ id: formId, title: "Linked form", status: "open" }));
    expect(own.open[formId]).toMatchObject({ slug, full: true });
    expect([...own.open[formId].amountsCents].sort()).toEqual([2_500, 4_000]);
    expect(await editorForms(USER_IDS.unaffiliated)).toEqual({ open: {}, notOpen: {}, options: [] });
  });
});
