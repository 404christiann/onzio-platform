import { createHash, randomBytes, randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CLUB_IDS, USER_IDS } from "../fixtures/entities";
import { assertSafeTestEnvironment } from "../helpers/environment";
import { localPostgresConfig } from "../helpers/local-postgres";

// SIGNUPS P1 (M1a): the expand-only sign-ups schema in
// supabase/migrations/20261218120000_signups_expand_schema.sql. Each test runs in
// one transaction that is rolled back. Alpha and Bravo each get a row in every
// new table (seeded as the table owner); the tests then act as the owner, as
// Alpha's owner and admin, as Bravo's admin, as outsiders and as anon.

const BRAVO_ADMIN = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa7";

const SETTINGS_TABLES = [
  "forms",
  "form_fields",
  "form_prices",
  "club_payment_methods",
  "form_payment_methods",
  "waivers",
  "form_waivers",
] as const;

const RECORD_TABLES = [
  "waiver_versions",
  "waiver_requests",
  "waiver_signatures",
  "signups",
  "signup_payments",
  "signup_payment_attempts",
  "signup_payment_events",
] as const;

const ONZIO_TABLES = [...SETTINGS_TABLES, ...RECORD_TABLES];
const PRIVATE_TABLES = ["payment_provider_events", "signup_action_receipts"] as const;

type PgError = { code?: string; message: string };

type Seed = {
  club: string;
  form: string;
  field: string;
  price: string;
  method: string;
  waiver: string;
  otherWaiver: string;
  version: string;
  otherVersion: string;
  body: string;
  digest: string;
  signup: string;
  request: string;
  otherRequest: string;
  signature: string;
  payment: string;
  attempt: string;
  event: string;
};

let db: Client;
let alpha: Seed;
let bravo: Seed;

function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function hex64(): string {
  return randomBytes(32).toString("hex");
}

async function q(sql: string, values: unknown[] = []) {
  return db.query(sql, values);
}

async function asOwner(): Promise<void> {
  await q("reset role");
  await q("select set_config('request.jwt.claims', '', true)");
}

async function asAnon(): Promise<void> {
  await asOwner();
  await q("set local role anon");
}

// A club session the club-access helpers accept (fresh amr timestamp), as page-telemetry.test.ts does.
async function asUser(userId: string): Promise<void> {
  await asOwner();
  const { rows } = await q("select floor(extract(epoch from now()))::bigint as second");
  const timestamp = Number(rows[0].second);
  await q("select set_config('request.jwt.claims', $1, true)", [
    JSON.stringify({ sub: userId, role: "authenticated", aal: "aal1", amr: [{ method: "otp", timestamp }] }),
  ]);
  await q("set local role authenticated");
}

async function asService(): Promise<void> {
  await asOwner();
  await q("set local role service_role");
}

// Runs one statement that must fail; the savepoint keeps the test transaction (and the current role) usable.
async function failure(sql: string, values: unknown[] = []): Promise<PgError> {
  await q("savepoint expected_failure");
  try {
    await q(sql, values);
  } catch (caught) {
    await q("rollback to savepoint expected_failure");
    return caught as PgError;
  }
  await q("release savepoint expected_failure");
  throw new Error(`expected a database error, but the statement succeeded: ${sql}`);
}

async function expectFailure(code: string, sql: string, values: unknown[] = [], message?: string): Promise<void> {
  const error = await failure(sql, values);
  expect(error.code, `${sql}: ${error.message}`).toBe(code);
  if (message) expect(error.message).toContain(message);
}

async function clubIds(table: string, schema = "onzio"): Promise<string[]> {
  const { rows } = await q(`select club_id from ${schema}.${table} where club_id = any($1::uuid[])`, [
    [CLUB_IDS.alpha, CLUB_IDS.bravo],
  ]);
  return [...new Set(rows.map((row) => row.club_id as string))].sort();
}

async function count(table: string, club: string): Promise<number> {
  const { rows } = await q(`select count(*)::int as n from ${table} where club_id = $1`, [club]);
  return rows[0].n;
}

async function digest(table: string, club: string): Promise<string> {
  const { rows } = await q(
    `select md5(coalesce(string_agg(t::text, '|' order by t::text), '')) as d from ${table} t where club_id = $1`,
    [club],
  );
  return rows[0].d;
}

