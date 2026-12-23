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
import { loadLinkedSignupForms, loadPublicSignupForm } from "@/lib/signup-public-service";
import { loadEditorSignupForms } from "@/lib/signups/linked-forms";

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

  it("lists the club's forms for its own staff and nobody else", async () => {
    await signUp();
    const own = await editorForms(USER_IDS.ownerAal2);
    expect(own.options).toContainEqual(expect.objectContaining({ id: formId, title: "Linked form", status: "open" }));
    expect(own.open[formId]).toMatchObject({ slug, full: true });
    expect([...own.open[formId].amountsCents].sort()).toEqual([2_500, 4_000]);
    expect(await editorForms(USER_IDS.unaffiliated)).toEqual({ open: {}, options: [] });
  });
});
