import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CLUB_IDS, USER_IDS } from "../fixtures/entities";
import { assertSafeTestEnvironment } from "../helpers/environment";
import { localPostgresConfig } from "../helpers/local-postgres";

// SIGNUPS A2 (20270103120000_signups_assistant_log.sql): the Onzio assistant's append-only log. Each test runs in one
// transaction that is rolled back. The engine on top of it is tested in signups-assistant-engine.test.ts.

const ALPHA = CLUB_IDS.alpha;
const BRAVO = CLUB_IDS.bravo;
const OWNER: string = USER_IDS.ownerAal2;
const ADMIN: string = USER_IDS.adminAal2;
/** Owns Bravo. Also in Alpha, until the test that needs an outsider removes that. */
const BRAVO_OWNER = USER_IDS.multiClub;
const FIELDS = [{ field_key: "player_name", label: "Player name", field_type: "name", required: true, is_core: true }];
const TABLES = ["onzio.assistant_actions", "onzio.assistant_action_events"];

type Json = Record<string, any>;
type PgError = { code?: string; message: string };
type Role = "anon" | "service_role" | null | { staff: string };

let db: Client;

async function one(sql: string, values: unknown[] = []): Promise<Json> {
  return (await db.query(sql, values)).rows[0];
}

/** A database role; staff are signed in as that person, with a fresh session. */
async function actAs(role: Role): Promise<void> {
  await db.query("reset role");
  const { second } = await one("select floor(extract(epoch from now()))::bigint as second");
  const staff = role && typeof role === "object" ? role.staff : null;
  const claims = { sub: staff, role: "authenticated", aal: "aal1", amr: [{ method: "otp", timestamp: Number(second) }] };
  await db.query("select set_config('request.jwt.claims', $1, true)", [staff ? JSON.stringify(claims) : ""]);
  if (role) await db.query(`set local role ${staff ? "authenticated" : role}`);
}

async function refused(action: () => Promise<unknown>): Promise<PgError> {
  await db.query("savepoint refused");
  try {
    await action();
  } catch (error) {
    await db.query("rollback to savepoint refused");
    return error as PgError;
  }
  throw new Error("expected a database error");
}

type Action = { id: string; formId: string; revision: number; rpc: Json; applyId: string; undoId: string };

async function openForm(): Promise<{ id: string; revision: number }> {
  await actAs({ staff: OWNER });
  const request = { slug: `log-${randomUUID().slice(0, 8)}`, title: "Log", fields: FIELDS };
  const saved = (await one("select onzio.save_form($1, $2) as r", [ALPHA, JSON.stringify(request)])).r;
  const opened = (await one("select onzio.publish_form($1, $2, $3) as r", [ALPHA, saved.form_id, saved.revision])).r;
  return { id: saved.form_id, revision: opened.revision };
}

const CREATE = "select onzio.create_assistant_action($1, $2, $3, $4, $5, $6, $7, $8) as r";
function createValues(id: string, form: { id: string; revision: number }, over: Json = {}) {
  const rpc = over.rpc ?? { form_id: form.id, expected_revision: form.revision };
  const change = over.change ?? { version: 1, formId: form.id, kind: "close" };
  return [over.club ?? ALPHA, id, form.id, form.revision, '{"source":"picker"}', JSON.stringify(change), JSON.stringify(rpc), '{"version":1}'];
}

/** A previewed "close this form" card. */
async function previewed(by = OWNER): Promise<Action> {
  const form = await openForm();
  const id = randomUUID();
  await actAs({ staff: by });
  await one(CREATE, createValues(id, form));
  await actAs(null);
  const row = await one("select * from onzio.assistant_actions where id = $1", [id]);
  return { id, formId: form.id, revision: form.revision, rpc: row.rpc_request, applyId: row.apply_operation_id, undoId: row.undo_operation_id };
}

async function applyForm(action: Action, by = OWNER): Promise<number> {
  await actAs({ staff: by });
  return (await one("select onzio.close_form($1, $2, $3, $4) as r", [ALPHA, action.formId, action.revision, action.applyId])).r.revision;
}