// One row in every new onzio table for the club (two waivers and versions, so a signature can name
// the wrong one), with both circular references set. Inserted as the table owner.
async function seed(club: string): Promise<Seed> {
  const body = `Liability waiver ${randomUUID()}`;
  const otherBody = `Photo release ${randomUUID()}`;
  const s: Seed = {
    club,
    form: randomUUID(),
    field: randomUUID(),
    price: randomUUID(),
    method: randomUUID(),
    waiver: randomUUID(),
    otherWaiver: randomUUID(),
    version: randomUUID(),
    otherVersion: randomUUID(),
    body,
    digest: sha256(body),
    signup: randomUUID(),
    request: randomUUID(),
    otherRequest: randomUUID(),
    signature: randomUUID(),
    payment: randomUUID(),
    attempt: randomUUID(),
    event: "",
  };
  await q("insert into onzio.forms (club_id, id, slug, title) values ($1, $2, $3, 'Spring sign-up')", [
    club,
    s.form,
    `contract-${s.form.slice(0, 8)}`,
  ]);
  await q(
    "insert into onzio.form_fields (club_id, id, form_id, field_key, label, field_type) values ($1, $2, $3, 'player_name', 'Player name', 'name')",
    [club, s.field, s.form],
  );
  await q(
    "insert into onzio.form_prices (club_id, id, form_id, label, amount_cents) values ($1, $2, $3, 'Full season', 12500)",
    [club, s.price, s.form],
  );
  await q(
    "insert into onzio.club_payment_methods (club_id, id, kind, label, instructions) values ($1, $2, 'manual', 'Cash', 'Pay at the first session')",
    [club, s.method],
  );
  await q("insert into onzio.form_payment_methods (club_id, form_id, method_id) values ($1, $2, $3)", [
    club,
    s.form,
    s.method,
  ]);
  await q("insert into onzio.waivers (club_id, id, title) values ($1, $2, 'Liability waiver'), ($1, $3, 'Photo release')", [
    club,
    s.waiver,
    s.otherWaiver,
  ]);
  await q(
    `insert into onzio.waiver_versions (club_id, id, waiver_id, version_number, body, content_sha256)
     values ($1, $2, $3, 1, $4, $5), ($1, $6, $7, 1, $8, $9)`,
    [club, s.version, s.waiver, body, s.digest, s.otherVersion, s.otherWaiver, otherBody, sha256(otherBody)],
  );
  await q("update onzio.waivers set current_version_id = $3 where club_id = $1 and id = $2", [club, s.waiver, s.version]);
  await q("update onzio.waivers set current_version_id = $3 where club_id = $1 and id = $2", [
    club,
    s.otherWaiver,
    s.otherVersion,
  ]);
  await q("insert into onzio.form_waivers (club_id, form_id, waiver_id) values ($1, $2, $3)", [club, s.form, s.waiver]);
  await q(
    `insert into onzio.signups (club_id, id, form_id, submission_id, participant_type, answers, contact_email,
       price_option_id, price_label, amount_cents, status_token_hash)
     values ($1, $2, $3, $4, 'adult', $5::jsonb, '  Parent.Contract@Example.COM ', $6, 'Full season', 12500, $7)`,
    [club, s.signup, s.form, randomUUID(), JSON.stringify({ registrant_name: "Pat Parent" }), s.price, hex64()],
  );
  await q(
    `insert into onzio.waiver_requests (club_id, id, waiver_id, signup_id, recipient_email, token_hash, expires_at)
     values ($1, $2, $3, $4, ' Parent.Contract@Example.COM', $5, now() + interval '7 days'),
            ($1, $6, $7, null, 'standalone@example.com', $8, now() + interval '7 days')`,
    [club, s.request, s.waiver, s.signup, hex64(), s.otherRequest, s.otherWaiver, hex64()],
  );
  await q(
    `insert into onzio.waiver_signatures (club_id, id, waiver_id, waiver_version_id, content_sha256, signer_email,
       typed_name, signup_id, request_id)
     values ($1, $2, $3, $4, $5, 'Parent.Contract@Example.COM', 'Pat Parent', $6, $7)`,
    [club, s.signature, s.waiver, s.version, s.digest, s.signup, s.request],
  );
  await q(
    "insert into onzio.signup_payments (club_id, id, signup_id, amount_cents, method_id, method_kind, provider) values ($1, $2, $3, 12500, $4, 'manual', 'manual')",
    [club, s.payment, s.signup, s.method],
  );
  await q(
    `insert into onzio.signup_payment_attempts (club_id, id, payment_id, provider, environment, provider_checkout_id, expires_at)
     values ($1, $2, $3, 'stripe', 'test', $4, now() + interval '1 hour')`,
    [club, s.attempt, s.payment, `cs_test_${s.attempt.replaceAll("-", "")}`],
  );
  await q("update onzio.signup_payments set paid_attempt_id = $3 where club_id = $1 and id = $2", [
    club,
    s.payment,
    s.attempt,
  ]);
  const event = await q(
    "insert into onzio.signup_payment_events (club_id, payment_id, to_status, actor_type) values ($1, $2, 'unpaid', 'system') returning id",
    [club, s.payment],
  );
  s.event = String(event.rows[0].id);
  return s;
}

async function seedPrivate(club: string): Promise<void> {
  await q(
    `insert into onzio_private.payment_provider_events (provider, event_id, club_id, environment, event_type, payload_digest)
     values ('stripe', $1, $2, 'test', 'checkout.session.completed', $3)`,
    [`evt_${randomUUID().replaceAll("-", "")}`, club, hex64()],
  );
  await q(
    "insert into onzio_private.signup_action_receipts (club_id, operation_id, action, response) values ($1, $2, 'submit', '{}'::jsonb)",
    [club, randomUUID()],
  );
}

beforeEach(async () => {
  assertSafeTestEnvironment();
  db = new Client(localPostgresConfig());
  await db.connect();
  await db.query("begin");
  alpha = await seed(CLUB_IDS.alpha);
  bravo = await seed(CLUB_IDS.bravo);
});

afterEach(async () => {
  if (db) {
    await db.query("rollback");
    await db.end();
  }
});

