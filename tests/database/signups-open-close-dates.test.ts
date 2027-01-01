import { randomBytes, randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { formDateFromInstant, formDateInstant } from "@/lib/signups/form-dates";
import { CLUB_IDS, USER_IDS } from "../fixtures/entities";
import { assertSafeTestEnvironment } from "../helpers/environment";
import { localPostgresConfig } from "../helpers/local-postgres";

// SIGNUPS A1 (20270102120000_signups_open_close_dates.sql): a form's open and close dates. Each test runs in one
// transaction that is rolled back, except the two races, which commit their own form on separate connections and
// remove it afterwards. Inside a transaction now() stands still, so "exactly at the close date" can be tested.

const ALPHA = CLUB_IDS.alpha;
const OWNER = USER_IDS.ownerAal2;
const FIELDS = [{ field_key: "player_name", label: "Player name", field_type: "name", required: true, is_core: true }];

type Json = Record<string, any>;
type PgError = { code?: string; message: string };

let db: Client;

async function one(sql: string, values: unknown[] = [], client: Client = db): Promise<Json> {
  return (await client.query(sql, values)).rows[0];
}

async function actAs(role: "owner" | "anon" | "service_role" | null, client: Client = db): Promise<void> {
  await client.query("reset role");
  const { second } = await one("select floor(extract(epoch from now()))::bigint as second", [], client);
  const claims = { sub: OWNER, role: "authenticated", aal: "aal1", amr: [{ method: "otp", timestamp: Number(second) }] };
  await client.query("select set_config('request.jwt.claims', $1, true)", [role === "owner" ? JSON.stringify(claims) : ""]);
  if (role) await client.query(`set local role ${role === "owner" ? "authenticated" : role}`);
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

/** A moment relative to the transaction's own now(), exact to the microsecond. */
async function at(offset: string): Promise<string> {
  return (await one("select to_jsonb(now() + $1::interval) #>> '{}' as t", [offset])).t;
}

async function form(id: string): Promise<Json> {
  await actAs(null);
  return one(
    `select status, revision::int, opens_at, closes_at, closed_at, closed_at = closes_at as closed_on_date
     from onzio.forms where club_id = $1 and id = $2`,
    [ALPHA, id],
  );
}

async function save(request: Json, client: Client = db): Promise<Json> {
  await actAs(null, client);
  const revision = request.form_id
    ? { expected_revision: (await one("select revision::int from onzio.forms where id = $1", [request.form_id], client)).revision }
    : {};
  await actAs("owner", client);
  return (await one("select onzio.save_form($1, $2) as r", [ALPHA, JSON.stringify({ ...revision, ...request })], client)).r;
}

async function lifecycle(name: "publish_form" | "close_form", id: string, client: Client = db): Promise<Json> {
  await actAs(null, client);
  const { revision } = await one("select revision from onzio.forms where id = $1", [id], client);
  await actAs("owner", client);
  return (await one(`select onzio.${name}($1, $2, $3) as r`, [ALPHA, id, revision], client)).r;
}

async function restore(id: string, target: number): Promise<Json> {
  const { revision } = await form(id);
  await actAs("owner");
  return (await one("select onzio.restore_form_snapshot($1, $2, $3, $4) as r", [ALPHA, id, target, revision])).r;
}

async function openForm(extra: Json = {}, client: Client = db): Promise<string> {
  const saved = await save({ slug: `dates-${randomUUID().slice(0, 8)}`, title: "Dates", fields: FIELDS, ...extra }, client);
  await lifecycle("publish_form", saved.form_id, client);
  return saved.form_id;
}

/** Moves the stored dates under the form, as time passing would. */
async function setDates(id: string, opensAt: string | null, closesAt: string | null): Promise<void> {
  await actAs(null);
  await db.query("update onzio.forms set opens_at = $2, closes_at = $3 where id = $1", [id, opensAt, closesAt]);
  // The snapshot of the current revision belongs to the same moment.
  await db.query(
    `update onzio_private.form_snapshots s
     set snapshot = jsonb_set(jsonb_set(s.snapshot, '{form,opens_at}', coalesce(to_jsonb($2::timestamptz), 'null')),
                              '{form,closes_at}', coalesce(to_jsonb($3::timestamptz), 'null'))
     from onzio.forms f where f.id = $1 and s.form_id = f.id and s.revision = f.revision`,
    [id, opensAt, closesAt],
  );
}

const SUBMIT = `select onzio.submit_signup(p_club_id => $1, p_form_id => $2, p_submission_id => $3, p_participant_type => 'adult',
  p_answers => '{}', p_contact_email => 'family@example.test', p_price_option_id => $4, p_status_token_hash => $5, p_inline_waivers => '[]') as r`;
const submitValues = (id: string, price: string | null = null) => [ALPHA, id, randomUUID(), price, randomBytes(32).toString("hex")];

async function submit(id: string, price: string | null = null): Promise<Json> {
  await actAs("service_role");
  return (await one(SUBMIT, submitValues(id, price))).r;
}

async function closeDue(client: Client = db): Promise<Json> {
  await actAs("service_role", client);
  return (await one("select onzio.close_due_forms() as r", [], client)).r;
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

describe("the dates decide who can sign up", () => {
  it.each([
    ["before the open date", "1 microsecond", "1 day", false],
    ["at the open date", "0", "1 day", true],
    ["just before the close date", "-1 day", "1 microsecond", true],
    ["at the close date", "-1 day", "0", false],
    ["after the close date", "-2 days", "-1 microsecond", false],
  ])("%s", async (_name, opens, closes, accepted) => {
    const id = await openForm();
    await setDates(id, await at(opens), await at(closes));
    await actAs("service_role");
    expect((await one("select onzio.form_accepting($1, $2) as r", [ALPHA, id])).r).toBe(accepted);
    if (accepted) expect(await submit(id)).toMatchObject({ already_existed: false });
    else expect((await refused(() => submit(id))).message).toBe("FORM_NOT_OPEN");
  });

  it("refuses from the close date on while the form is still stored as open, and the cron changes only the status", async () => {
    const id = await openForm();
    await setDates(id, null, await at("0"));
    expect((await form(id)).status).toBe("open");
    expect((await refused(() => submit(id))).message).toBe("FORM_NOT_OPEN");

    await closeDue();
    expect(await form(id)).toMatchObject({ status: "closed", closed_on_date: true });
    expect((await refused(() => submit(id))).message).toBe("FORM_NOT_OPEN");
  });

  it("never opens a draft", async () => {
    const draft = await save({ slug: `dates-${randomUUID().slice(0, 8)}`, title: "Draft", fields: FIELDS, opens_at: await at("-1 day") });
    expect((await refused(() => submit(draft.form_id))).message).toBe("FORM_NOT_OPEN");
  });

  it("still follows a linked program, and says so apart from the dates", async () => {
    const id = await openForm({ opens_at: await at("1 day") });
    const links = async () => {
      await actAs("service_role");
      return (await one("select onzio.form_links_accepting($1, $2) as r", [ALPHA, id])).r;
    };
    expect(await links()).toBe(true);
    await actAs(null);
    await db.query(
      "insert into onzio.programs (club_id, slug, display_title, status, sign_ups_closed, registration_form_id) values ($1, $2, 'P', 'active', true, $3)",
      [ALPHA, `dates-${id.slice(0, 8)}`, id],
    );
    expect(await links()).toBe(false);
    await setDates(id, null, null);
    expect((await refused(() => submit(id))).message).toBe("FORM_NOT_OPEN");
  });

  it("lets an unpaid sign-up pay after the close date", async () => {
    await actAs(null);
    const method = await one(
      "insert into onzio.club_payment_methods (club_id, kind, label) values ($1, 'manual', 'Cash at practice') returning id",
      [ALPHA],
    );
    const id = await openForm({ collect_payment: true, prices: [{ label: "Full", amount_cents: 1000 }], payment_method_ids: [method.id] });
    await actAs(null);
    const price = await one("select id from onzio.form_prices where form_id = $1", [id]);
    const signup = await submit(id, price.id);
    await setDates(id, null, await at("-1 hour"));
    await closeDue();
    await actAs("owner");
    const paid = await one("select onzio.mark_signup_payment_paid($1, $2, $3, null, $4) as r", [ALPHA, signup.signup_id, method.id, randomUUID()]);
    expect(paid.r).toMatchObject({ status: "paid" });
  });

  it("stores each club's own day: the same date is a different moment in another zone", async () => {
    for (const zone of ["America/New_York", "America/Los_Angeles"]) {
      const opens = formDateInstant("2090-03-12", "open", zone);
      const closes = formDateInstant("2090-11-05", "close", zone);
      const saved = await save({ slug: `dates-${randomUUID().slice(0, 8)}`, title: "Zone", fields: FIELDS, opens_at: opens, closes_at: closes });
      const stored = await form(saved.form_id);
      await actAs(null);
      // Postgres agrees with the server on the day, daylight saving included.
      const wall = await one(
        "select to_char(opens_at at time zone $2, 'YYYY-MM-DD HH24:MI') as o, to_char(closes_at at time zone $2, 'YYYY-MM-DD HH24:MI') as c from onzio.forms where id = $1",
        [saved.form_id, zone],
      );
      expect(wall).toEqual({ o: "2090-03-12 00:00", c: "2090-11-06 00:00" });
      expect(formDateFromInstant(stored.opens_at.toISOString(), "open", zone)).toBe("2090-03-12");
      expect(formDateFromInstant(stored.closes_at.toISOString(), "close", zone)).toBe("2090-11-05");
    }
  });
});

describe("saving", () => {
  it("leaves the dates alone when the keys are missing, and clears them on null", async () => {
    const [opens, closes] = [await at("1 day"), await at("2 days")];
    const id = await openForm({ opens_at: opens, closes_at: closes });
    const before = await form(id);
    expect(before.opens_at).not.toBeNull();
    await save({ form_id: id, title: "From an old tab" });
    expect(await form(id)).toMatchObject({ opens_at: before.opens_at, closes_at: before.closes_at, status: "open" });
    await save({ form_id: id, opens_at: null, closes_at: null });
    expect(await form(id)).toMatchObject({ opens_at: null, closes_at: null, status: "open" });
  });

  it("keeps the stored moments when the club's time zone is corrected", async () => {
    const id = await openForm({ closes_at: formDateInstant("2090-03-14", "close", "America/Los_Angeles") });
    const before = (await form(id)).closes_at;
    await db.query("update onzio.clubs set time_zone = 'America/New_York' where id = $1", [ALPHA]);
    await save({ form_id: id, title: "Another setting" });
    const after = (await form(id)).closes_at;
    expect(after).toEqual(before);
    expect(formDateFromInstant(after.toISOString(), "close", "America/New_York")).toBeNull();
  });

  it("refuses a close date in the past or right now, on a new form and an existing one, and writes nothing", async () => {
    const id = await openForm();
    for (const offset of ["-1 day", "0"]) {
      const closes = await at(offset);
      for (const request of [{ form_id: id, closes_at: closes }, { slug: `dates-${randomUUID().slice(0, 8)}`, title: "New", closes_at: closes }]) {
        expect(await refused(() => save(request))).toMatchObject({ code: "55000", message: "FORM_CLOSE_DATE_PASSED" });
      }
    }
    expect(await form(id)).toMatchObject({ closes_at: null, revision: 2 });
  });

  it("refuses an open date at or after the close date, and a moment that is not finite", async () => {
    const id = await openForm({ closes_at: await at("2 days") });
    for (const offset of ["2 days", "3 days"]) {
      const opens = await at(offset);
      expect(await refused(() => save({ form_id: id, opens_at: opens }))).toMatchObject({
        code: "23514", message: expect.stringContaining("forms_opens_before_closes_check"),
      });
    }
    expect((await refused(() => save({ form_id: id, closes_at: "infinity" }))).code).toBe("23514");
    expect((await refused(() => save({ form_id: id, opens_at: "-infinity" }))).code).toBe("23514");
  });

  // The same edit before and after the cron must leave the same form.
  it.each([["moving", "5 days"], ["clearing", null], ["leaving", "-1 hour"]])(
    "%s a passed close date leaves the form closed, whether or not the cron has run",
    async (_name, offset) => {
      for (const cronFirst of [false, true]) {
        const id = await openForm();
        const passed = await at("-1 hour");
        await setDates(id, null, passed);
        if (cronFirst) await closeDue();
        const closes = offset === null ? null : await at(offset);
        expect(await save({ form_id: id, closes_at: closes })).toMatchObject({ status: "closed" });
        const after = await form(id);
        expect(after.status).toBe("closed");
        expect(after.closed_at).toEqual(new Date(passed));
        expect((await refused(() => submit(id))).message).toBe("FORM_NOT_OPEN");
      }
    },
  );

  it("refuses to open a form past its close date until the date is moved", async () => {
    const id = await openForm();
    await setDates(id, null, await at("0"));
    for (const cron of [false, true]) {
      if (cron) await closeDue();
      expect(await refused(() => lifecycle("publish_form", id))).toMatchObject({ code: "55000", message: "FORM_CLOSE_DATE_PASSED" });
    }
    await save({ form_id: id, closes_at: await at("1 day") });
    expect(await lifecycle("publish_form", id)).toMatchObject({ status: "open" });
    expect(await submit(id)).toMatchObject({ already_existed: false });
  });
});

describe("restoring a version", () => {
  it("brings the dates back with it", async () => {
    const id = await openForm({ opens_at: await at("1 day"), closes_at: await at("3 days") });
    const before = await form(id);
    await save({ form_id: id, opens_at: null, closes_at: null });
    await restore(id, 2);
    expect(await form(id)).toMatchObject({ opens_at: before.opens_at, closes_at: before.closes_at, status: "open" });
  });

  it("comes back closed when that version's own close date has passed, whether or not the cron has run", async () => {
    for (const cronFirst of [false, true]) {
      const id = await openForm();
      await setDates(id, null, await at("-1 hour"));
      if (cronFirst) await closeDue();
      expect(await restore(id, 2)).toMatchObject({ status: "closed" });
      expect(await form(id)).toMatchObject({ status: "closed", closed_on_date: true });
    }
  });

  it("follows the restored version, not the date the form has now", async () => {
    for (const cronFirst of [false, true]) {
      const id = await openForm();
      await save({ form_id: id, closes_at: await at("1 day") });
      await setDates(id, null, await at("-1 hour"));
      if (cronFirst) await closeDue();
      expect(await restore(id, 2)).toMatchObject({ status: "open" });
      expect(await form(id)).toMatchObject({ status: "open", closes_at: null, closed_at: null });
    }
  });

  it("clears the dates for a version saved before they existed", async () => {
    const id = await openForm();
    await actAs(null);
    await db.query("update onzio_private.form_snapshots set snapshot = snapshot #- '{form,opens_at}' #- '{form,closes_at}' where form_id = $1", [id]);
    await save({ form_id: id, closes_at: await at("1 day") });
    expect(await restore(id, 2)).toMatchObject({ status: "open" });
    expect(await form(id)).toMatchObject({ opens_at: null, closes_at: null });
  });
});

describe("close_due_forms", () => {
  it("closes what is due once, with a revision and a snapshot nobody is behind, and leaves the rest", async () => {
    const due = await openForm();
    const later = await openForm({ closes_at: await at("1 microsecond") });
    const undated = await openForm();
    await setDates(due, null, await at("0"));

    expect(await closeDue()).toEqual({ closed: 1, club_ids: [ALPHA] });
    expect(await form(due)).toMatchObject({ status: "closed", revision: 3, closed_on_date: true });
    expect(
      await one("select reason, actor_id, snapshot #>> '{form,status}' as status from onzio_private.form_snapshots where form_id = $1 and revision = 3", [due]),
    ).toEqual({ reason: "close", actor_id: null, status: "closed" });
    for (const id of [later, undated]) expect(await form(id)).toMatchObject({ status: "open", revision: 2 });

    expect(await closeDue()).toEqual({ closed: 0, club_ids: [] });
    expect((await form(due)).revision).toBe(3);
  });

  it("is for the service role only, as are the other new functions", async () => {
    await actAs(null);
    const { rows } = await db.query(
      `select p.oid::regprocedure::text as fn, r.role from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       cross join unnest(array['anon', 'authenticated', 'service_role']) as r(role)
       where n.nspname in ('onzio', 'onzio_private') and p.proname in ('close_due_forms', 'form_links_accepting', 'form_accepting')
         and has_function_privilege(r.role, p.oid, 'execute')`,
    );
    expect(rows).toHaveLength(6);
    expect(new Set(rows.map((row) => row.role))).toEqual(new Set(["service_role"]));
    for (const role of ["anon", "owner"] as const) {
      await actAs(role);
      expect((await refused(() => db.query("select onzio.close_due_forms()"))).code).toBe("42501");
    }
  });
});

describe("races", () => {
  const clients: Client[] = [];
  let formId: string | undefined;

  async function connect(): Promise<Client> {
    const client = new Client(localPostgresConfig());
    await client.connect();
    clients.push(client);
    return client;
  }

  /** Commits an open form whose close date passes `seconds` from now. */
  async function committedForm(seconds: number): Promise<Client> {
    const setup = await connect();
    await setup.query("begin");
    formId = await openForm({}, setup);
    await actAs(null, setup);
    await setup.query("update onzio.forms set closes_at = clock_timestamp() + make_interval(secs => $2) where id = $1", [formId, seconds]);
    await setup.query("commit");
    return setup;
  }

  async function waitsOnFormLock(watcher: Client, pid: number): Promise<void> {
    for (let i = 0; i < 100; i += 1) {
      const row = await one("select wait_event_type as type, wait_event as event from pg_stat_activity where pid = $1", [pid], watcher);
      if (row?.type === "Lock" && row.event === "advisory") return;
      await new Promise((done) => setTimeout(done, 50));
    }
    throw new Error("never waited on the form lock");
  }

  afterEach(async () => {
    for (const client of clients.splice(0)) await client.end().catch(() => undefined);
    if (!formId) return;
    await db.query("rollback");
    await db.query("begin");
    await db.query("select set_config('onzio.purging', 'true', true)");
    await db.query("delete from onzio.signups where form_id = $1", [formId]);
    await db.query("delete from onzio.forms where id = $1", [formId]);
    await db.query("commit");
    formId = undefined;
  });

  it("keeps a submission that got in first, closes after it, and refuses the next one", async () => {
    const setup = await committedForm(1);
    const family = await connect();
    const cron = await connect();
    await family.query("begin");
    await actAs("service_role", family);
    expect((await one(SUBMIT, submitValues(formId!), family)).r).toMatchObject({ already_existed: false });
    await new Promise((done) => setTimeout(done, 1_100));

    await cron.query("begin");
    const { pid } = await one("select pg_backend_pid() as pid", [], cron);
    const closing = closeDue(cron);
    await waitsOnFormLock(setup, pid);
    await family.query("commit");
    expect((await closing).club_ids).toContain(ALPHA);
    await cron.query("commit");

    const late = await setup.query(SUBMIT, submitValues(formId!)).then(() => null, (error: PgError) => error);
    expect(late?.message).toBe("FORM_NOT_OPEN");
    expect((await one("select count(*)::int as n from onzio.signups where form_id = $1", [formId], setup)).n).toBe(1);
  });

  it("looks again under the lock: a date moved by a concurrent edit is not closed over", async () => {
    const setup = await committedForm(-1);
    // Stands in for an edit that already holds the lock and moves the date while the form is still open.
    const editor = await connect();
    await editor.query("begin");
    await editor.query("select onzio_private.lock_form($1, $2)", [ALPHA, formId]);
    await editor.query("update onzio.forms set closes_at = now() + interval '1 day', revision = revision + 1 where id = $1", [formId]);

    const cron = await connect();
    await cron.query("begin");
    const { pid } = await one("select pg_backend_pid() as pid", [], cron);
    const closing = closeDue(cron);
    await waitsOnFormLock(setup, pid);
    await editor.query("commit");
    await closing;
    await cron.query("commit");
    expect(await one("select status, revision::int from onzio.forms where id = $1", [formId], setup)).toEqual({ status: "open", revision: 3 });
  });
});
