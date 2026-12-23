import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Client } from "pg";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CLUB_IDS, USER_IDS } from "../fixtures/entities";
import { assertSafeTestEnvironment } from "../helpers/environment";
import { localPostgresConfig } from "../helpers/local-postgres";

// SIGNUPS P10-1 (20261223120000_signups_programs_tryouts_link.sql): the migration's guard, the function
// that records Stripe account updates, and the functions it drops. The links themselves are covered in
// registration-form-links.test.ts, form_accepting in programs-tryouts-sign-up-state.test.ts. Every
// test runs in one transaction that is rolled back.

const MIGRATION = readFileSync(
  resolve(__dirname, "../../supabase/migrations/20261223120000_signups_programs_tryouts_link.sql"),
  "utf8",
);
const ALPHA = CLUB_IDS.alpha;
const BRAVO = CLUB_IDS.bravo;
const ACCOUNT = "acct_p10connect";
type Json = Record<string, unknown>;

let db: Client;

async function one<T = Json>(sql: string, values: unknown[] = []): Promise<T> {
  return (await db.query(sql, values)).rows[0] as T;
}

async function failure(action: () => Promise<unknown>): Promise<{ code?: string; message: string }> {
  await db.query("savepoint expected_failure");
  try {
    await action();
  } catch (error) {
    await db.query("rollback to savepoint expected_failure");
    return error as { code?: string; message: string };
  }
  throw new Error("expected a database error");
}

async function actAs(role: "anon" | "authenticated" | "service_role" | null): Promise<void> {
  await db.query("reset role");
  await db.query("select set_config('request.jwt.claims', $1, true)", [
    role ? JSON.stringify({ role, sub: USER_IDS.ownerAal2 }) : "",
  ]);
  if (role) await db.query(`set local role ${role}`);
}

function connectEvent(overrides: Json = {}): Json {
  return {
    p_event_id: `evt_${randomUUID().replaceAll("-", "")}`,
    p_event_type: "account.updated",
    p_stripe_created_at: new Date().toISOString(),
    p_environment: "test",
    p_club_id: ALPHA,
    p_stripe_account_id: ACCOUNT,
    p_charges_enabled: true,
    p_details_submitted: true,
    p_payouts_enabled: false,
    p_payload_digest: "d".repeat(64),
    ...overrides,
  };
}

async function apply(event: Json, name = "apply_connect_account_event"): Promise<Json> {
  const keys = Object.keys(event);
  const sql = `select onzio.${name}(${keys.map((key, index) => `${key} => $${index + 1}`).join(", ")}) as r`;
  return (await one<{ r: Json }>(sql, Object.values(event))).r;
}

async function account(clubId = ALPHA): Promise<Json> {
  await actAs(null);
  return one(
    "select charges_enabled, details_submitted, payouts_enabled from onzio.club_stripe_connect where club_id = $1",
    [clubId],
  );
}

async function ledger(eventId: unknown): Promise<Json> {
  await actAs(null);
  return one("select club_id, outcome, rejection_code, applied_at is not null as applied from onzio.stripe_events where id = $1", [eventId]);
}

beforeEach(async () => {
  assertSafeTestEnvironment();
  db = new Client(localPostgresConfig());
  await db.connect();
  await db.query("begin");
});

afterEach(async () => {
  if (db) {
    await db.query("rollback");
    await db.end();
  }
});

describe("the migration guard", () => {
  const guard = MIGRATION.slice(MIGRATION.indexOf("do $guard$"), MIGRATION.indexOf("$guard$;") + "$guard$;".length);

  it("passes while nothing is linked, and stops when a program or a tryout is", async () => {
    await db.query("update onzio.programs set registration_form_id = null where registration_form_id is not null");
    await db.query("update onzio.tryouts set registration_form_id = null where registration_form_id is not null");
    await db.query(guard);

    const formId = randomUUID();
    await db.query("insert into onzio.forms (club_id, id, slug, title) values ($1, $2, $3, 'Guard')", [ALPHA, formId, `guard-${formId.slice(0, 8)}`]);
    for (const insert of [
      "insert into onzio.programs (club_id, slug, display_title, registration_form_id) values ($1, 'p10-guard', 'Guard', $2)",
      "insert into onzio.tryouts (club_id, headline, registration_form_id) values ($1, 'Guard', $2)",
    ]) {
      await db.query("savepoint linked");
      await db.query(insert, [ALPHA, formId]);
      expect((await failure(() => db.query(guard))).message).toContain("PROGRAM_OR_TRYOUT_FORM_STILL_LINKED");
      await db.query("rollback to savepoint linked");
    }
  });
});