describe("schema shape", () => {
  it("enables row-level security on every new table", async () => {
    const { rows } = await q(
      `select n.nspname || '.' || c.relname as name, c.relrowsecurity as rls
       from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where (n.nspname = 'onzio' and c.relname = any($1::text[]))
          or (n.nspname = 'onzio_private' and c.relname = any($2::text[]))
       order by 1`,
      [ONZIO_TABLES, PRIVATE_TABLES],
    );
    expect(rows).toHaveLength(ONZIO_TABLES.length + PRIVATE_TABLES.length);
    for (const row of rows) expect(row.rls, row.name).toBe(true);
  });

  it("keys every new onzio table by club first", async () => {
    for (const table of ONZIO_TABLES) {
      const { rows } = await q(
        `select a.attname
         from pg_constraint con
         join pg_attribute a on a.attrelid = con.conrelid and a.attnum = con.conkey[1]
         where con.conrelid = $1::regclass and con.contype = 'p'`,
        [`onzio.${table}`],
      );
      expect(rows.map((row) => row.attname), `${table} primary key starts with club_id`).toEqual(["club_id"]);
    }
  });

  it("normalizes contact and signer emails in generated columns", async () => {
    const { rows } = await q(
      `select s.contact_email_normalized, r.recipient_email_normalized, w.signer_email_normalized
       from onzio.signups s
       join onzio.waiver_requests r on r.club_id = s.club_id and r.signup_id = s.id
       join onzio.waiver_signatures w on w.club_id = s.club_id and w.signup_id = s.id
       where s.club_id = $1 and s.id = $2`,
      [alpha.club, alpha.signup],
    );
    expect(rows).toEqual([
      {
        contact_email_normalized: "parent.contract@example.com",
        recipient_email_normalized: "parent.contract@example.com",
        signer_email_normalized: "parent.contract@example.com",
      },
    ]);
    await expectFailure(
      "428C9",
      "update onzio.signups set contact_email_normalized = 'x' where club_id = $1 and id = $2",
      [alpha.club, alpha.signup],
    );
  });

  it("enforces the value checks", async () => {
    await expectFailure(
      "23514",
      "insert into onzio.forms (club_id, slug, title, capacity) values ($1, 'zero-capacity', 'Zero', 0)",
      [alpha.club],
    );
    await expectFailure(
      "23514",
      "insert into onzio.forms (club_id, slug, title, currency) values ($1, 'euro', 'Euro', 'eur')",
      [alpha.club],
    );
    await expectFailure(
      "23514",
      "insert into onzio.form_prices (club_id, form_id, label, amount_cents) values ($1, $2, 'Free', 0)",
      [alpha.club, alpha.form],
    );
    // A price option without its amount (or the reverse) is refused.
    await expectFailure(
      "23514",
      `insert into onzio.signups (club_id, form_id, submission_id, participant_type, answers, contact_email,
         price_option_id, status_token_hash)
       values ($1, $2, $3, 'adult', '{}'::jsonb, 'a@example.com', $4, $5)`,
      [alpha.club, alpha.form, randomUUID(), alpha.price, hex64()],
    );
    await expectFailure(
      "23514",
      `insert into onzio.signups (club_id, form_id, submission_id, participant_type, answers, contact_email,
         status_token_hash)
       values ($1, $2, $3, 'adult', '[]'::jsonb, 'a@example.com', $4)`,
      [alpha.club, alpha.form, randomUUID(), hex64()],
    );
    await expectFailure(
      "23505",
      `insert into onzio.signups (club_id, form_id, submission_id, participant_type, answers, contact_email,
         status_token_hash)
       select club_id, form_id, submission_id, participant_type, answers, contact_email, $3
       from onzio.signups where club_id = $1 and id = $2`,
      [alpha.club, alpha.signup, hex64()],
    );
    // A confirmed status needs confirmed_at, and an unpaid one must not have it.
    await expectFailure(
      "23514",
      "update onzio.signup_payments set status = 'paid' where club_id = $1 and id = $2",
      [alpha.club, alpha.payment],
    );
    await expectFailure(
      "23514",
      "update onzio.signup_payments set confirmed_at = now() where club_id = $1 and id = $2",
      [alpha.club, alpha.payment],
    );
    await expectFailure(
      "23514",
      "update onzio.signup_payments set amount_refunded_cents = amount_cents + 1 where club_id = $1 and id = $2",
      [alpha.club, alpha.payment],
    );
    const paid = await q(
      "update onzio.signup_payments set status = 'paid', confirmed_at = now(), confirmed_via = 'staff' where club_id = $1 and id = $2",
      [alpha.club, alpha.payment],
    );
    expect(paid.rowCount).toBe(1);
    await expectFailure(
      "23514",
      "insert into onzio.signup_payment_events (club_id, payment_id, to_status, actor_type, reason) values ($1, $2, 'paid', 'user', $3)",
      [alpha.club, alpha.payment, "x".repeat(501)],
    );
    await expectFailure(
      "23514",
      "update onzio.signup_payment_attempts set outcome = 'lost' where club_id = $1 and id = $2",
      [alpha.club, alpha.attempt],
    );
    await expectFailure(
      "23505",
      `insert into onzio.signup_payment_attempts (club_id, payment_id, provider, environment, provider_checkout_id, expires_at)
       select club_id, payment_id, provider, environment, provider_checkout_id, expires_at
       from onzio.signup_payment_attempts where club_id = $1 and id = $2`,
      [alpha.club, alpha.attempt],
    );
    await expectFailure(
      "23514",
      "update onzio.waiver_requests set reminder_count = -1 where club_id = $1 and id = $2",
      [alpha.club, alpha.request],
    );
  });
});

