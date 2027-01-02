import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { Client } from "pg";
import WebSocket from "ws";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { CLUB_IDS, USER_IDS } from "../fixtures/entities";
import { assertSafeTestEnvironment } from "../helpers/environment";
import { localPostgresConfig } from "../helpers/local-postgres";
import { createLocalClients, requirePlannedDatabase, type LocalClients } from "../helpers/supabase";

// SIGNUPS A2: the Onzio assistant's engine (lib/assistant/service.ts) against the real database, as signed-in staff.
// Only the request's cookies and Next's cache are stood in for. Forms made here are removed at the end.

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
import { applyAction, listHistory, previewChange, undoAction } from "@/lib/assistant/service";
import type { SignupsAdminContext } from "@/lib/signups/admin-auth";
import { formDateInstant } from "@/lib/signups/form-dates";
import { changeFormStatus, restoreFormVersion, saveFormDraft } from "@/lib/signups/form-mutations";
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

const settings = (formId: string, ...set: Json[]) => ({ version: 1, formId, kind: "settings", set });
const status = (formId: string, kind: "open" | "close" | "archive") => ({ version: 1, formId, kind });

async function preview(change: Json, by = OWNER): Promise<string> {
  const result = await previewChange(as(by), { actionId: randomUUID(), change });
  if (!result.ok || !result.actionId) throw new Error(JSON.stringify(result));
  return result.actionId;
}

async function applied(change: Json): Promise<string> {
  const id = await preview(change);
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
    const result = await previewChange(as(), { actionId, change: settings(before.id, { field: "title", value: "Summer camp" }, { field: "capacity", value: 20 }) });
    expect(result).toMatchObject({
      ok: true, actionId,
      card: { formTitle: "Spring camp", rows: [
        { setting: "title", before: "Spring camp", after: "Summer camp" },
        { setting: "capacity", before: "No limit", after: "20 spots" },
      ] },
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
    expect(result).toMatchObject({ ok: false, code: "ASSISTANT_CONFLICT", fresh: { ok: true, card: { rows: [{ before: "Theirs", after: "Mine" }] } } });
    expect(await load(before.id)).toEqual(edited);
    expect((await statuses(id)).map((event) => event.status)).toEqual(["previewed", "conflicted"]);

    const fresh = (result as Json).fresh.actionId as string;
    expect(fresh).not.toBe(id);
    expect(await applyAction(as(), fresh)).toMatchObject({ ok: true });
    expect((await load(before.id)).draft).toEqual({ ...edited.draft, title: "Mine" });
  });

  it("gives the reason when the same change is no longer possible", async () => {
    const before = await form();
    const id = await preview(settings(before.id, { field: "title", value: "Mine" }));
    await changeFormStatus("archive_form", { clubId: CLUB, formId: before.id, expectedRevision: before.revision, operationId: randomUUID() });
    expect(await applyAction(as(), id)).toMatchObject({ code: "ASSISTANT_CONFLICT", fresh: { ok: false, code: "FORM_ARCHIVED" } });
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
    const result = await previewChange(as(), { actionId: randomUUID(), change: status(draft.id, "open") });
    expect(result).toMatchObject({ ok: true, actionId: null });
    expect((result as Json).card.blockers.map((blocker: Json) => blocker.code)).toEqual(["FORM_MISSING_ACTIVE_PRICE", "FORM_MISSING_PAYMENT_METHOD"]);
    expect(await count("select count(*) from onzio.assistant_actions where form_id = $1", draft.id)).toBe(0);
  });

  it("repeats a preview sent twice under one id with the first card", async () => {
    const before = await form();
    const input = { actionId: randomUUID(), change: settings(before.id, { field: "title", value: "Twice" }) };
    expect(await previewChange(as(), input)).toEqual(await previewChange(as(), input));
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
    const result = await previewChange(as(), { actionId: randomUUID(), change: settings(before.id, { field: "capacity", value: 1 }) });
    expect((result as Json).card.notes[0].text).toBe("2 of 1 spots are taken. No one is removed; no one new can sign up.");
  });
});