async function undoForm(action: Action, after: number, by = OWNER): Promise<number> {
  await actAs({ staff: by });
  return (await one("select onzio.restore_form_snapshot($1, $2, $3, $4, $5) as r", [ALPHA, action.formId, action.revision, after, action.undoId])).r.revision;
}

async function record(action: Action, status: string, by = OWNER): Promise<Json> {
  await actAs({ staff: by });
  return (await one("select onzio.record_assistant_outcome($1, $2, $3) as r", [ALPHA, action.id, status])).r;
}

async function events(action: Action): Promise<Json[]> {
  await actAs(null);
  return (await db.query(
    "select status, after_revision::int, actor_id from onzio.assistant_action_events where action_id = $1 order by status", [action.id],
  )).rows;
}

async function sweep(): Promise<Json> {
  await actAs("service_role");
  return (await one("select onzio.reconcile_assistant_actions() as r")).r;
}

beforeEach(async () => {
  assertSafeTestEnvironment();
  db = new Client(localPostgresConfig());
  await db.connect();
  await db.query("begin");
});

afterEach(async () => {
  await db.query("rollback").catch(() => undefined);
  await db.end();
});

describe("who can reach the log", () => {
  it("refuses every role a direct write, and lets only staff read", async () => {
    await previewed();
    for (const role of ["anon", "service_role", { staff: OWNER }] as Role[]) {
      for (const table of TABLES) {
        for (const write of [`insert into ${table} default values`, `update ${table} set created_at = now()`, `delete from ${table}`, `truncate ${table}`]) {
          await actAs(role);
          expect((await refused(() => db.query(write))).code, `${JSON.stringify(role)}: ${write}`).toBe("42501");
        }
        await actAs(role);
        if (typeof role === "string") expect((await refused(() => db.query(`select 1 from ${table}`))).code).toBe("42501");
        else expect((await db.query(`select 1 from ${table}`)).rowCount).toBeGreaterThan(0);
      }
    }
  });

  it("refuses an update, a delete and a truncate even to the table owner", async () => {
    await previewed();
    for (const table of TABLES) {
      for (const write of [`update ${table} set created_at = now()`, `delete from ${table}`, `truncate ${table} cascade`]) {
        expect((await refused(() => db.query(write))).message, write).toBe("SIGNUP_RECORD_APPEND_ONLY");
      }
    }
  });

  it("hides one club's log from another club's staff, and from a person in no club", async () => {
    const action = await previewed();
    await actAs(null);
    await db.query("delete from onzio.club_members where club_id = $1 and user_id = $2", [ALPHA, BRAVO_OWNER]);
    for (const person of [BRAVO_OWNER, USER_IDS.removed, USER_IDS.unaffiliated]) {
      await actAs({ staff: person });
      for (const table of TABLES) expect((await db.query(`select 1 from ${table} where club_id = $1`, [ALPHA])).rowCount).toBe(0);
      expect((await refused(() => one("select onzio.record_assistant_outcome($1, $2, 'applied')", [ALPHA, action.id]))).code).toBe("42501");
      expect((await refused(() => one("select onzio.sync_assistant_actions($1)", [ALPHA]))).code).toBe("42501");
      expect((await refused(() => one("select onzio.read_form_version($1, $2, $3)", [ALPHA, action.formId, action.revision]))).code).toBe("42501");
      expect((await refused(() => one("select onzio.list_form_versions($1, $2)", [ALPHA, action.formId]))).code).toBe("42501");
      expect((await refused(() => one(CREATE, createValues(randomUUID(), { id: action.formId, revision: action.revision })))).code).toBe("42501");
    }
    // Under their own club, the other club's action and form do not exist.
    await actAs({ staff: BRAVO_OWNER });
    expect((await refused(() => one("select onzio.record_assistant_outcome($1, $2, 'applied')", [BRAVO, action.id]))).message).toBe("ASSISTANT_ACTION_NOT_FOUND");
    expect((await refused(() => one(CREATE, createValues(randomUUID(), { id: action.formId, revision: action.revision }, { club: BRAVO })))).message).toBe("SNAPSHOT_NOT_FOUND");
    expect((await one("select onzio.read_form_version($1, $2, $3) as r", [BRAVO, action.formId, action.revision])).r).toBeNull();
    expect((await one("select onzio.list_form_versions($1, $2) as r", [BRAVO, action.formId])).r).toBeNull();
  });

  it("gives staff the five staff functions and the service role the sweep, and nothing else to anyone", async () => {
    const { rows } = await db.query(
      `select n.nspname || '.' || p.proname as name, p.prosecdef as definer, p.proconfig as config,
         array(select r from unnest(array['anon', 'authenticated', 'service_role']) r where has_function_privilege(r, p.oid, 'execute')) as roles,
         exists (select 1 from aclexplode(p.proacl) a where a.grantee = 0) as public
       from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname in ('onzio', 'onzio_private')
         and p.proname in ('create_assistant_action', 'record_assistant_outcome', 'sync_assistant_actions',
           'reconcile_assistant_actions', 'assistant_rpc_name', 'repair_assistant_events', 'read_form_version', 'list_form_versions')
       order by 1`,
    );
    const both = (name: string, roles: string) => [[`onzio.${name}`, false, roles], [`onzio_private.${name}`, true, roles]];
    expect(rows.map((row) => [row.name, row.definer, row.roles.join()])).toEqual([
      ...both("create_assistant_action", "authenticated"), ...both("list_form_versions", "authenticated"),
      ...both("reconcile_assistant_actions", "service_role"),
      ...both("record_assistant_outcome", "authenticated"), ...both("read_form_version", "authenticated"),
      ...both("sync_assistant_actions", "authenticated"),
      ["onzio_private.assistant_rpc_name", false, ""], ["onzio_private.repair_assistant_events", false, ""],
    ].sort((a, b) => (a[0] < b[0] ? -1 : 1)));
    for (const row of rows) expect(row, row.name).toMatchObject({ config: ['search_path=""'], public: false });
  });
});