describe("cross-club isolation", () => {
  it("shows each club's staff only their own club's rows in every new table", async () => {
    for (const userId of [USER_IDS.ownerAal2, USER_IDS.adminAal2]) {
      await asUser(userId);
      for (const table of ONZIO_TABLES) {
        expect(await clubIds(table), `${table} as an Alpha member`).toEqual([CLUB_IDS.alpha]);
      }
    }
    await asUser(BRAVO_ADMIN);
    for (const table of ONZIO_TABLES) {
      expect(await clubIds(table), `${table} as a Bravo admin`).toEqual([CLUB_IDS.bravo]);
    }
    for (const userId of [USER_IDS.unaffiliated, USER_IDS.removed]) {
      await asUser(userId);
      for (const table of ONZIO_TABLES) {
        expect(await clubIds(table), `${table} as a non-member`).toEqual([]);
      }
    }
  });

  it("refuses Alpha staff writes to Bravo's settings rows", async () => {
    await asUser(USER_IDS.ownerAal2);
    await expectFailure(
      "42501",
      "insert into onzio.forms (club_id, slug, title) values ($1, 'stolen', 'Stolen')",
      [CLUB_IDS.bravo],
    );
    await expectFailure(
      "42501",
      "insert into onzio.club_payment_methods (club_id, kind, label) values ($1, 'manual', 'Stolen')",
      [CLUB_IDS.bravo],
    );
    for (const table of SETTINGS_TABLES) {
      const column = table === "form_payment_methods" ? "method_id" : table === "form_waivers" ? "position" : "club_id";
      const update = await q(`update onzio.${table} set ${column} = ${column} where club_id = $1`, [CLUB_IDS.bravo]);
      expect(update.rowCount, `${table} update`).toBe(0);
      const remove = await q(`delete from onzio.${table} where club_id = $1`, [CLUB_IDS.bravo]);
      expect(remove.rowCount, `${table} delete`).toBe(0);
    }
    // Alpha's own rows are editable by the same session.
    const own = await q("update onzio.forms set title = 'Renamed' where club_id = $1 and id = $2", [
      alpha.club,
      alpha.form,
    ]);
    expect(own.rowCount).toBe(1);
    await asOwner();
    for (const table of SETTINGS_TABLES) {
      expect(await count(`onzio.${table}`, CLUB_IDS.bravo), `${table} Bravo rows intact`).toBeGreaterThan(0);
    }
  });

  it("rejects every composite reference to another club's row", async () => {
    const cases: Array<[string, string, unknown[]]> = [
      [
        "form_fields -> forms",
        "insert into onzio.form_fields (club_id, form_id, field_key, label, field_type) values ($1, $2, 'x', 'X', 'name')",
        [alpha.club, bravo.form],
      ],
      [
        "form_prices -> forms",
        "insert into onzio.form_prices (club_id, form_id, label, amount_cents) values ($1, $2, 'X', 100)",
        [alpha.club, bravo.form],
      ],
      [
        "form_payment_methods -> club_payment_methods",
        "insert into onzio.form_payment_methods (club_id, form_id, method_id) values ($1, $2, $3)",
        [alpha.club, alpha.form, bravo.method],
      ],
      [
        "form_waivers -> waivers",
        "insert into onzio.form_waivers (club_id, form_id, waiver_id) values ($1, $2, $3)",
        [alpha.club, alpha.form, bravo.otherWaiver],
      ],
      [
        "waiver_versions -> waivers",
        "insert into onzio.waiver_versions (club_id, waiver_id, version_number, body, content_sha256) values ($1, $2, 2, 'Body', $3)",
        [alpha.club, bravo.waiver, sha256("Body")],
      ],
      [
        "signups -> forms",
        `insert into onzio.signups (club_id, form_id, submission_id, participant_type, answers, contact_email, status_token_hash)
         values ($1, $2, $3, 'adult', '{}'::jsonb, 'a@example.com', $4)`,
        [alpha.club, bravo.form, randomUUID(), hex64()],
      ],
      [
        "signups -> form_prices",
        `insert into onzio.signups (club_id, form_id, submission_id, participant_type, answers, contact_email,
           price_option_id, price_label, amount_cents, status_token_hash)
         values ($1, $2, $3, 'adult', '{}'::jsonb, 'a@example.com', $4, 'X', 100, $5)`,
        [alpha.club, alpha.form, randomUUID(), bravo.price, hex64()],
      ],
      [
        "waiver_requests -> waivers",
        "insert into onzio.waiver_requests (club_id, waiver_id, recipient_email, token_hash, expires_at) values ($1, $2, 'a@example.com', $3, now() + interval '1 day')",
        [alpha.club, bravo.waiver, hex64()],
      ],
      [
        "waiver_requests -> signups",
        "insert into onzio.waiver_requests (club_id, waiver_id, signup_id, recipient_email, token_hash, expires_at) values ($1, $2, $3, 'a@example.com', $4, now() + interval '1 day')",
        [alpha.club, alpha.waiver, bravo.signup, hex64()],
      ],
      [
        "waiver_signatures -> waiver_versions",
        "insert into onzio.waiver_signatures (club_id, waiver_id, waiver_version_id, content_sha256, signer_email, typed_name) values ($1, $2, $3, $4, 'a@example.com', 'Pat Parent')",
        [alpha.club, alpha.waiver, bravo.version, bravo.digest],
      ],
      [
        "waiver_signatures -> signups",
        "insert into onzio.waiver_signatures (club_id, waiver_id, waiver_version_id, content_sha256, signer_email, typed_name, signup_id) values ($1, $2, $3, $4, 'a@example.com', 'Pat Parent', $5)",
        [alpha.club, alpha.waiver, alpha.version, alpha.digest, bravo.signup],
      ],
      [
        "signup_payments -> signups",
        "insert into onzio.signup_payments (club_id, signup_id, amount_cents) values ($1, $2, 100)",
        [alpha.club, bravo.signup],
      ],
      [
        // An update: the signup already has its one payment (signup_payments_one_per_signup_key, P2).
        "signup_payments -> club_payment_methods",
        "update onzio.signup_payments set method_id = $3 where club_id = $1 and id = $2",
        [alpha.club, alpha.payment, bravo.method],
      ],
      [
        "signup_payment_attempts -> signup_payments",
        `insert into onzio.signup_payment_attempts (club_id, payment_id, provider, environment, provider_checkout_id, expires_at)
         values ($1, $2, 'stripe', 'test', $3, now() + interval '1 hour')`,
        [alpha.club, bravo.payment, `cs_test_${randomUUID().replaceAll("-", "")}`],
      ],
      [
        "signup_payment_events -> signup_payments",
        "insert into onzio.signup_payment_events (club_id, payment_id, to_status, actor_type) values ($1, $2, 'unpaid', 'system')",
        [alpha.club, bravo.payment],
      ],
    ];
    for (const [name, sql, values] of cases) {
      const error = await failure(sql, values);
      expect(error.code, `${name}: ${error.message}`).toBe("23503");
    }

    // The two circular references are deferred; checked immediately here.
    await q("savepoint deferred_checks");
    await q("set constraints onzio.waivers_club_id_current_version_id_fkey, onzio.signup_payments_club_id_paid_attempt_id_fkey immediate");
    await expectFailure("23503", "update onzio.waivers set current_version_id = $3 where club_id = $1 and id = $2", [
      alpha.club,
      alpha.waiver,
      bravo.version,
    ]);
    await expectFailure(
      "23503",
      "update onzio.signup_payments set paid_attempt_id = $3 where club_id = $1 and id = $2",
      [alpha.club, alpha.payment, bravo.attempt],
    );
    await q("rollback to savepoint deferred_checks");
  });
});