describe("apply_connect_account_event", () => {
  beforeEach(async () => {
    await db.query(
      `insert into onzio.club_stripe_connect (club_id, stripe_account_id, environment, charges_enabled, details_submitted, payouts_enabled)
       values ($1, $2, 'test', false, false, false)
       on conflict (club_id) do update set stripe_account_id = excluded.stripe_account_id, environment = 'test',
         charges_enabled = false, details_submitted = false, payouts_enabled = false`,
      [ALPHA, ACCOUNT],
    );
  });

  it("updates the club's account and records the event as applied", async () => {
    const event = connectEvent();
    await actAs("service_role");
    expect(await apply(event)).toEqual({ action: "applied", clubId: ALPHA });
    expect(await account()).toEqual({ charges_enabled: true, details_submitted: true, payouts_enabled: false });
    expect(await ledger(event.p_event_id)).toEqual({ club_id: ALPHA, outcome: "applied", rejection_code: null, applied: true });
  });

  it("applies one event once, whichever of the two function names saw it first", async () => {
    const event = connectEvent();
    await actAs("service_role");
    await apply(event, "apply_registration_connect_event");
    expect(await apply({ ...event, p_charges_enabled: false })).toEqual({ action: "rejected", code: "DUPLICATE_EVENT" });
    expect(await account()).toMatchObject({ charges_enabled: true });
  });

  it("rejects and records an account that is not the club's, or is in the other environment", async () => {
    for (const mismatch of [{ p_stripe_account_id: "acct_someoneelse" }, { p_environment: "production" }, { p_club_id: BRAVO }]) {
      const event = connectEvent(mismatch);
      await actAs("service_role");
      expect(await apply(event)).toEqual({ action: "rejected", code: "CONNECT_ACCOUNT_MISMATCH" });
      expect(await ledger(event.p_event_id)).toMatchObject({ outcome: "rejected", rejection_code: "CONNECT_ACCOUNT_MISMATCH", applied: false });
    }
    expect(await account()).toEqual({ charges_enabled: false, details_submitted: false, payouts_enabled: false });
  });

  it("refuses malformed events with 22023", async () => {
    await actAs("service_role");
    for (const bad of [
      { p_environment: "staging" },
      { p_event_type: "charge.refunded" },
      { p_event_id: "not-an-event" },
      { p_stripe_account_id: "cus_1" },
      { p_payload_digest: "short" },
    ]) {
      expect(await failure(() => apply(connectEvent(bad))), JSON.stringify(bad)).toMatchObject({ code: "22023", message: "INVALID_CONNECT_EVENT" });
    }
  });

  it("has the same body, settings and grants as the function it replaces", async () => {
    for (const schema of ["onzio", "onzio_private"]) {
      const { rows } = await db.query(
        `select replace(replace(prosrc, 'apply_registration_connect_event', 'NAME'), 'apply_connect_account_event', 'NAME') as body,
                prosecdef, proconfig, proacl::text as grants, pg_get_function_arguments(oid) as arguments
         from pg_proc where pronamespace = $1::regnamespace
           and proname in ('apply_registration_connect_event', 'apply_connect_account_event')`,
        [schema],
      );
      expect(rows, schema).toHaveLength(2);
      expect(rows[0], schema).toEqual(rows[1]);
    }
  });

  it("is refused for visitors and signed-in staff", async () => {
    for (const role of ["anon", "authenticated"] as const) {
      await actAs(role);
      expect(await failure(() => apply(connectEvent())), role).toMatchObject({ code: "42501" });
    }
  });
});

describe("functions nothing calls any more", () => {
  it("are gone, and the ones the old registration code still needs are not", async () => {
    const { rows } = await db.query(
      `select proname from pg_proc where pronamespace in ('onzio'::regnamespace, 'onzio_private'::regnamespace)
         and proname in ('save_tryout', 'save_program_sign_up', 'copy_program', 'copy_tryout', 'delete_tryout',
           'assert_form_free', 'sign_up_settings_begin', 'sign_up_settings_finish', 'is_sign_up_link',
           'registration_form_accepting', 'apply_registration_connect_event') order by 1`,
    );
    expect(rows.map((row) => row.proname)).toEqual([
      "apply_registration_connect_event", "apply_registration_connect_event",
      "registration_form_accepting", "registration_form_accepting",
    ]);
  });
});
