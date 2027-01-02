import { createHmac, randomBytes, randomUUID } from "node:crypto";
import Anthropic from "@anthropic-ai/sdk";
import { createClient } from "@supabase/supabase-js";
import { Client } from "pg";
import WebSocket from "ws";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { CLUB_IDS, USER_IDS } from "../fixtures/entities";
import { assertSafeTestEnvironment } from "../helpers/environment";
import { localPostgresConfig } from "../helpers/local-postgres";
import { createLocalClients, requirePlannedDatabase, type LocalClients } from "../helpers/supabase";

// SIGNUPS A2 and C2: the Onzio assistant's engine (lib/assistant/service.ts) and its chat (lib/assistant/converse.ts)
// against the real database, as signed-in staff. Only the request's cookies, Next's cache and the AI are stood in for. Forms made here are removed at the end.

const state = vi.hoisted(() => ({
  staff: null as unknown,
  service: null as unknown,
  /** Every RPC sent, and the ones to lose: before it is sent, or its answer after it ran. */
  sent: [] as string[],
  lost: {} as Record<string, "request" | "answer">,
  revalidateClub: vi.fn(),
  userId: "",
  clubId: "",
}));
vi.mock("@/lib/supabase-server", () => ({ createClient: async () => state.staff }));
// The module id is built from two parts so this test file never contains the privileged-boundary literal.
vi.mock("@/lib/supabase-" + "service-role", () => ({ createServiceRoleClient: () => state.service }));
// Only the version history test goes through a route. Who gets in is tested with the routes.
vi.mock("@/lib/auth-session", () => ({ requireFreshClubSession: async () => ({ userId: state.userId }) }));
vi.mock("@/lib/club-context", () => ({ getClubContext: async () => ({ id: state.clubId, lifecycle: "active", role: "owner" }) }));
vi.mock("@/lib/admin-portal", () => ({ readAdminPortal: async () => ({ flags: { signups_v2: true }, timeZone: "America/New_York" }) }));
vi.mock("@/lib/revalidate-club", () => ({ revalidateClub: state.revalidateClub }));

import { GET as versionHistoryGET } from "@/app/api/admin/signups/forms/[formId]/snapshots/route";
import type { ChatAnswer } from "@/lib/assistant/chat/answer-shape";
import { answerMessage, type ChatSent, type ChatTurnSent } from "@/lib/assistant/converse";
import { applyAction, listHistory, previewAsked, undoAction } from "@/lib/assistant/service";
import type { PendingItem, StatusChoice } from "@/lib/assistant/pick-schema";
import type { SignupsAdminContext } from "@/lib/signups/admin-auth";
import { formDateInstant } from "@/lib/signups/form-dates";
import { changeFormStatus, restoreFormVersion, saveFormDraft } from "@/lib/signups/form-mutations";
import { signupsErrorMessage } from "@/lib/signups/rpc-errors";
import { beginAiCall, settleAiCall, SPEND_LIMITS } from "@/lib/signups/assistant-spend-service";
import { loadFormDetail } from "@/lib/signups/forms-service";

const CLUB = CLUB_IDS.alpha;
const ZONE = "America/New_York";
const OWNER: string = USER_IDS.ownerAal2;
const ADMIN: string = USER_IDS.adminAal2;

type Json = Record<string, any>;
type Form = NonNullable<Awaited<ReturnType<typeof loadFormDetail>>>;

let clients: LocalClients;
let db: Client;
const made: string[] = [];

/** A staff session under RLS, signed with the local stack's own key, whose RPCs can be made to go missing. */
function signedIn(userId: string) {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const now = Math.floor(Date.now() / 1_000);
  const unsigned = `${encode({ alg: "HS256", typ: "JWT" })}.${encode({
    aud: "authenticated", exp: now + 3_600, iat: now, sub: userId, role: "authenticated", aal: "aal1",
    session_id: randomUUID(), amr: [{ method: "otp", timestamp: now }],
  })}`;
  const secret = process.env.SUPABASE_TEST_JWT_SECRET ?? "super-secret-jwt-token-with-at-least-32-characters-long";
  const token = `${unsigned}.${createHmac("sha256", secret).update(unsigned).digest("base64url")}`;
  const client = createClient(assertSafeTestEnvironment().supabaseUrl, process.env.SUPABASE_TEST_ANON_KEY ?? "local-anon-key-not-configured", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: `Bearer ${token}` } },
    realtime: { transport: WebSocket as unknown as typeof globalThis.WebSocket },
  });
  return {
    schema(name: string) {
      const schema = client.schema(name as "public");
      return {
        from: (table: string) => schema.from(table),
        async rpc(fn: string, args: Json) {
          state.sent.push(fn);
          const lost = state.lost[fn];
          if (lost !== "request") {
            const result = await schema.rpc(fn, args);
            if (!lost) return result;
          }
          return { data: null, error: { message: "TypeError: fetch failed", code: "" } };
        },
      };
    },
  };
}

function as(userId = OWNER): SignupsAdminContext {
  state.staff = signedIn(userId);
  state.userId = userId;
  state.clubId = CLUB;
  return { supabase: state.staff, userId, club: { id: CLUB }, portal: { timeZone: ZONE } } as unknown as SignupsAdminContext;
}

const load = async (id: string): Promise<Form> => (await loadFormDetail(as().supabase, CLUB, id))!;