describe("record-table immutability", () => {
  it("never updates or deletes waiver versions, waiver signatures or payment events", async () => {
    // Fire the deferred FK checks now so no pending trigger events make TRUNCATE fail with 55006.
    await q("set constraints all immediate");
    const rows: Array<[string, string, unknown[]]> = [
      ["waiver_versions", "body = body || ' edited'", [alpha.club, alpha.version]],
      ["waiver_signatures", "typed_name = 'Someone Else'", [alpha.club, alpha.signature]],
      ["signup_payment_events", "to_status = 'paid'", [alpha.club, alpha.event]],
    ];
    for (const [table, assignment, key] of rows) {
      await expectFailure(
        "55000",
        `update onzio.${table} set ${assignment} where club_id = $1 and id = $2`,
        key,
        "SIGNUP_RECORD_APPEND_ONLY",
      );
      await expectFailure("55000", `delete from onzio.${table} where club_id = $1 and id = $2`, key, "SIGNUP_RECORD_APPEND_ONLY");
      await expectFailure("55000", `truncate onzio.${table} cascade`, [], "SIGNUP_RECORD_APPEND_ONLY");
    }
  });

  it("refuses a waiver version whose digest is not the SHA-256 of its body", async () => {
    await expectFailure(
      "23514",
      "insert into onzio.waiver_versions (club_id, waiver_id, version_number, body, content_sha256) values ($1, $2, 2, 'New body', $3)",
      [alpha.club, alpha.waiver, sha256("Other body")],
      "WAIVER_VERSION_DIGEST_MISMATCH",
    );
    await expectFailure(
      "23514",
      "insert into onzio.waiver_versions (club_id, waiver_id, version_number, body, content_sha256) values ($1, $2, 2, 'New body', 'not-hex')",
      [alpha.club, alpha.waiver],
    );
    const ok = await q(
      "insert into onzio.waiver_versions (club_id, waiver_id, version_number, body, content_sha256) values ($1, $2, 2, $3, $4)",
      [alpha.club, alpha.waiver, "Nouvelle version – été", sha256("Nouvelle version – été")],
    );
    expect(ok.rowCount).toBe(1);
    await expectFailure(
      "23505",
      "insert into onzio.waiver_versions (club_id, waiver_id, version_number, body, content_sha256) values ($1, $2, 2, 'Dup', $3)",
      [alpha.club, alpha.waiver, sha256("Dup")],
    );
  });

  it("refuses a signature whose version, digest or request does not match the signed waiver", async () => {
    const insert =
      `insert into onzio.waiver_signatures (club_id, waiver_id, waiver_version_id, content_sha256, signer_email, typed_name, request_id)
       values ($1, $2, $3, $4, 'a@example.com', 'Pat Parent', $5)`;
    await expectFailure("23514", insert, [alpha.club, alpha.waiver, alpha.version, sha256("tampered"), null], "WAIVER_SIGNATURE_DIGEST_MISMATCH");
    await expectFailure(
      "23514",
      insert,
      [alpha.club, alpha.otherWaiver, alpha.version, alpha.digest, null],
      "WAIVER_SIGNATURE_VERSION_MISMATCH",
    );
    await expectFailure(
      "23514",
      insert,
      [alpha.club, alpha.waiver, alpha.version, alpha.digest, alpha.otherRequest],
      "WAIVER_SIGNATURE_REQUEST_MISMATCH",
    );
    await expectFailure("23514", insert.replace("'Pat Parent'", "' P '"), [alpha.club, alpha.waiver, alpha.version, alpha.digest, null]);
    const ok = await q(insert, [alpha.club, alpha.waiver, alpha.version, alpha.digest, alpha.request]);
    expect(ok.rowCount).toBe(1);
  });

  it("freezes a signup's identity, answers and price snapshot but lets its lifecycle move", async () => {
    const frozen: Array<[string, unknown]> = [
      ["club_id", CLUB_IDS.bravo],
      ["id", randomUUID()],
      ["form_id", randomUUID()],
      ["submission_id", randomUUID()],
      ["participant_type", "minor"],
      ["answers", JSON.stringify({ registrant_name: "Someone Else" })],
      ["contact_email", "other@example.com"],
      ["price_option_id", null],
      ["price_label", "Discount"],
      ["amount_cents", 1],
      ["status_token_hash", hex64()],
      ["submitted_at", "2020-01-01T00:00:00Z"],
    ];
    for (const [column, value] of frozen) {
      await expectFailure(
        "55000",
        `update onzio.signups set ${column} = $3 where club_id = $1 and id = $2`,
        [alpha.club, alpha.signup, value],
        "SIGNUP_FROZEN_COLUMN",
      );
    }
    const lifecycle = await q(
      `update onzio.signups set spot_confirmed_at = now(), cancelled_at = now(), cancelled_by = $3
       where club_id = $1 and id = $2`,
      [alpha.club, alpha.signup, USER_IDS.ownerAal2],
    );
    expect(lifecycle.rowCount).toBe(1);
    const uncancel = await q(
      "update onzio.signups set cancelled_at = null, cancelled_by = null where club_id = $1 and id = $2",
      [alpha.club, alpha.signup],
    );
    expect(uncancel.rowCount).toBe(1);
  });

  it("refuses deletes of signups, payments and payment attempts outside the purge", async () => {
    // Fire the deferred FK checks now so no pending trigger events make TRUNCATE fail with 55006.
    await q("set constraints all immediate");
    for (const [table, id] of [
      ["signups", alpha.signup],
      ["signup_payments", alpha.payment],
      ["signup_payment_attempts", alpha.attempt],
    ] as const) {
      await expectFailure("55000", `delete from onzio.${table} where club_id = $1 and id = $2`, [alpha.club, id], "SIGNUP_RECORD_NO_DELETE");
      await expectFailure("55000", `truncate onzio.${table} cascade`, [], "SIGNUP_RECORD_");
    }
    // Payment rows still move forward (status, refunds); only deletes are refused.
    const refund = await q(
      "update onzio.signup_payments set status = 'refunded', confirmed_at = now(), confirmed_via = 'staff', amount_refunded_cents = 500 where club_id = $1 and id = $2",
      [alpha.club, alpha.payment],
    );
    expect(refund.rowCount).toBe(1);
  });

  it("lets deletes through only while the transaction-local purge flag is set", async () => {
    expect((await q("select onzio_private.is_purging() as purging")).rows[0].purging).toBe(false);
    await q("savepoint purging");
    await q("select set_config('onzio.purging', 'true', true)");
    expect((await q("select onzio_private.is_purging() as purging")).rows[0].purging).toBe(true);
    const removed = await q("delete from onzio.signup_payment_events where club_id = $1 and id = $2", [
      alpha.club,
      alpha.event,
    ]);
    expect(removed.rowCount).toBe(1);
    // Updates of append-only rows stay refused even while purging.
    await expectFailure("55000", "update onzio.waiver_versions set body = 'x' where club_id = $1 and id = $2", [
      alpha.club,
      alpha.version,
    ]);
    await q("rollback to savepoint purging");
    expect((await q("select onzio_private.is_purging() as purging")).rows[0].purging).toBe(false);
    expect(await count("onzio.signup_payment_events", alpha.club)).toBe(1);
  });
});