describe("storing a card", () => {
  it("adds the action and its previewed event, changes nothing on the form, and repeats without a second row", async () => {
    const form = await openForm();
    const id = randomUUID();
    const first = (await one(CREATE, createValues(id, form))).r;
    expect(first).toEqual({ action_id: id, before_revision: form.revision, card: { version: 1 } });
    expect((await one(CREATE, createValues(id, form))).r).toEqual(first);
    await actAs(null);
    expect(await one("select count(*)::int from onzio.assistant_actions where id = $1", [id])).toEqual({ count: 1 });
    expect(await events({ id } as Action)).toEqual([{ status: "previewed", after_revision: null, actor_id: OWNER }]);
    expect(await one("select revision::int, status from onzio.forms where id = $1", [form.id])).toEqual({ revision: form.revision, status: "open" });
  });

  it("refuses an id already used for something else, and a request for another form or revision", async () => {
    const form = await openForm();
    const id = randomUUID();
    await one(CREATE, createValues(id, form));
    const other = { change: { version: 1, formId: form.id, kind: "archive" } };
    expect((await refused(() => one(CREATE, createValues(id, form, other)))).message).toBe("IDEMPOTENCY_CONFLICT");
    await actAs({ staff: ADMIN });
    expect((await refused(() => one(CREATE, createValues(id, form)))).message).toBe("IDEMPOTENCY_CONFLICT");
    for (const rpc of [{ form_id: randomUUID(), expected_revision: form.revision }, { form_id: form.id, expected_revision: form.revision + 1 }, {}]) {
      expect((await refused(() => one(CREATE, createValues(randomUUID(), form, { rpc })))).code).toBe("23514");
    }
    expect((await refused(() => one(CREATE, createValues(randomUUID(), form, { change: { formId: form.id, kind: "refund" } })))).code).toBe("23514");
    // The change inside names the same form as the card.
    for (const formId of [randomUUID(), undefined]) {
      expect((await refused(() => one(CREATE, createValues(randomUUID(), form, { change: { version: 1, formId, kind: "close" } })))).code).toBe("23514");
    }
    expect((await refused(() => one(CREATE, createValues(randomUUID(), { ...form, revision: 99 })))).message).toBe("SNAPSHOT_NOT_FOUND");
  });
});