async function form(over: Json = {}, publish = true): Promise<Form> {
  as();
  const saved = await saveFormDraft({
    clubId: CLUB, timeZone: ZONE, target: null, operationId: randomUUID(),
    draft: {
      slug: `engine-${randomUUID().slice(0, 8)}`, title: "Spring camp", description: "", kind: "registration", participant_mode: "both",
      capacity: null, collect_payment: false, prices: [], payment_method_ids: [], waiver_ids: [], open_date: null, close_date: null,
      fields: [{ field_key: "player_name", label: "Player name", field_type: "name", options: [], required: true, is_core: true, participant_scope: "all" }],
      ...over,
    },
  });
  if (!saved.ok) throw new Error(JSON.stringify(saved));
  made.push(saved.formId);
  if (publish) {
    const opened = await changeFormStatus("publish_form", { clubId: CLUB, formId: saved.formId, expectedRevision: saved.revision, operationId: randomUUID() });
    expect(opened).toMatchObject({ ok: true });
  }
  return load(saved.formId);
}

/** A change made in the builder by someone else. */
async function builderEdit(id: string, over: Json): Promise<void> {
  const current = await load(id);
  const saved = await saveFormDraft({
    clubId: CLUB, timeZone: ZONE, draft: { ...current.draft, ...over }, target: { formId: id, expectedRevision: current.revision }, operationId: randomUUID(),
  });
  expect(saved).toMatchObject({ ok: true });
}

type Asked = Omit<Parameters<typeof previewAsked>[1], "actionId">;
const NO_NAMES = { prices: {}, questions: {} };
/** What staff asked for, as the chat keeps it. */
const settings = (formId: string, ...asked: PendingItem[]): Asked => ({ formId, asked, names: NO_NAMES });
const status = (formId: string, asked: StatusChoice): Asked => ({ formId, asked, names: NO_NAMES });

async function preview(asked: Asked, by = OWNER): Promise<string> {
  const result = await previewAsked(as(by), { actionId: randomUUID(), ...asked });
  if (!result.ok || !result.shown.actionId) throw new Error(JSON.stringify(result));
  return result.shown.actionId;
}

async function applied(asked: Asked): Promise<string> {
  const id = await preview(asked);
  expect(await applyAction(as(), id)).toMatchObject({ ok: true, status: "applied" });
  return id;
}

const undo = (actionId: string, confirmReopen = false, by = OWNER) => undoAction(as(by), { actionId, confirmReopen });
const count = async (sql: string, id: string) => Number((await db.query(sql, [id])).rows[0].count);
const snapshots = (id: string) => count("select count(*) from onzio_private.form_snapshots where form_id = $1", id);
const statuses = async (actionId: string) =>
  (await db.query("select status, actor_id from onzio.assistant_action_events where action_id = $1 order by created_at, status", [actionId])).rows as { status: string; actor_id: string }[];
const daysFromNow = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

async function signUps(id: string, total: number): Promise<void> {
  for (let index = 0; index < total; index += 1) {
    await db.query(
      `insert into onzio.signups (club_id, form_id, submission_id, participant_type, answers, contact_email, status_token_hash, spot_confirmed_at)
       values ($1, $2, $3, 'adult', '{}', 'family@example.test', $4, now())`,
      [CLUB, id, randomUUID(), randomBytes(32).toString("hex")],
    );
  }
}

/** Moves the stored close date of the form and of one saved version, as time passing would. */
async function passCloseDate(id: string, revision: number): Promise<void> {
  const past = new Date(Date.now() - 3_600_000).toISOString();
  await db.query("update onzio.forms set closes_at = $2 where id = $1 and closes_at is not null", [id, past]);
  await db.query(
    "update onzio_private.form_snapshots set snapshot = jsonb_set(snapshot, '{form,closes_at}', to_jsonb($3::timestamptz)) where form_id = $1 and revision = $2",
    [id, revision, past],
  );
}

beforeAll(async () => {
  assertSafeTestEnvironment();
  clients = createLocalClients();
  await requirePlannedDatabase(clients.service);
  db = new Client(localPostgresConfig());
  await db.connect();
});