describe("direct-write lockdown", () => {
  it("grants no API role a write on any record table, and no anon access to any new table", async () => {
    const { rows } = await q(
      `select t.name, r.role, p.privilege,
              has_table_privilege(r.role::name, ('onzio.' || t.name)::regclass, p.privilege) as granted
       from unnest($1::text[]) as t(name)
       cross join unnest(array['anon', 'authenticated', 'service_role']) as r(role)
       cross join unnest(array['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) as p(privilege)`,
      [RECORD_TABLES],
    );
    expect(rows.filter((row) => row.granted)).toEqual([]);

    const anon = await q(
      `select t.name, p.privilege
       from unnest($1::text[]) as t(name)
       cross join unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) as p(privilege)
       where has_table_privilege('anon', ('onzio.' || t.name)::regclass, p.privilege)`,
      [ONZIO_TABLES],
    );
    expect(anon.rows).toEqual([]);

    const privateGrants = await q(
      `select t.name, r.role, p.privilege
       from unnest($1::text[]) as t(name)
       cross join unnest(array['anon', 'authenticated']) as r(role)
       cross join unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) as p(privilege)
       where has_table_privilege(r.role::name, ('onzio_private.' || t.name)::regclass, p.privilege)`,
      [PRIVATE_TABLES],
    );
    expect(privateGrants.rows).toEqual([]);
  });

  it("refuses club staff inserts, updates and deletes on every record table", async () => {
    await asUser(USER_IDS.ownerAal2);
    for (const table of RECORD_TABLES) {
      await expectFailure("42501", `insert into onzio.${table} (club_id) values ($1)`, [alpha.club]);
      await expectFailure("42501", `update onzio.${table} set club_id = club_id where club_id = $1`, [alpha.club]);
      await expectFailure("42501", `delete from onzio.${table} where club_id = $1`, [alpha.club]);
    }
  });

  it("refuses anon every read and write on every new table", async () => {
    await asAnon();
    for (const table of ONZIO_TABLES) {
      await expectFailure("42501", `select * from onzio.${table} limit 1`);
      await expectFailure("42501", `insert into onzio.${table} (club_id) values ($1)`, [alpha.club]);
      await expectFailure("42501", `update onzio.${table} set club_id = club_id where club_id = $1`, [alpha.club]);
      await expectFailure("42501", `delete from onzio.${table} where club_id = $1`, [alpha.club]);
    }
  });

  it("keeps the private sign-up tables out of anon and authenticated reach", async () => {
    await seedPrivate(alpha.club);
    for (const actor of [asAnon, () => asUser(USER_IDS.ownerAal2)]) {
      await actor();
      for (const table of PRIVATE_TABLES) {
        await expectFailure("42501", `select * from onzio_private.${table} limit 1`);
        await expectFailure("42501", `delete from onzio_private.${table} where club_id = $1`, [alpha.club]);
      }
      await expectFailure(
        "42501",
        `insert into onzio_private.signup_action_receipts (club_id, operation_id, action, response)
         values ($1, $2, 'submit', '{}'::jsonb)`,
        [alpha.club, randomUUID()],
      );
    }
  });
});