describe("recording an outcome", () => {
  it("refuses applied and undone without the form write's receipt", async () => {
    const action = await previewed();
    for (const status of ["applied", "undone", "conflicted"]) {
      expect((await refused(() => record(action, status))).message, status).toBe("ASSISTANT_OUTCOME_UNPROVEN");
    }
    for (const status of ["previewed", "done", null]) {
      expect((await refused(() => record(action, status as string))).message).toBe("INVALID_ASSISTANT_REQUEST");
    }
    expect(await events(action)).toHaveLength(1);
  });

  it("takes the revision from the receipt, and the person from the write, not from whoever records it", async () => {
    const action = await previewed();
    const applied = await applyForm(action);
    expect(await record(action, "applied", ADMIN)).toEqual({ action_id: action.id, status: "applied", after_revision: applied });
    const undone = await undoForm(action, applied, ADMIN);
    expect(await record(action, "undone")).toMatchObject({ after_revision: undone });
    expect(await record(action, "undone")).toMatchObject({ after_revision: undone });
    expect(await events(action)).toEqual([
      { status: "applied", after_revision: applied, actor_id: OWNER },
      { status: "previewed", after_revision: null, actor_id: OWNER },
      { status: "undone", after_revision: undone, actor_id: ADMIN },
    ]);
  });

  it("refuses a receipt for another action or another request under the same operation id", async () => {
    // The operation id was used for archiving, and this card closes.
    const archived = await previewed();
    await actAs({ staff: OWNER });
    await one("select onzio.archive_form($1, $2, $3, $4)", [ALPHA, archived.formId, archived.revision, archived.applyId]);
    expect((await refused(() => record(archived, "applied"))).message).toBe("ASSISTANT_OUTCOME_UNPROVEN");

    // The right function, with a request that is not the stored one.
    const other = await previewed();
    const form = await openForm();
    await one("select onzio.close_form($1, $2, $3, $4)", [ALPHA, form.id, form.revision, other.applyId]);
    expect((await refused(() => record(other, "applied"))).message).toBe("ASSISTANT_OUTCOME_UNPROVEN");
    expect(await sweep()).toEqual({ repaired: 0, club_ids: [] });
  });

  it("records a conflict only once the form has moved on, and never for a card that was applied", async () => {
    const action = await previewed();
    await actAs({ staff: ADMIN });
    await one("select onzio.close_form($1, $2, $3)", [ALPHA, action.formId, action.revision]);
    expect(await record(action, "conflicted")).toMatchObject({ status: "conflicted", after_revision: null });

    const applied = await previewed();
    await applyForm(applied);
    expect((await refused(() => record(applied, "conflicted"))).message).toBe("ASSISTANT_OUTCOME_UNPROVEN");
  });
});

describe("repairing a missing event", () => {
  it("adds what the receipts prove, names who made the change, and finds nothing the second time", async () => {
    const action = await previewed();
    const applied = await applyForm(action);
    const undone = await undoForm(action, applied, ADMIN);
    expect(await sweep()).toEqual({ repaired: 2, club_ids: [ALPHA] });
    const repaired = await events(action);
    expect(repaired).toEqual([
      { status: "applied", after_revision: applied, actor_id: OWNER },
      { status: "previewed", after_revision: null, actor_id: OWNER },
      { status: "undone", after_revision: undone, actor_id: ADMIN },
    ]);
    expect(await sweep()).toEqual({ repaired: 0, club_ids: [] });
    expect(await events(action)).toEqual(repaired);
  });

  it("lets staff repair their own club when they open the history, still naming who made the change", async () => {
    const action = await previewed();
    await applyForm(action);
    await actAs({ staff: ADMIN });
    expect((await one("select onzio.sync_assistant_actions($1) as r", [ALPHA])).r).toEqual({ repaired: 1 });
    expect((await one("select onzio.sync_assistant_actions($1) as r", [ALPHA])).r).toEqual({ repaired: 0 });
    expect((await events(action)).find((event) => event.status === "applied")?.actor_id).toBe(OWNER);
  });
});