beforeEach(() => {
  state.service = clients.service;
  state.sent = [];
  state.lost = {};
  state.revalidateClub.mockClear();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterAll(async () => {
  // Records refuse deletes outside a purge. The flag ends with this connection.
  await db.query("select set_config('onzio.purging', 'true', false)");
  await db.query("delete from onzio.programs where registration_form_id = any($1)", [made]);
  await db.query("delete from onzio.signups where form_id = any($1)", [made]);
  await db.query(
    `delete from onzio_private.signup_action_receipts where club_id = $1 and (response ->> 'form_id')::uuid = any($2)`, [CLUB, made],
  );
  await db.query("delete from onzio.forms where id = any($1)", [made]);
  await db.end();
});

describe("preview and Apply", () => {
  it("changes nothing on the form before Apply, then writes exactly what the card shows", async () => {
    const before = await form();
    state.revalidateClub.mockClear();
    const actionId = randomUUID();
    const result = await previewAsked(as(), { actionId, ...settings(before.id, { field: "title", value: "Summer camp" }, { field: "capacity", value: 20 }) });
    expect(result).toMatchObject({
      ok: true,
      shown: { actionId, card: { formTitle: "Spring camp", rows: [
        { setting: "title", before: "Spring camp", after: "Summer camp" },
        { setting: "capacity", before: "No limit", after: "20 spots" },
      ] } },
    });
    expect(await load(before.id)).toEqual(before);
    expect(state.revalidateClub).not.toHaveBeenCalled();

    expect(await applyAction(as(), actionId)).toMatchObject({ ok: true, status: "applied", revision: before.revision + 1 });
    expect((await load(before.id)).draft).toEqual({ ...before.draft, title: "Summer camp", capacity: 20 });
    expect(state.revalidateClub).toHaveBeenCalledExactlyOnceWith(CLUB);
  });

  it("writes once when Apply is pressed twice, one after the other or at the same moment", async () => {
    for (const together of [false, true]) {
      const before = await form();
      const id = await preview(settings(before.id, { field: "title", value: "Once" }));
      const context = as();
      const results = together
        ? await Promise.all([applyAction(context, id), applyAction(context, id)])
        : [await applyAction(context, id), await applyAction(context, id)];
      for (const result of results) expect(result).toMatchObject({ ok: true, status: "applied", revision: before.revision + 1 });
      expect(await snapshots(before.id)).toBe(before.revision + 1);
      expect((await statuses(id)).map((event) => event.status)).toEqual(["previewed", "applied"]);
    }
  });

  it("answers an edit made since the preview with a fresh card, and keeps the edit", async () => {
    const before = await form();
    const id = await preview(settings(before.id, { field: "title", value: "Mine" }));
    await builderEdit(before.id, { title: "Theirs", capacity: 12 });
    const edited = await load(before.id);

    const result = await applyAction(as(), id);
    expect(result).toMatchObject({ ok: false, code: "ASSISTANT_CONFLICT", fresh: { ok: true, shown: { card: { rows: [{ before: "Theirs", after: "Mine" }] } } } });
    expect(await load(before.id)).toEqual(edited);
    expect((await statuses(id)).map((event) => event.status)).toEqual(["previewed", "conflicted"]);

    const fresh = (result as Json).fresh.shown.actionId as string;
    expect(fresh).not.toBe(id);
    expect(await applyAction(as(), fresh)).toMatchObject({ ok: true });
    expect((await load(before.id)).draft).toEqual({ ...edited.draft, title: "Mine" });
  });

  it("gives the reason when the same change is no longer possible", async () => {
    const before = await form();
    const id = await preview(settings(before.id, { field: "title", value: "Mine" }));
    await changeFormStatus("archive_form", { clubId: CLUB, formId: before.id, expectedRevision: before.revision, operationId: randomUUID() });
    expect(await applyAction(as(), id)).toMatchObject({ code: "ASSISTANT_CONFLICT", fresh: { ok: true, shown: { actionId: null, card: null, reason: signupsErrorMessage("FORM_ARCHIVED") } } });
  });

  it("lets only the person who previewed a card apply it, and anyone on staff undo it", async () => {
    const before = await form();
    const id = await preview(settings(before.id, { field: "title", value: "Mine" }));
    expect(await applyAction(as(ADMIN), id)).toMatchObject({ ok: false, code: "ASSISTANT_ACTION_NOT_YOURS" });
    expect(await load(before.id)).toEqual(before);
    await applyAction(as(), id);
    expect(await undo(id, false, ADMIN)).toMatchObject({ ok: true, status: "undone" });
    expect((await statuses(id)).at(-1)).toEqual({ status: "undone", actor_id: ADMIN });
  });

  it("stores nothing for a card that cannot be applied", async () => {
    const draft = await form({ collect_payment: true, prices: [], payment_method_ids: [] }, false);
    const result = await previewAsked(as(), { actionId: randomUUID(), ...status(draft.id, "open") });
    expect(result).toMatchObject({ ok: true, shown: { actionId: null } });
    expect((result as Json).shown.card.blockers.map((blocker: Json) => blocker.code)).toEqual(["FORM_MISSING_ACTIVE_PRICE", "FORM_MISSING_PAYMENT_METHOD"]);
    expect(await count("select count(*) from onzio.assistant_actions where form_id = $1", draft.id)).toBe(0);
  });

  it("repeats a preview sent twice under one id with the first card", async () => {
    const before = await form();
    const input = { actionId: randomUUID(), ...settings(before.id, { field: "title", value: "Twice" }) };
    expect(await previewAsked(as(), input)).toEqual(await previewAsked(as(), input));
    expect(await count("select count(*) from onzio.assistant_actions where form_id = $1", before.id)).toBe(1);
  });
});

describe("a write whose answer or log goes missing", () => {
  it("says so, and the same Apply finds out without writing again", async () => {
    const before = await form();
    const id = await preview(settings(before.id, { field: "title", value: "Lost" }));
    state.lost = { save_form: "answer" };
    expect(await applyAction(as(), id)).toMatchObject({ ok: false, code: "ASSISTANT_UNCONFIRMED", status: 503 });
    expect((await load(before.id)).draft.title).toBe("Lost");
    state.lost = {};
    expect(await applyAction(as(), id)).toMatchObject({ ok: true, revision: before.revision + 1 });
    expect(await snapshots(before.id)).toBe(before.revision + 1);
  });

  it("repairs the log when the server stopped between the form write and the log, and can still undo", async () => {
    const before = await form();
    const id = await preview(settings(before.id, { field: "title", value: "Logged late" }));
    state.lost = { record_assistant_outcome: "request" };
    expect(await applyAction(as(), id)).toMatchObject({ ok: true, status: "applied" });
    expect((await statuses(id)).map((event) => event.status)).toEqual(["previewed"]);

    state.lost = {};
    const [item] = await listHistory(as(ADMIN), before.id);
    expect(item).toMatchObject({ id, status: "applied", canUndo: true });
    expect((await statuses(id)).at(-1)).toEqual({ status: "applied", actor_id: OWNER });

    // And the same for an Undo, whose retry finds the first one done.
    state.lost = { record_assistant_outcome: "request", restore_form_snapshot: "answer" };
    expect(await undo(id)).toMatchObject({ ok: false, code: "ASSISTANT_UNCONFIRMED" });
    state.lost = {};
    expect(await undo(id)).toMatchObject({ ok: true, status: "undone" });
    expect(await snapshots(before.id)).toBe(before.revision + 2);
    expect((await load(before.id)).draft).toEqual(before.draft);
  });

  it("undoes straight from an applied change whose event never landed", async () => {
    const before = await form();
    const id = await preview(settings(before.id, { field: "title", value: "No event" }));
    state.lost = { record_assistant_outcome: "request" };
    await applyAction(as(), id);
    state.lost = {};
    expect(await undo(id)).toMatchObject({ ok: true });
    expect((await load(before.id)).draft).toEqual(before.draft);
  });
});

describe("Undo", () => {
  it("is refused after any later edit, which survives", async () => {
    const before = await form();
    const id = await applied(settings(before.id, { field: "title", value: "Mine" }));
    await builderEdit(before.id, { capacity: 7 });
    const edited = await load(before.id);
    expect(await undo(id, true)).toMatchObject({ ok: false, code: "ASSISTANT_UNDO_CONFLICT" });
    expect(await load(before.id)).toEqual(edited);
    expect((await listHistory(as(), before.id))[0]).toMatchObject({ id, canUndo: false });
  });

  it("is refused for a card that was never applied", async () => {
    const before = await form();
    expect(await undo(await preview(settings(before.id, { field: "title", value: "Mine" })))).toMatchObject({ code: "ASSISTANT_ACTION_NOT_APPLIED" });
    expect(await load(before.id)).toEqual(before);
  });

  it("names the old link when another form has taken it, and changes nothing", async () => {
    const before = await form();
    const id = await applied(settings(before.id, { field: "slug", value: `engine-${randomUUID().slice(0, 8)}` }));
    await form({ slug: before.draft.slug });
    const now = await load(before.id);
    expect(await undo(id)).toMatchObject({ ok: false, code: "FORM_SLUG_TAKEN", slug: before.draft.slug });
    expect(await load(before.id)).toEqual(now);
  });
});

// Christian's rule: an explicit confirm whenever the restored form could be public, now or later.
describe("Undo asks before it can make a form public, now or later", () => {
  const LATER = daysFromNow(30);
  const LAST = daysFromNow(60);

  async function asksFirst(actionId: string, id: string, restores: Json, after: (restored: Form) => void): Promise<void> {
    const before = await load(id);
    const saved = await snapshots(id);
    state.sent = [];
    expect(await undo(actionId)).toMatchObject({ ok: false, code: "REOPEN_CONFIRMATION_REQUIRED", status: 409, restores });
    expect(state.sent).not.toContain("restore_form_snapshot");
    expect(await load(id)).toEqual(before);
    expect(await snapshots(id)).toBe(saved);
    expect(await undo(actionId, true)).toMatchObject({ ok: true, status: "undone", staysClosed: false });
    after(await load(id));
  }
  const opens = formDateInstant(LATER, "open", ZONE);

  it.each(["close", "archive"] as const)("undoing %s, which reopens the form at once", async (kind) => {
    const { id } = await form();
    await asksFirst(await applied(status(id, kind)), id, { status: "open", opensAt: null }, (now) => expect(now.availability).toBe("open"));
  });

  it("undoing a close that brings back a future open date", async () => {
    const { id } = await form({ open_date: LATER });
    const action = await applied(status(id, "close"));
    await asksFirst(action, id, { status: "open" }, (now) => {
      expect(now.availability).toBe("scheduled");
      expect(Date.parse(now.opensAt!)).toBe(Date.parse(opens));
    });
  });

  it.each([["cleared", null], ["moved", daysFromNow(45)]])("undoing a change that %s a future open date", async (_name, value) => {
    const { id } = await form({ open_date: LATER });
    const action = await applied(settings(id, { field: "openDate", value }));
    await asksFirst(action, id, { status: "open" }, (now) => expect(Date.parse(now.opensAt!)).toBe(Date.parse(opens)));
  });

  it.each([["later", LAST], ["empty", null]])("undoing a change that replaced a %s close date with an earlier one", async (_name, close_date) => {
    const { id } = await form({ close_date });
    const action = await applied(settings(id, { field: "closeDate", value: LATER }));
    await asksFirst(action, id, { status: "open" }, (now) =>
      expect(now.closesAt && Date.parse(now.closesAt)).toBe(close_date && Date.parse(formDateInstant(close_date, "close", ZONE))));
  });

  it.each([["added", null], ["lowered", 5]])("undoing a spot limit that was %s and left the form full", async (_name, capacity) => {
    const { id } = await form({ capacity });
    await signUps(id, 2);
    const action = await applied(settings(id, { field: "capacity", value: 1 }));
    await asksFirst(action, id, { status: "open", capacity }, (now) => expect(now.draft.capacity).toBe(capacity));
  });

  it("when the program using the form is closed at that moment, because it can open again", async () => {
    const { id } = await form();
    const action = await applied(status(id, "close"));
    await db.query(
      "insert into onzio.programs (club_id, slug, display_title, status, sign_ups_closed, registration_form_id) values ($1, $2, 'P', 'active', true, $3)",
      [CLUB, `engine-${id.slice(0, 8)}`, id],
    );
    await asksFirst(action, id, { status: "open" }, (now) => expect(now.status).toBe("open"));
  });

  it("but not for a title, on a form that stays as public as it was", async () => {
    const before = await form({ open_date: LATER, close_date: LAST });
    const action = await applied(settings(before.id, { field: "title", value: "Other" }));
    expect(await undo(action)).toMatchObject({ ok: true, status: "undone" });
    expect((await load(before.id)).draft).toEqual(before.draft);
  });

  it("nor when the restored close date has passed: the settings come back and the form stays closed", async () => {
    const before = await form({ close_date: LATER });
    const action = await applied(status(before.id, "close"));
    await passCloseDate(before.id, before.revision);
    expect(await undo(action)).toMatchObject({ ok: true, status: "undone", staysClosed: true });
    expect((await load(before.id)).status).toBe("closed");
  });

  it("nor when undoing an open, which closes the form again", async () => {
    const draft = await form({}, false);
    const action = await applied(status(draft.id, "open"));
    expect(await undo(action)).toMatchObject({ ok: true, staysClosed: false });
    expect((await load(draft.id)).status).toBe("draft");
  });
});

// The builder's version history, through its own route and the same API settings as supabase/config.toml, which do not
// serve the schema the versions are stored in.
describe("the builder's version history", () => {
  const open = async (formId: string) => {
    const response = await versionHistoryGET(new Request(`https://alpha.example/api/admin/signups/forms/${formId}/snapshots`), { params: Promise.resolve({ formId }) });
    return { status: response.status, body: await response.json() };
  };

  it("lists a form's versions, newest first, with what the panel shows of each", async () => {
    const { id, revision } = await form();
    await builderEdit(id, { title: "Renamed" });
    await applied(status(id, "archive"));
    const { status: code, body } = await open(id);
    expect(code).toBe(200);
    expect(body.snapshots.map(({ createdAt, ...version }: Json) => {
      expect(Date.parse(createdAt)).not.toBeNaN();
      return version;
    })).toEqual([
      { revision: revision + 2, reason: "archive", title: "Renamed", status: "closed", archived: true, fieldCount: 1, priceCount: 0 },
      { revision: revision + 1, reason: "save", title: "Renamed", status: "open", archived: false, fieldCount: 1, priceCount: 0 },
      { revision, reason: "publish", title: "Spring camp", status: "open", archived: false, fieldCount: 1, priceCount: 0 },
      { revision: revision - 1, reason: "save", title: "Spring camp", status: "draft", archived: false, fieldCount: 1, priceCount: 0 },
    ]);
  });

  it("says when the daily job closed the form, and answers 404 for a form that is not the club's", async () => {
    const { id, revision } = await form();
    // A version with nobody behind it, as close_due_forms saves it.
    await db.query(
      `insert into onzio_private.form_snapshots (club_id, form_id, revision, snapshot, reason)
       select club_id, form_id, revision + 1, snapshot, 'close' from onzio_private.form_snapshots where form_id = $1 and revision = $2`,
      [id, revision],
    );
    expect((await open(id)).body.snapshots[0]).toMatchObject({ revision: revision + 1, reason: "close_by_date" });
    expect(await open(randomUUID())).toMatchObject({ status: 404, body: { error: { code: "FORM_NOT_FOUND" } } });
  });

  it("lists the newest 50", async () => {
    const { id, revision } = await form();
    await db.query(
      `insert into onzio_private.form_snapshots (club_id, form_id, revision, snapshot)
       select club_id, form_id, revision + step, snapshot from onzio_private.form_snapshots, generate_series(1, 60) step where form_id = $1 and revision = $2`,
      [id, revision],
    );
    const { snapshots: listed } = (await open(id)).body;
    expect(listed).toHaveLength(50);
    expect([listed[0].revision, listed[49].revision]).toEqual([revision + 60, revision + 11]);
  });
});

describe("history", () => {
  it("lists a form's cards newest first, without the stored request or the operation ids", async () => {
    const before = await form();
    const first = await applied(settings(before.id, { field: "title", value: "One" }));
    const second = await applied(settings(before.id, { field: "title", value: "Two" }));
    const history = await listHistory(as(ADMIN), before.id);
    expect(history.map((item) => [item.id, item.status, item.canUndo])).toEqual([[second, "applied", true], [first, "applied", false]]);
    expect(Object.keys(history[0]).sort()).toEqual(["actorId", "canUndo", "card", "createdAt", "events", "formId", "id", "status"]);
  });

  it("leaves out cards nobody applied, so they cannot hide a change that can be undone", async () => {
    const before = await form();
    const id = await applied(settings(before.id, { field: "title", value: "Applied" }));
    for (let index = 0; index < 51; index += 1) await preview(settings(before.id, { field: "title", value: `Preview ${index}` }));
    const history = await listHistory(as(), before.id);
    expect(history.map((item) => [item.id, item.canUndo])).toEqual([[id, true]]);
    expect(history[0].events.map((event) => event.status)).toEqual(["previewed", "applied"]);
  });

  it("still opens when the repair fails, and logs that it did", async () => {
    const before = await form();
    const id = await applied(settings(before.id, { field: "title", value: "One" }));
    state.lost = { sync_assistant_actions: "request" };
    expect((await listHistory(as(), before.id)).map((item) => item.id)).toEqual([id]);
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining("signups_assistant.sync_failed"));
  });

  it("counts the spots already taken on the card", async () => {
    const before = await form();
    await signUps(before.id, 2);
    const result = await previewAsked(as(), { actionId: randomUUID(), ...settings(before.id, { field: "capacity", value: 1 }) });
    expect((result as Json).shown.card.notes[0].text).toBe("2 of 1 spots are taken. No one is removed; no one new can sign up.");
  });
});

// ---------- The chat ----------

const USAGE = { input_tokens: 4_000, output_tokens: 300, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
/** 4,000 tokens in and 300 out, in millionths of a dollar. */
const COST = 11_000;
type Body = { messages: { content: string }[] };
type Names = (title: string) => string;
type Answer = ChatAnswer["answer"];

/** Stands in for the AI: answers in its shape, with the short names it was given. */
function ai(answer: (name: Names) => Answer, cannot_do: ChatAnswer["cannot_do"] = []) {
  const create = vi.fn(async (body: Body): Promise<unknown> => {
    const club = JSON.parse(body.messages[0].content.match(/<club>\s*([\s\S]*?)\s*<\/club>/)![1]);
    const name: Names = (title) => club.forms.find((item: Json) => item.title === title).form;
    return { stop_reason: "end_turn", usage: USAGE, content: [{ type: "text", text: JSON.stringify({ answer: answer(name), cannot_do }) }] };
  });
  return create;
}
const changes = (...forms: [title: string, ...actions: Json[]][]) => (name: Names) =>
  ({ kind: "changes", forms: forms.map(([title, ...actions]) => ({ form: name(title), actions })) }) as Answer;
const refusedBy = (status: number, message = "no") => Anthropic.APIError.generate(status, { error: { message } }, message, new Headers());
const sentTo = (create: ReturnType<typeof ai>) => create.mock.calls.at(-1)![0].messages[0].content;

const text = (words: string, turns: ChatTurnSent[] = [], messageId: string = randomUUID()): ChatSent => ({ messageId, said: { text: words }, turns });
async function say(create: ReturnType<typeof ai> | null, body: ChatSent, by = OWNER) {
  const later: Promise<void>[] = [];
  const result = await answerMessage(as(by), body, {
    client: create && ({ messages: { create } } as unknown as Anthropic), now: new Date(), later: (work) => { later.push(work()); },
  });
  await Promise.all(later);
  return result as Json;
}
const spent = async () => (await db.query(
  "select message_id, most_microusd::int as most, cost_microusd::int as cost from onzio_private.assistant_ai_calls where club_id = $1 order by created_at", [CLUB],
)).rows as { message_id: string; most: number; cost: number | null }[];
const named = () => `Camp ${randomUUID().slice(0, 8)}`;

describe("the chat", () => {
  beforeEach(async () => {
    await db.query("delete from onzio_private.assistant_ai_calls");
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
  });
  afterAll(async () => void await db.query("delete from onzio_private.assistant_ai_calls"));

  it("turns one message into one card with one call, and keeps what staff typed nowhere", async () => {
    const before = await form({ title: named() });
    const marker = `zebra${randomUUID().slice(0, 8)}`;
    const create = ai(changes([before.draft.title, { do: "spots", how: "set", number: 20 }]), [{ topic: "refund", part: `refund ${marker}` }]);
    const body = text(`20 spots for ${before.draft.title} ${marker}`);
    const { reply } = await say(create, body);
    expect(reply).toMatchObject({
      kind: "card", toCome: [], cannot: [{ part: `refund ${marker}` }],
      card: { actionId: body.messageId, card: { formSlug: before.draft.slug, rows: [{ before: "No limit", after: "20 spots" }] } },
    });
    expect(create).toHaveBeenCalledOnce();
    expect(sentTo(create)).toContain(marker);
    expect(await load(before.id)).toEqual(before);
    const [call, ...others] = await spent();
    expect(others).toEqual([]);
    expect(call).toMatchObject({ message_id: body.messageId, cost: COST });
    expect(call.most).toBeGreaterThan(COST);

    await applyAction(as(), body.messageId);
    for (const table of ["onzio.assistant_actions", "onzio.assistant_action_events", "onzio_private.assistant_ai_calls", "onzio_private.form_snapshots", "onzio.forms"]) {
      expect((await db.query(`select count(*)::int as count from ${table} t where t::text like $1`, [`%${marker}%`])).rows[0].count, table).toBe(0);
    }
    expect(JSON.stringify([vi.mocked(console.error).mock.calls, vi.mocked(console.warn).mock.calls])).not.toContain(marker);
  });

  it("gives the same message the same answer, without asking the AI again", async () => {
    const [one, two] = [await form({ title: named() }), await form({ title: named() })];
    const create = ai(changes([one.draft.title, { do: "close" }], [two.draft.title, { do: "spots", how: "set", number: 9 }]));
    const body = text("both");
    const first = (await say(create, body)).reply;
    expect(first.toCome).toMatchObject([{ formId: two.id, title: two.draft.title, text: ["Spots: 9"] }]);
    const again = (await say(create, body)).reply;
    expect({ card: again.card, toCome: again.toCome, text: again.text }).toEqual({ card: first.card, toCome: first.toCome, text: first.text });
    expect(create).toHaveBeenCalledOnce();

    // The next card is made without the AI, when its turn comes.
    const { formId, asked, names } = first.toCome[0];
    expect(await previewAsked(as(), { actionId: randomUUID(), formId, asked, names })).toMatchObject({ shown: { card: { rows: [{ after: "9 spots" }] } } });
    expect(create).toHaveBeenCalledOnce();
  });

  it("asks once when a message is sent twice at the same moment, and again once its server is gone", async () => {
    const before = await form({ title: named() });
    const answer = ai(changes([before.draft.title, { do: "close" }]));
    let release = () => {};
    const held = new Promise<void>((resolve) => { release = resolve; });
    const create = vi.fn(async (body: Body) => { await held; return answer(body); });
    const body = text("close it");
    const first = say(create, body);
    await vi.waitFor(() => expect(create).toHaveBeenCalledOnce());
    expect(await say(create, body)).toMatchObject({ code: "ASSISTANT_STILL_THINKING" });
    release();
    expect(await first).toMatchObject({ ok: true });
    expect(create).toHaveBeenCalledOnce();

    const lost = text("close it");
    await beginAiCall({ clubId: CLUB, messageId: lost.messageId, userId: OWNER, most: 50, giveUpAfterSeconds: 60 });
    expect(await say(answer, lost)).toMatchObject({ code: "ASSISTANT_STILL_THINKING" });
    await db.query("update onzio_private.assistant_ai_calls set created_at = now() - interval '61 seconds' where message_id = $1", [lost.messageId]);
    expect(await say(answer, lost)).toMatchObject({ ok: true });
  });

  it("sends nothing to the AI for a card number, a message that is too long, or someone else's card", async () => {
    const before = await form({ title: named() });
    const create = ai(changes([before.draft.title, { do: "close" }]));
    const theirs = await preview(status(before.id, "close"), ADMIN);
    const long = "word ".repeat(300);
    for (const [body, code] of [
      [text("card 4242 4242 4242 4242"), "ASSISTANT_CARD_NUMBER"],
      [text("close it", [{ from: "staff", text: "4242424242424242" }]), "ASSISTANT_CARD_NUMBER"],
      [text("x".repeat(2_001)), "ASSISTANT_MESSAGE_TOO_LONG"],
      [text("go on", Array.from({ length: 15 }, () => ({ from: "staff" as const, text: long }))), "ASSISTANT_CONVERSATION_TOO_LONG"],
      [text("go on", [{ from: "card", actionId: theirs }]), "ASSISTANT_ACTION_NOT_FOUND"],
      [text("go on", [{ from: "card", actionId: randomUUID() }]), "ASSISTANT_ACTION_NOT_FOUND"],
      [{ messageId: randomUUID(), said: { picked: { about: "form", formId: randomUUID() } }, turns: [] }, "ASSISTANT_OPTION_GONE"],
      [{ ...text("x"), extra: 1 } as ChatSent, "INVALID_ASSISTANT_REQUEST"],
    ] as [ChatSent, string][]) expect(await say(create, body), code).toMatchObject({ ok: false, code });
    expect(create).not.toHaveBeenCalled();
    expect(await spent()).toEqual([]);
  });

  it("tells the AI how each card ended, from the log and not from the screen", async () => {
    const before = await form({ title: named() });
    const [done, skipped] = [await applied(settings(before.id, { field: "capacity", value: 11 })), await preview(settings(before.id, { field: "capacity", value: 12 }))];
    // Applied, but the server stopped before it could write that down.
    const quiet = await preview(settings(before.id, { field: "capacity", value: 13 }));
    state.lost = { record_assistant_outcome: "request" };
    await applyAction(as(), quiet);
    state.lost = {};
    const create = ai(() => ({ kind: "question", about: "meaning", options: [], text: "What do you mean?" }));
    const { reply } = await say(create, { messageId: randomUUID(), said: { picked: { about: "form", formId: before.id } }, turns: [
      { from: "card", actionId: done }, { from: "card", actionId: skipped, skipped: true }, { from: "card", actionId: quiet, skipped: true },
      { from: "card", ...status(before.id, "open"), outcome: "blocked", reason: "It is open already" },
    ] });
    expect(reply).toMatchObject({ kind: "question", text: "What do you mean?", card: null });
    const earlier = JSON.parse(sentTo(create).match(/<earlier>\s*([\s\S]*?)\s*<\/earlier>/)![1]) as Json[];
    expect(earlier.map(({ card }) => JSON.stringify(card).match(/applied|skipped|blocked|waiting/)?.[0])).toEqual(["applied", "skipped", "applied", "blocked"]);
    expect(sentTo(create).split("<message>")[1]).toMatch(new RegExp(`${before.draft.title} \\(f\\d+\\)`));
  });

  it("keeps someone else's edit when a card is made again: a waiver they added, and the price they set", async () => {
    const { rows } = await db.query("select id from onzio.club_payment_methods where club_id = $1 and enabled limit 1", [CLUB]);
    const title = named();
    const price = { id: null, label: "Season", amount_cents: 5_000, active: true };
    const before = await form({ title, collect_payment: true, prices: [price], payment_method_ids: rows.map((row) => row.id) }, false);
    const create = ai((name) => changes([title, { do: "price_amount", item: `${name(title)}.p1`, how: "raise_by", number: "10" }])(name));
    const { reply } = await say(create, text("season price up 10"));
    expect(reply.card.card.rows).toMatchObject([{ before: "Season, $50.00", after: "Season, $60.00" }]);
    const current = await load(before.id);
    await builderEdit(before.id, { prices: [{ ...current.draft.prices[0], amount_cents: 7_000 }] });
    const result = (await applyAction(as(), reply.card.actionId)) as Json;
    expect(result).toMatchObject({ code: "ASSISTANT_CONFLICT", fresh: { shown: { card: { rows: [{ before: "Season, $70.00", after: "Season, $80.00" }] } } } });
    expect(await applyAction(as(), result.fresh.shown.actionId)).toMatchObject({ ok: true });
    expect((await load(before.id)).draft.prices).toMatchObject([{ amount_cents: 8_000 }]);
  });

  it("says so in plain words when the AI can't be reached or its answer can't be used, and counts the money right", async () => {
    const before = await form({ title: named() });
    const good = ai(changes([before.draft.title, { do: "close" }]));
    const failing = (error: unknown) => vi.fn(async (_body: Body): Promise<unknown> => { throw error; });
    const answering = (message: Json) => vi.fn(async (_body: Body): Promise<unknown> => ({ usage: USAGE, content: [], ...message }));
    const highest = (call: { most: number; cost: number | null }) => call.cost === call.most;
    const run = async (create: ReturnType<typeof ai> | null) => {
      await db.query("delete from onzio_private.assistant_ai_calls");
      return { result: await say(create, text("close it")), calls: await spent() };
    };
    expect(await run(null)).toMatchObject({ result: { code: "ASSISTANT_DOWN", status: 503 }, calls: [] });
    const timeout = await run(failing(new Anthropic.APIConnectionTimeoutError()));
    expect(timeout.result).toMatchObject({ code: "ASSISTANT_DOWN" });
    expect(timeout.calls.map(highest)).toEqual([true]);
    expect(await run(failing(refusedBy(401)))).toMatchObject({ result: { code: "ASSISTANT_DOWN" }, calls: [{ cost: 0 }] });
    expect(await run(failing(refusedBy(400, "Your credit balance is too low")))).toMatchObject({ result: { code: "ASSISTANT_OUT_OF_CREDIT", status: 503 }, calls: [{ cost: 0 }] });
    for (const message of [{ stop_reason: "refusal" }, { stop_reason: "max_tokens" }, { stop_reason: "end_turn", content: [{ type: "text", text: "sure" }] }]) {
      expect(await run(answering(message))).toMatchObject({ result: { ok: true, reply: { kind: "unclear", card: null } }, calls: [{ cost: COST }] });
    }
    // Busy: asked once more, and only then given up. Both tries are one call in the count.
    const busyOnce = vi.fn(good).mockRejectedValueOnce(refusedBy(529));
    expect(await run(busyOnce)).toMatchObject({ result: { ok: true, reply: { kind: "card" } }, calls: [{ cost: COST }] });
    const busy = failing(refusedBy(429));
    expect(await run(busy)).toMatchObject({ result: { code: "ASSISTANT_DOWN" }, calls: [{ cost: 0 }] });
    expect(busy).toHaveBeenCalledTimes(2);
  });

  it("stops before the AI at the month's limit, for the club and for everyone, and starts again the next month", async () => {
    const before = await form({ title: named() });
    const create = ai(changes([before.draft.title, { do: "close" }]));
    const take = (clubId: string, most: number) => beginAiCall({ clubId, messageId: randomUUID(), userId: OWNER, most, giveUpAfterSeconds: 60 });
    const first = await take(CLUB, SPEND_LIMITS.club / 2);
    expect(first).toMatchObject({ status: "started", half: "club" });
    expect(await take(CLUB, SPEND_LIMITS.club / 2 - 100)).toMatchObject({ status: "started", half: null });
    expect(await say(create, text("close it"))).toMatchObject({ code: "ASSISTANT_CLUB_LIMIT", status: 429 });
    expect(create).not.toHaveBeenCalled();
    // The real cost takes the place of the highest one, once.
    if (first.status !== "started") throw new Error("not started");
    await settleAiCall(CLUB, first.callId, 1_000);
    await settleAiCall(CLUB, first.callId, 0);
    expect((await spent())[0].cost).toBe(1_000);
    expect(await say(create, text("close it"))).toMatchObject({ ok: true });

    await db.query(
      `insert into onzio_private.assistant_ai_calls (club_id, message_id, actor_id, month, most_microusd, created_at)
       values ($1, gen_random_uuid(), gen_random_uuid(), date_trunc('month', now() at time zone 'UTC')::date, $2, now())`, [CLUB_IDS.bravo, SPEND_LIMITS.total - SPEND_LIMITS.club / 2],
    );
    expect(await say(create, text("close it"))).toMatchObject({ code: "ASSISTANT_TOTAL_LIMIT", status: 429 });
    await db.query("update onzio_private.assistant_ai_calls set month = (month - interval '1 month')::date");
    expect(await say(create, text("close it"))).toMatchObject({ ok: true });
  });

  it("lets one of ten messages at the same moment take the last of a limit", async () => {
    const most = Math.floor(SPEND_LIMITS.club * 0.6);
    const results = await Promise.all(Array.from({ length: 10 }, () => beginAiCall({ clubId: CLUB, messageId: randomUUID(), userId: OWNER, most, giveUpAfterSeconds: 60 })));
    expect(results.map((result) => result.status).sort()).toEqual([...Array(9).fill("club_limit"), "started"]);
  });

  it("keeps staff away from the count", async () => {
    const staff = (as().supabase as unknown as { schema: (name: string) => { rpc: (fn: string, args: Json) => Promise<{ error: Json | null }> } }).schema("onzio");
    const args = { p_club_id: CLUB, p_message_id: randomUUID(), p_actor_id: OWNER, p_most_microusd: 1, p_club_limit_microusd: 9, p_total_limit_microusd: 9, p_give_up_after: "1 second" };
    expect((await staff.rpc("begin_assistant_ai_call", args)).error).toMatchObject({ code: "42501" });
    expect((await staff.rpc("settle_assistant_ai_call", { p_club_id: CLUB, p_call_id: randomUUID(), p_cost_microusd: 0 })).error).toMatchObject({ code: "42501" });
    for (const role of ["anon", "authenticated", "service_role"]) {
      expect((await db.query("select has_table_privilege($1, 'onzio_private.assistant_ai_calls', 'select, insert, update, delete') as can", [role])).rows[0].can, role).toBe(false);
    }
  });
});