describe("club payment methods", () => {
  const insertMethod =
    "insert into onzio.club_payment_methods (club_id, id, kind, provider, label, link_url) values ($1, $2, $3, $4, $5, $6)";

  it("lets the club's owners and admins write them, and nobody else", async () => {
    await asUser(USER_IDS.ownerAal2);
    const ownerMethod = randomUUID();
    await q(insertMethod, [alpha.club, ownerMethod, "provider", "stripe", "Card", null]);
    await asUser(USER_IDS.adminAal2);
    const adminMethod = randomUUID();
    await q(insertMethod, [alpha.club, adminMethod, "manual", null, "Payment link", "https://pay.example.com/club"]);
    expect((await q("update onzio.club_payment_methods set enabled = false where club_id = $1 and id = $2", [alpha.club, ownerMethod])).rowCount).toBe(1);
    expect((await q("delete from onzio.club_payment_methods where club_id = $1 and id = $2", [alpha.club, adminMethod])).rowCount).toBe(1);

    for (const userId of [USER_IDS.unaffiliated, USER_IDS.removed, BRAVO_ADMIN]) {
      await asUser(userId);
      await expectFailure("42501", insertMethod, [alpha.club, randomUUID(), "manual", null, "Sneaky", null]);
      expect((await q("update onzio.club_payment_methods set label = 'Sneaky' where club_id = $1", [alpha.club])).rowCount).toBe(0);
      expect((await q("delete from onzio.club_payment_methods where club_id = $1", [alpha.club])).rowCount).toBe(0);
    }

    // The write policies require an owner/admin role explicitly (club roles are only owner and admin
    // today, so this pins the rule for any future role).
    await asOwner();
    const { rows } = await q(
      `select cmd, coalesce(qual, '') || ' ' || coalesce(with_check, '') as rule
       from pg_policies where schemaname = 'onzio' and tablename = 'club_payment_methods' and cmd <> 'SELECT'
       order by cmd`,
    );
    expect(rows.map((row) => row.cmd)).toEqual(["DELETE", "INSERT", "UPDATE"]);
    for (const row of rows) {
      expect(row.rule, row.cmd).toContain("has_club_role");
      expect(row.rule, row.cmd).toContain("can_mutate_feature");
    }
  });

  it("allows one provider method per provider per club, https links only, and a provider exactly when kind is provider", async () => {
    await q(insertMethod, [alpha.club, randomUUID(), "provider", "stripe", "Card", null]);
    await expectFailure("23505", insertMethod, [alpha.club, randomUUID(), "provider", "stripe", "Card again", null]);
    // Another club, or a manual method, is not a duplicate.
    await q(insertMethod, [bravo.club, randomUUID(), "provider", "stripe", "Card", null]);
    await q(insertMethod, [alpha.club, randomUUID(), "manual", null, "Venmo", "https://venmo.example.com/club"]);
    await q(insertMethod, [alpha.club, randomUUID(), "manual", null, "Venmo again", "https://venmo.example.com/club"]);

    await expectFailure("23514", insertMethod, [alpha.club, randomUUID(), "manual", null, "Plain", "http://pay.example.com"]);
    await expectFailure("23514", insertMethod, [alpha.club, randomUUID(), "manual", null, "Script", "javascript:alert(1)"]);
    await expectFailure("23514", insertMethod, [alpha.club, randomUUID(), "provider", null, "No provider", null]);
    await expectFailure("23514", insertMethod, [alpha.club, randomUUID(), "manual", "square", "Manual with provider", null]);
    await expectFailure("23514", insertMethod, [alpha.club, randomUUID(), "provider", "venmo", "Unknown", null]);
  });
});

describe("payment provider events", () => {
  it("accepts each (provider, event id) once", async () => {
    const insert = `insert into onzio_private.payment_provider_events
      (provider, event_id, club_id, environment, event_type, payload_digest) values ($1, $2, $3, 'test', 'checkout.session.completed', $4)`;
    const eventId = `evt_${randomUUID().replaceAll("-", "")}`;
    await q(insert, ["stripe", eventId, alpha.club, hex64()]);
    await expectFailure("23505", insert, ["stripe", eventId, bravo.club, hex64()]);
    // The same id from another provider is a different event; club_id may be unknown on arrival.
    await q(insert, ["square", eventId, null, hex64()]);
    await expectFailure("23514", insert, ["venmo", `evt_${randomUUID()}`, alpha.club, hex64()]);
  });
});

describe("archived-club purge", () => {
  it("deletes an archived club with rows in every new table and leaves other clubs' sign-up rows unchanged", async () => {
    const club = randomUUID();
    const slug = `signups-purge-${club.slice(0, 8)}`;
    const exportId = `export_${club}`;
    await q(
      "insert into onzio.clubs (id, slug, name, lifecycle, public_access, tier, archived_at) values ($1, $2, 'Signups Purge', 'archived', 'suspended', 'starter', now())",
      [club, slug],
    );
    await q(
      `insert into onzio.club_exports (id, club_id, club_slug, checksum_sha256, object_count, row_count, storage_reference, created_by)
       values ($1, $2, $3, repeat('b', 64), 1, 1, 'local://signups-purge', $4)`,
      [exportId, club, slug, USER_IDS.ownerAal2],
    );
    await seed(club);
    await seedPrivate(club);
    // A paid payment confirmed by the provider, so its attempt is the circular paid_attempt_id target.
    const { rows: pay } = await q("select id from onzio.signup_payments where club_id = $1", [club]);
    await q(
      "update onzio.signup_payments set status = 'paid', confirmed_at = now(), confirmed_via = 'provider_event' where club_id = $1 and id = $2",
      [club, pay[0].id],
    );

    const tables = [
      ...ONZIO_TABLES.map((table) => `onzio.${table}`),
      ...PRIVATE_TABLES.map((table) => `onzio_private.${table}`),
    ];
    const expected: Record<string, number> = {};
    for (const table of tables) {
      expected[table] = await count(table, club);
      expect(expected[table], `${table} has a fixture row`).toBeGreaterThan(0);
    }
    expect((await q("select count(*)::int as n from onzio.waivers where club_id = $1 and current_version_id is not null", [club])).rows[0].n).toBe(2);
    expect((await q("select count(*)::int as n from onzio.signup_payments where club_id = $1 and paid_attempt_id is not null", [club])).rows[0].n).toBe(1);

    await seedPrivate(CLUB_IDS.alpha);
    const alphaBefore: Record<string, string> = {};
    for (const table of tables) alphaBefore[table] = await digest(table, CLUB_IDS.alpha);

    await asService();
    const { rows } = await q("select onzio.purge_archived_club($1, $2, $3, $4) as result", [
      club,
      exportId,
      slug,
      USER_IDS.ownerAal2,
    ]);
    await asOwner();
    const result = rows[0].result;

    expect(result.status).toBe("purged");
    expect(result.rows_deleted["onzio.clubs"]).toBe(1);
    for (const table of tables) {
      expect(result.rows_deleted[table], `${table} counted`).toBe(expected[table]);
      expect(await count(table, club), `${table} emptied`).toBe(0);
    }
    expect((await q("select count(*)::int as n from onzio.clubs where id = $1", [club])).rows[0].n).toBe(0);
    for (const table of tables) {
      expect(await digest(table, CLUB_IDS.alpha), `${table} Alpha rows unchanged`).toBe(alphaBefore[table]);
    }
  });
});

describe("settings audit", () => {
  it("audits every settings-table change by field name only, without any values", async () => {
    const marker = "Pat.Private@Example.com";
    // The seed in beforeEach wrote audit rows of its own; only rows after this point are this test's.
    const { rows: last } = await q("select coalesce(max(id), 0)::bigint as id from onzio.audit_events");
    const after = last[0].id;
    await asUser(USER_IDS.ownerAal2);
    const form = randomUUID();
    const method = randomUUID();
    const waiver = randomUUID();
    const field = randomUUID();
    const price = randomUUID();
    await q("insert into onzio.forms (club_id, id, slug, title, description) values ($1, $2, $3, 'Audit form', $4)", [
      alpha.club,
      form,
      `audit-${form.slice(0, 8)}`,
      `Questions? ${marker}`,
    ]);
    await q("update onzio.forms set description = $3 where club_id = $1 and id = $2", [alpha.club, form, `Ask ${marker}`]);
    await q(
      "insert into onzio.form_fields (club_id, id, form_id, field_key, label, field_type) values ($1, $2, $3, 'guardian_email', $4, 'email')",
      [alpha.club, field, form, marker],
    );
    await q("insert into onzio.form_prices (club_id, id, form_id, label, amount_cents) values ($1, $2, $3, $4, 4200)", [
      alpha.club,
      price,
      form,
      marker,
    ]);
    await q(
      "insert into onzio.club_payment_methods (club_id, id, kind, label, instructions) values ($1, $2, 'manual', 'Zelle', $3)",
      [alpha.club, method, `Send to ${marker}`],
    );
    await q("insert into onzio.form_payment_methods (club_id, form_id, method_id) values ($1, $2, $3)", [alpha.club, form, method]);
    await q("insert into onzio.waivers (club_id, id, title) values ($1, $2, $3)", [alpha.club, waiver, marker]);
    await q("insert into onzio.form_waivers (club_id, form_id, waiver_id) values ($1, $2, $3)", [alpha.club, form, waiver]);
    await q("delete from onzio.form_waivers where club_id = $1 and form_id = $2", [alpha.club, form]);

    await asOwner();
    const { rows } = await q(
      `select resource_type, resource_id, operation, actor_user_id, actor_type, club_id, payload
       from onzio.audit_events
       where club_id = $1 and resource_type = any($2::text[]) and id > $3
       order by id`,
      [alpha.club, SETTINGS_TABLES, after],
    );
    const seen = rows.map((row) => `${row.resource_type}:${row.operation}`);
    expect(seen).toEqual([
      "forms:insert",
      "forms:update",
      "form_fields:insert",
      "form_prices:insert",
      "club_payment_methods:insert",
      "form_payment_methods:insert",
      "waivers:insert",
      "form_waivers:insert",
      "form_waivers:delete",
    ]);
    for (const row of rows) {
      expect(row.actor_user_id).toBe(USER_IDS.ownerAal2);
      expect(row.actor_type).toBe("user");
      expect(Object.keys(row.payload)).toEqual(["changed_fields"]);
      expect(Array.isArray(row.payload.changed_fields)).toBe(true);
      const text = JSON.stringify(row.payload).toLowerCase();
      expect(text).not.toContain(marker.toLowerCase());
      expect(text).not.toContain("example.com");
    }
    expect(rows.find((row) => row.resource_type === "forms")?.resource_id).toBe(form);
    expect(rows.find((row) => row.resource_type === "club_payment_methods")?.payload.changed_fields).toContain("instructions");

    // Record tables carry no content audit trigger: their history is the rows themselves.
    const { rows: recordAudits } = await q(
      "select count(*)::int as n from onzio.audit_events where resource_type = any($1::text[])",
      [RECORD_TABLES],
    );
    expect(recordAudits[0].n).toBe(0);
  });
});
