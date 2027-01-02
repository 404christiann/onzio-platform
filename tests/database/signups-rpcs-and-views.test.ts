import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Client } from "pg";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CLUB_IDS, USER_IDS } from "../fixtures/entities";
import { assertSafeTestEnvironment } from "../helpers/environment";
import { localPostgresConfig } from "../helpers/local-postgres";

// SIGNUPS P2 (M1b): the sign-up functions, onzio.signup_list and form save/publish/undo in
// supabase/migrations/20261219120000_signups_rpcs_and_views.sql. Each test runs in one transaction
// that is rolled back, except the concurrency test, which commits its own form on separate
// connections and removes it afterwards.

const MIGRATION = resolve(__dirname, "../../supabase/migrations/20261219120000_signups_rpcs_and_views.sql");
const FOUNDATION = resolve(__dirname, "../../supabase/migrations/20270101120000_signups_assistant_foundation.sql");
const ALPHA = CLUB_IDS.alpha;
const BRAVO = CLUB_IDS.bravo;
const OWNER = USER_IDS.ownerAal2;
const ADMIN = USER_IDS.adminAal2;
const BRAVO_ADMIN = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa7";

type PgError = { code?: string; message: string };
type Json = Record<string, any>;

const FIELDS = [
  { field_key: "player_name", label: "Player name", field_type: "name", required: true, is_core: true },
  { field_key: "contact_email", label: "Contact email", field_type: "email", required: true, is_core: true },
];

let db: Client;
let methods: { stripe: string; cash: string; disabled: string; bravoCash: string };

function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function hex64(): string {
  return randomBytes(32).toString("hex");
}

function slug(prefix = "form"): string {
  return `${prefix}-${randomUUID().slice(0, 8)}`;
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

function claims(userId: string, ageSeconds = 0, second?: number) {
  const now = second ?? Math.floor(Date.now() / 1000);
  return JSON.stringify({
    sub: userId,
    role: "authenticated",
    aal: "aal1",
    amr: [{ method: "otp", timestamp: now - ageSeconds }],
  });
}

// A club session the access helpers accept (fresh amr timestamp), as in signups-expand-schema.test.ts.
async function asUser(userId: string): Promise<void> {
  await asOwner();
  const { rows } = await q("select floor(extract(epoch from now()))::bigint as second");
  await q("select set_config('request.jwt.claims', $1, true)", [claims(userId, 0, Number(rows[0].second))]);
  await q("set local role authenticated");
}

// A session older than the 30-day club session boundary.
async function asStaleUser(userId: string): Promise<void> {
  await asOwner();
  const { rows } = await q("select floor(extract(epoch from now()))::bigint as second");
  await q("select set_config('request.jwt.claims', $1, true)", [claims(userId, 31 * 24 * 3600, Number(rows[0].second))]);
  await q("set local role authenticated");
}

async function asService(): Promise<void> {
  await asOwner();
  await q("set local role service_role");
}

function encode(value: unknown): unknown {
  return value !== null && typeof value === "object" && !(value instanceof Date) ? JSON.stringify(value) : value;
}

function rpcSql(name: string, args: Record<string, unknown>) {
  const keys = Object.keys(args);
  return {
    sql: `select onzio.${name}(${keys.map((key, index) => `${key} => $${index + 1}`).join(", ")}) as r`,
    values: keys.map((key) => encode(args[key])),
  };
}

async function rpc(name: string, args: Record<string, unknown>): Promise<Json> {
  const { sql, values } = rpcSql(name, args);
  const { rows } = await q(sql, values);
  return rows[0].r;
}

// Runs one statement that must fail; the savepoint keeps the transaction (and the current role) usable.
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

async function expectRpcFailure(code: string, name: string, args: Record<string, unknown>, message?: string) {
  const { sql, values } = rpcSql(name, args);
  await expectFailure(code, sql, values, message);
}

// What a staff screen has just loaded: every change to an existing row must name the revision it replaces.
async function revisionOf(table: "forms" | "waivers" | "club_payment_methods", id: string): Promise<number> {
  return (await row(`select revision::int from onzio.${table} where id = $1`, [id])).revision;
}

async function saveForm(request: Json, actor: string = OWNER, club: string = ALPHA, operationId: string | null = null): Promise<Json> {
  const current = request.form_id ? { expected_revision: await revisionOf("forms", request.form_id) } : {};
  await asUser(actor);
  return rpc("save_form", { p_club_id: club, p_request: { ...current, ...request }, p_operation_id: operationId });
}

async function publishForm(formId: string, actor: string = OWNER, club: string = ALPHA): Promise<Json> {
  const revision = await revisionOf("forms", formId);
  await asUser(actor);
  return rpc("publish_form", { p_club_id: club, p_form_id: formId, p_expected_revision: revision });
}

async function openForm(request: Json, actor: string = OWNER, club: string = ALPHA): Promise<string> {
  const saved = await saveForm({ slug: slug(), title: "Spring sign-up", fields: FIELDS, ...request }, actor, club);
  await publishForm(saved.form_id, actor, club);
  return saved.form_id;
}

async function prices(formId: string): Promise<Array<{ id: string; label: string; active: boolean; position: number }>> {
  await asOwner();
  const { rows } = await q(
    "select id, label, active, position from onzio.form_prices where club_id = $1 and form_id = $2 order by position, label",
    [ALPHA, formId],
  );
  return rows;
}

async function priceId(formId: string, label: string): Promise<string> {
  const row = (await prices(formId)).find((price) => price.label === label);
  if (!row) throw new Error(`no price ${label}`);
  return row.id;
}

async function publishWaiver(title: string, body = `${title} ${randomUUID()}`, waiverId: string | null = null): Promise<Json> {
  const revision = waiverId ? await revisionOf("waivers", waiverId) : null;
  await asUser(OWNER);
  return rpc("publish_waiver_version", {
    p_club_id: ALPHA,
    p_waiver_id: waiverId,
    p_title: title,
    p_body: body,
    p_expected_revision: revision,
  });
}

type SubmitOptions = {
  club?: string;
  priceId?: string | null;
  email?: string;
  participantType?: string;
  submissionId?: string;
  inlineWaivers?: unknown[];
};

async function submit(formId: string, options: SubmitOptions = {}): Promise<Json> {
  await asService();
  return rpc("submit_signup", submitArgs(formId, options));
}

function submitArgs(formId: string, options: SubmitOptions = {}) {
  return {
    p_club_id: options.club ?? ALPHA,
    p_form_id: formId,
    p_submission_id: options.submissionId ?? randomUUID(),
    p_participant_type: options.participantType ?? "adult",
    p_answers: { player_name: "Pat Player" },
    p_contact_email: options.email ?? "parent@example.com",
    p_price_option_id: options.priceId ?? null,
    p_status_token_hash: hex64(),
    p_inline_waivers: options.inlineWaivers ?? [],
  };
}

async function row(sql: string, values: unknown[]): Promise<Json> {
  await asOwner();
  const { rows } = await q(sql, values);
  return rows[0];
}

async function payment(signupId: string): Promise<Json> {
  return row(
    `select p.*, s.spot_confirmed_at, s.cancelled_at, s.cancelled_by
     from onzio.signup_payments p join onzio.signups s on s.club_id = p.club_id and s.id = p.signup_id
     where p.club_id = $1 and p.signup_id = $2`,
    [ALPHA, signupId],
  );
}

async function attempt(attemptId: string): Promise<Json> {
  return row("select * from onzio.signup_payment_attempts where club_id = $1 and id = $2", [ALPHA, attemptId]);
}

async function events(paymentId: string): Promise<Json[]> {
  await asOwner();
  const { rows } = await q(
    `select from_status, to_status, amount_cents, actor_type, actor_user_id, provider_event_id, reason
     from onzio.signup_payment_events where club_id = $1 and payment_id = $2 order by id`,
    [ALPHA, paymentId],
  );
  return rows;
}

async function spotsTaken(formId: string): Promise<number> {
  return (await row("select onzio_private.form_spots_taken($1, $2) as n", [ALPHA, formId])).n;
}

async function digest(table: string, club = ALPHA): Promise<string> {
  await asOwner();
  const { rows } = await q(
    `select md5(coalesce(string_agg(t::text, '|' order by t::text), '')) as d from ${table} t where club_id = $1`,
    [club],
  );
  return rows[0].d;
}

async function attemptFor(signupId: string, checkout: string, captureMode = "manual"): Promise<Json> {
  await asService();
  return rpc("create_payment_attempt", {
    p_club_id: ALPHA,
    p_signup_id: signupId,
    p_provider: "stripe",
    p_environment: "test",
    p_provider_checkout_id: checkout,
    p_capture_mode: captureMode,
    p_expires_at: new Date(Date.now() + 3600_000).toISOString(),
  });
}

/** A second live checkout for one payment, as only a session opened outside create_payment_attempt could leave. */
async function strayAttempt(paymentId: string, checkout: string): Promise<Json> {
  const stored = await row(
    `insert into onzio.signup_payment_attempts (club_id, payment_id, provider, environment, provider_checkout_id, capture_mode, expires_at, outcome)
     values ($1, $2, 'stripe', 'test', $3, 'manual', now() + interval '1 hour', 'open') returning id`,
    [ALPHA, paymentId, checkout],
  );
  return { attempt_id: stored.id };
}

async function authorize(checkout: string, intent: string): Promise<Json> {
  await asService();
  return rpc("record_payment_attempt_authorized", {
    p_club_id: ALPHA,
    p_provider: "stripe",
    p_provider_checkout_id: checkout,
    p_provider_payment_intent_id: intent,
    p_capture_before: new Date(Date.now() + 6 * 24 * 3600_000).toISOString(),
    p_provider_event_id: `evt_${randomUUID().slice(0, 8)}`,
  });
}

async function confirmCaptured(intent: string, checkout: string | null = null, eventId: string | null = null): Promise<Json> {
  await asService();
  return rpc("confirm_payment_attempt_captured", {
    p_club_id: ALPHA,
    p_provider: "stripe",
    p_provider_payment_intent_id: intent,
    p_provider_checkout_id: checkout,
    p_provider_event_id: eventId,
  });
}

// Lets one test add a member with a role the club_members check refuses today ('editor'), so the
// content-edit decision (any active member) and the owner/admin money check can be told apart. The
// test transaction rolls the constraint back.
async function addEditor(userId: string, club = ALPHA): Promise<void> {
  await asOwner();
  await q(`
    do $$
    declare v_name text;
    begin
      for v_name in
        select conname from pg_constraint
        where conrelid = 'onzio.club_members'::regclass and contype = 'c' and pg_get_constraintdef(oid) ilike '%role%'
      loop
        execute format('alter table onzio.club_members drop constraint %I', v_name);
      end loop;
    end
    $$`);
  await q("insert into onzio.club_members (user_id, club_id, role, status) values ($1, $2, 'editor', 'active')", [userId, club]);
}

beforeEach(async () => {
  assertSafeTestEnvironment();
  db = new Client(localPostgresConfig());
  await db.connect();
  await db.query("begin");
  methods = { stripe: randomUUID(), cash: randomUUID(), disabled: randomUUID(), bravoCash: randomUUID() };
  await q(
    `insert into onzio.club_payment_methods (club_id, id, kind, provider, label, enabled, position) values
       ($1, $2, 'provider', 'stripe', 'Card', true, 0),
       ($1, $3, 'manual', null, 'Cash', true, 1),
       ($1, $4, 'manual', null, 'Check', false, 2),
       ($5, $6, 'manual', null, 'Cash', true, 0)`,
    [ALPHA, methods.stripe, methods.cash, methods.disabled, BRAVO, methods.bravoCash],
  );
});

afterEach(async () => {
  if (db) {
    await db.query("rollback");
    await db.end();
  }
});

describe("form save, publish and Undo", () => {
  it("saves the form, fields, prices, default payment methods, waivers and a snapshot in one call", async () => {
    const waiver = await publishWaiver("Liability waiver");
    const saved = await saveForm({
      slug: slug(),
      title: "Spring sign-up",
      collect_payment: true,
      fields: FIELDS,
      prices: [
        { label: "Full season", amount_cents: 12500 },
        { label: "Half season", amount_cents: 7000 },
      ],
      waiver_ids: [waiver.waiver_id],
    });
    expect(saved).toMatchObject({ revision: 1, status: "draft" });
    expect(saved.snapshot.fields.map((field: Json) => field.field_key)).toEqual(["player_name", "contact_email"]);
    expect(saved.snapshot.prices.map((price: Json) => price.label)).toEqual(["Full season", "Half season"]);

    await asOwner();
    const fields = await q(
      "select field_key, position from onzio.form_fields where club_id = $1 and form_id = $2 order by position",
      [ALPHA, saved.form_id],
    );
    expect(fields.rows).toEqual([
      { field_key: "player_name", position: 0 },
      { field_key: "contact_email", position: 1 },
    ]);
    expect((await prices(saved.form_id)).map((price) => [price.label, price.active, price.position])).toEqual([
      ["Full season", true, 0],
      ["Half season", true, 1],
    ]);
    // Default: every enabled club method (the disabled one is left out).
    const attached = await q(
      "select method_id from onzio.form_payment_methods where club_id = $1 and form_id = $2 order by method_id",
      [ALPHA, saved.form_id],
    );
    expect(attached.rows.map((r) => r.method_id)).toEqual([methods.stripe, methods.cash].sort());
    const waivers = await q("select waiver_id, position from onzio.form_waivers where club_id = $1 and form_id = $2", [
      ALPHA,
      saved.form_id,
    ]);
    expect(waivers.rows).toEqual([{ waiver_id: waiver.waiver_id, position: 0 }]);
    const snapshots = await q(
      "select revision::int, reason, actor_id, snapshot from onzio_private.form_snapshots where club_id = $1 and form_id = $2",
      [ALPHA, saved.form_id],
    );
    expect(snapshots.rows).toHaveLength(1);
    expect(snapshots.rows[0]).toMatchObject({ revision: 1, reason: "save", actor_id: OWNER });
    expect(snapshots.rows[0].snapshot).toEqual(saved.snapshot);
    expect(saved.snapshot.payment_method_ids).toEqual([methods.stripe, methods.cash].sort());
    expect(saved.snapshot.waivers).toEqual([{ waiver_id: waiver.waiver_id, position: 0 }]);

    // A paid form with a capacity defaults to the enabled Stripe method only.
    const capped = await saveForm({
      slug: slug(),
      title: "Capped camp",
      capacity: 5,
      collect_payment: true,
      fields: FIELDS,
      prices: [{ label: "Camp", amount_cents: 9000 }],
    });
    await asOwner();
    const cappedMethods = await q("select method_id from onzio.form_payment_methods where club_id = $1 and form_id = $2", [
      ALPHA,
      capped.form_id,
    ]);
    expect(cappedMethods.rows.map((r) => r.method_id)).toEqual([methods.stripe]);
  });

  it("refuses a stale expected revision with REVISION_CONFLICT", async () => {
    const saved = await saveForm({ slug: slug(), title: "Tryouts", fields: FIELDS });
    const second = await saveForm({ form_id: saved.form_id, expected_revision: 1, title: "Fall tryouts" });
    expect(second.revision).toBe(2);
    await asUser(OWNER);
    await expectRpcFailure(
      "PT409",
      "save_form",
      { p_club_id: ALPHA, p_request: { form_id: saved.form_id, expected_revision: 1, title: "Stale" } },
      "REVISION_CONFLICT",
    );
    await expectRpcFailure(
      "PT409",
      "publish_form",
      { p_club_id: ALPHA, p_form_id: saved.form_id, p_expected_revision: 1 },
      "REVISION_CONFLICT",
    );
    expect((await row("select title, revision::int from onzio.forms where club_id = $1 and id = $2", [ALPHA, saved.form_id])))
      .toEqual({ title: "Fall tryouts", revision: 2 });
  });

  it("never raises a code PostgREST retries (40001, 40P01)", async () => {
    await asOwner();
    const { rows } = await q(
      `select n.nspname || '.' || p.proname as name
       from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname in ('onzio', 'onzio_private')
         and p.prosrc ~* '(40001|40P01|serialization_failure|deadlock_detected)'`,
      [],
    );
    expect(rows).toEqual([]);
  });

  it("deactivates a removed price that a signup references, and deletes an unreferenced one", async () => {
    const formId = await openForm({
      collect_payment: true,
      prices: [
        { label: "Full season", amount_cents: 12500 },
        { label: "Half season", amount_cents: 7000 },
        { label: "Trial", amount_cents: 1500 },
      ],
      payment_method_ids: [methods.cash],
    });
    const full = await priceId(formId, "Full season");
    const half = await priceId(formId, "Half season");
    const signup = await submit(formId, { priceId: full });

    const saved = await saveForm({ form_id: formId, prices: [{ id: half, label: "Half season", amount_cents: 7000 }] });
    expect(saved.status).toBe("open");
    // Full season keeps its old position (0); Half season moves to position 0; Trial is gone.
    expect((await prices(formId)).map((price) => [price.label, price.active])).toEqual([
      ["Full season", false],
      ["Half season", true],
    ]);
    const stored = await row("select price_option_id, price_label, amount_cents from onzio.signups where club_id = $1 and id = $2", [
      ALPHA,
      signup.signup_id,
    ]);
    expect(stored).toEqual({ price_option_id: full, price_label: "Full season", amount_cents: 12500 });

    await asUser(OWNER);
    await expectRpcFailure(
      "22023",
      "save_form",
      { p_club_id: ALPHA, p_request: { form_id: formId, expected_revision: 3, prices: [{ id: randomUUID(), label: "Ghost", amount_cents: 100 }] } },
      "INVALID_PRICE_OPTION",
    );
  });

  it("refuses to publish a form that is incomplete, unsafe for its capacity, or carries an unpublished waiver", async () => {
    const publishFails = async (formId: string, code: string, message: string) => {
      const revision = await revisionOf("forms", formId);
      await asUser(OWNER);
      await expectRpcFailure(code, "publish_form", { p_club_id: ALPHA, p_form_id: formId, p_expected_revision: revision }, message);
    };

    const noFields = await saveForm({ slug: slug(), title: "No fields" });
    await publishFails(noFields.form_id, "55000", "FORM_MISSING_FIELDS");

    const noPrice = await saveForm({
      slug: slug(),
      title: "No price",
      collect_payment: true,
      fields: FIELDS,
      payment_method_ids: [methods.cash],
    });
    await publishFails(noPrice.form_id, "55000", "FORM_MISSING_ACTIVE_PRICE");

    const noMethod = await saveForm({
      slug: slug(),
      title: "No method",
      collect_payment: true,
      fields: FIELDS,
      prices: [{ label: "Full", amount_cents: 1000 }],
      payment_method_ids: [],
    });
    await publishFails(noMethod.form_id, "55000", "FORM_MISSING_PAYMENT_METHOD");
    await saveForm({ form_id: noMethod.form_id, payment_method_ids: [methods.disabled] });
    await publishFails(noMethod.form_id, "55000", "FORM_MISSING_PAYMENT_METHOD");

    // A paid form with a capacity takes only the Stripe method: refused at save when passed explicitly...
    await asUser(OWNER);
    await expectRpcFailure(
      "22023",
      "save_form",
      {
        p_club_id: ALPHA,
        p_request: {
          slug: slug(),
          title: "Capped cash",
          capacity: 1,
          collect_payment: true,
          fields: FIELDS,
          prices: [{ label: "Full", amount_cents: 1000 }],
          payment_method_ids: [methods.cash],
        },
      },
      "CAPPED_FORM_REQUIRES_MANUAL_CAPTURE_METHOD",
    );
    // ...and at publish when the capacity arrives later.
    const later = await saveForm({
      slug: slug(),
      title: "Capped later",
      collect_payment: true,
      fields: FIELDS,
      prices: [{ label: "Full", amount_cents: 1000 }],
      payment_method_ids: [methods.cash],
    });
    await saveForm({ form_id: later.form_id, capacity: 1 });
    await publishFails(later.form_id, "22023", "CAPPED_FORM_REQUIRES_MANUAL_CAPTURE_METHOD");

    // Waivers: one with no published version, one archived.
    const unpublished = randomUUID();
    await asOwner();
    await q("insert into onzio.waivers (club_id, id, title) values ($1, $2, 'Draft waiver')", [ALPHA, unpublished]);
    const withDraftWaiver = await saveForm({ slug: slug(), title: "Draft waiver", fields: FIELDS, waiver_ids: [unpublished] });
    await publishFails(withDraftWaiver.form_id, "55000", "FORM_WAIVER_UNPUBLISHED");
    const archived = await publishWaiver("Old waiver");
    await asOwner();
    await q("update onzio.waivers set archived_at = now() where club_id = $1 and id = $2", [ALPHA, archived.waiver_id]);
    const withArchivedWaiver = await saveForm({
      slug: slug(),
      title: "Archived waiver",
      fields: FIELDS,
      waiver_ids: [archived.waiver_id],
    });
    await publishFails(withArchivedWaiver.form_id, "55000", "FORM_WAIVER_UNPUBLISHED");

    const archivedForm = await saveForm({ slug: slug(), title: "Archived", fields: FIELDS });
    await asUser(OWNER);
    await rpc("archive_form", { p_club_id: ALPHA, p_form_id: archivedForm.form_id, p_expected_revision: 1 });
    await publishFails(archivedForm.form_id, "55000", "FORM_ARCHIVED");
  });

  it("moves a form through publish, close, publish and archive, keeping closed_at consistent", async () => {
    const saved = await saveForm({ slug: slug(), title: "Lifecycle", fields: FIELDS });
    const state = () =>
      row("select status, closed_at is not null as closed, archived_at is not null as archived, revision::int from onzio.forms where club_id = $1 and id = $2", [
        ALPHA,
        saved.form_id,
      ]);
    expect(await publishForm(saved.form_id)).toMatchObject({ status: "open", revision: 2 });
    expect(await state()).toEqual({ status: "open", closed: false, archived: false, revision: 2 });
    await asUser(OWNER);
    expect(await rpc("close_form", { p_club_id: ALPHA, p_form_id: saved.form_id, p_expected_revision: 2 })).toMatchObject({
      status: "closed",
      revision: 3,
    });
    expect(await state()).toEqual({ status: "closed", closed: true, archived: false, revision: 3 });
    await publishForm(saved.form_id);
    expect(await state()).toEqual({ status: "open", closed: false, archived: false, revision: 4 });
    await asUser(OWNER);
    await rpc("archive_form", { p_club_id: ALPHA, p_form_id: saved.form_id, p_expected_revision: 4 });
    expect(await state()).toEqual({ status: "closed", closed: true, archived: true, revision: 5 });

    await asOwner();
    const reasons = await q(
      "select revision::int, reason from onzio_private.form_snapshots where club_id = $1 and form_id = $2 order by revision",
      [ALPHA, saved.form_id],
    );
    expect(reasons.rows.map((r) => r.reason)).toEqual(["save", "publish", "close", "publish", "archive"]);
  });

  it("restores an earlier revision without touching signups, payments or signatures", async () => {
    const waiver = await publishWaiver("Liability waiver");
    const first = await saveForm({
      slug: slug(),
      title: "Spring sign-up",
      collect_payment: true,
      fields: [FIELDS[0]],
      prices: [{ label: "Full season", amount_cents: 12500 }],
      payment_method_ids: [methods.cash],
    });
    const formId = first.form_id;
    await publishForm(formId);
    const full = await priceId(formId, "Full season");
    const third = await saveForm({
      form_id: formId,
      expected_revision: 2,
      title: "Summer camp",
      fields: [FIELDS[0], { field_key: "shirt_size", label: "Shirt size", field_type: "dropdown", options: ["S", "M", "L"] }],
      prices: [
        { id: full, label: "Full season", amount_cents: 12500 },
        { label: "Sibling", amount_cents: 9000 },
      ],
      waiver_ids: [waiver.waiver_id],
    });
    expect(third).toMatchObject({ revision: 3, status: "open" });
    const sibling = await priceId(formId, "Sibling");
    await submit(formId, {
      priceId: sibling,
      inlineWaivers: [{ waiver_id: waiver.waiver_id, waiver_version_id: waiver.version_id, typed_name: "Pat Parent" }],
    });
    const before = {
      signups: await digest("onzio.signups"),
      payments: await digest("onzio.signup_payments"),
      signatures: await digest("onzio.waiver_signatures"),
    };

    await asUser(OWNER);
    await expectRpcFailure(
      "P0002",
      "restore_form_snapshot",
      { p_club_id: ALPHA, p_form_id: formId, p_target_revision: 99, p_expected_revision: 3 },
      "SNAPSHOT_NOT_FOUND",
    );
    await expectRpcFailure(
      "PT409",
      "restore_form_snapshot",
      { p_club_id: ALPHA, p_form_id: formId, p_target_revision: 1, p_expected_revision: 2 },
      "REVISION_CONFLICT",
    );
    const restored = await rpc("restore_form_snapshot", {
      p_club_id: ALPHA,
      p_form_id: formId,
      p_target_revision: 1,
      p_expected_revision: 3,
    });
    expect(restored).toMatchObject({ revision: 4, status: "draft", restored_revision: 1 });
    expect(await row("select title, status, closed_at from onzio.forms where club_id = $1 and id = $2", [ALPHA, formId])).toEqual({
      title: "Spring sign-up",
      status: "draft",
      closed_at: null,
    });
    await asOwner();
    expect((await q("select field_key from onzio.form_fields where club_id = $1 and form_id = $2", [ALPHA, formId])).rows).toEqual([
      { field_key: "player_name" },
    ]);
    // The Sibling price is referenced by a signup: kept, deactivated.
    expect((await prices(formId)).map((price) => [price.label, price.active])).toEqual([
      ["Full season", true],
      ["Sibling", false],
    ]);
    expect((await q("select 1 from onzio.form_waivers where club_id = $1 and form_id = $2", [ALPHA, formId])).rowCount).toBe(0);
    expect(
      (await q("select method_id from onzio.form_payment_methods where club_id = $1 and form_id = $2", [ALPHA, formId])).rows,
    ).toEqual([{ method_id: methods.cash }]);
    expect(
      (await q("select reason from onzio_private.form_snapshots where club_id = $1 and form_id = $2 and revision = 4", [ALPHA, formId]))
        .rows,
    ).toEqual([{ reason: "restore" }]);
    expect({
      signups: await digest("onzio.signups"),
      payments: await digest("onzio.signup_payments"),
      signatures: await digest("onzio.waiver_signatures"),
    }).toEqual(before);

    // Redo: back to revision 3 (open, revalidated), the Sibling price active again.
    await asUser(OWNER);
    expect(await rpc("restore_form_snapshot", { p_club_id: ALPHA, p_form_id: formId, p_target_revision: 3, p_expected_revision: 4 })).toMatchObject({
      revision: 5,
      status: "open",
    });
    expect((await prices(formId)).map((price) => [price.label, price.active])).toEqual([
      ["Full season", true],
      ["Sibling", true],
    ]);
    expect(await digest("onzio.signups")).toBe(before.signups);
  });
});

describe("waivers and signup_list waiver statuses", () => {
  it("publishes versions with a server-side SHA-256 and moves current_version_id", async () => {
    const body = "I accept the risks of play.";
    const first = await publishWaiver("Liability waiver", body);
    expect(first).toMatchObject({ version_number: 1, content_sha256: sha256(body) });
    const secondBody = "I accept the risks of play and travel.";
    await asUser(OWNER);
    const second = await rpc("publish_waiver_version", {
      p_club_id: ALPHA,
      p_waiver_id: first.waiver_id,
      p_title: null,
      p_body: secondBody,
      p_expected_revision: 1,
    });
    expect(second).toMatchObject({ waiver_id: first.waiver_id, version_number: 2, content_sha256: sha256(secondBody) });
    expect(
      await row("select title, current_version_id from onzio.waivers where club_id = $1 and id = $2", [ALPHA, first.waiver_id]),
    ).toEqual({ title: "Liability waiver", current_version_id: second.version_id });
    expect(
      await row("select published_by, content_sha256 from onzio.waiver_versions where club_id = $1 and id = $2", [
        ALPHA,
        second.version_id,
      ]),
    ).toEqual({ published_by: OWNER, content_sha256: sha256(secondBody) });

    await asUser(OWNER);
    await expectRpcFailure(
      "P0002",
      "publish_waiver_version",
      { p_club_id: ALPHA, p_waiver_id: randomUUID(), p_title: null, p_body: "x" },
      "WAIVER_NOT_FOUND",
    );
    await asOwner();
    await q("update onzio.waivers set archived_at = now() where club_id = $1 and id = $2", [ALPHA, first.waiver_id]);
    await asUser(OWNER);
    await expectRpcFailure(
      "55000",
      "publish_waiver_version",
      { p_club_id: ALPHA, p_waiver_id: first.waiver_id, p_title: null, p_body: "x" },
      "WAIVER_ARCHIVED",
    );
  });

  it("creates standalone waiver requests before any signup exists, only for published waivers", async () => {
    const waiver = await publishWaiver("Photo release");
    await asUser(OWNER);
    const request = await rpc("create_waiver_request", {
      p_club_id: ALPHA,
      p_waiver_id: waiver.waiver_id,
      p_recipient_email: "Parent@Example.com",
      p_token_hash: hex64(),
      p_expires_at: new Date(Date.now() + 7 * 24 * 3600_000).toISOString(),
    });
    expect(request).toMatchObject({ waiver_id: waiver.waiver_id, signup_id: null });
    expect(
      await row("select signup_id, sent_by, recipient_email_normalized from onzio.waiver_requests where club_id = $1 and id = $2", [
        ALPHA,
        request.request_id,
      ]),
    ).toEqual({ signup_id: null, sent_by: OWNER, recipient_email_normalized: "parent@example.com" });

    const draft = randomUUID();
    await asOwner();
    await q("insert into onzio.waivers (club_id, id, title) values ($1, $2, 'Draft')", [ALPHA, draft]);
    await asUser(OWNER);
    const expires = new Date(Date.now() + 3600_000).toISOString();
    await expectRpcFailure(
      "55000",
      "create_waiver_request",
      { p_club_id: ALPHA, p_waiver_id: draft, p_recipient_email: "a@example.com", p_token_hash: hex64(), p_expires_at: expires },
      "WAIVER_NOT_PUBLISHED",
    );
    await expectRpcFailure(
      "P0002",
      "create_waiver_request",
      {
        p_club_id: ALPHA,
        p_waiver_id: waiver.waiver_id,
        p_recipient_email: "a@example.com",
        p_token_hash: hex64(),
        p_expires_at: expires,
        p_signup_id: randomUUID(),
      },
      "SIGNUP_NOT_FOUND",
    );
  });

  it("signs through a request token only while it is live, and the signature is immutable", async () => {
    const waiver = await publishWaiver("Liability waiver");
    const other = await publishWaiver("Photo release");
    const token = hex64();
    await asUser(OWNER);
    const request = await rpc("create_waiver_request", {
      p_club_id: ALPHA,
      p_waiver_id: waiver.waiver_id,
      p_recipient_email: "parent@example.com",
      p_token_hash: token,
      p_expires_at: new Date(Date.now() + 3600_000).toISOString(),
    });
    const sign = (args: Record<string, unknown>) => ({
      p_club_id: ALPHA,
      p_waiver_id: waiver.waiver_id,
      p_waiver_version_id: waiver.version_id,
      p_signer_email: "parent@example.com",
      p_typed_name: "Pat Parent",
      ...args,
    });

    // Staff cannot sign on a parent's behalf: public signing is server-only.
    await asUser(OWNER);
    await expectRpcFailure("42501", "sign_waiver", sign({ p_request_token_hash: token }));

    await asService();
    const signed = await rpc("sign_waiver", sign({ p_request_token_hash: token, p_signed_for_name: "  Kid One " }));
    expect(signed).toMatchObject({ waiver_id: waiver.waiver_id, request_id: request.request_id, content_sha256: waiver.content_sha256 });
    const stored = await row("select signed_for_name, request_id, signup_id from onzio.waiver_signatures where club_id = $1 and id = $2", [
      ALPHA,
      signed.signature_id,
    ]);
    expect(stored).toEqual({ signed_for_name: "Kid One", request_id: request.request_id, signup_id: null });
    await asService();
    const blank = await rpc("sign_waiver", sign({ p_signed_for_name: "   " }));
    expect((await row("select signed_for_name from onzio.waiver_signatures where club_id = $1 and id = $2", [ALPHA, blank.signature_id])).signed_for_name).toBeNull();

    await asService();
    await expectRpcFailure("P0002", "sign_waiver", sign({ p_waiver_id: other.waiver_id, p_waiver_version_id: other.version_id, p_request_token_hash: token }), "WAIVER_REQUEST_NOT_FOUND");
    await expectRpcFailure("P0002", "sign_waiver", sign({ p_waiver_version_id: other.version_id }), "WAIVER_VERSION_NOT_FOUND");

    await asOwner();
    await q("update onzio.waiver_requests set revoked_at = now() where club_id = $1 and id = $2", [ALPHA, request.request_id]);
    const expiredToken = hex64();
    await q(
      `insert into onzio.waiver_requests (club_id, waiver_id, recipient_email, token_hash, sent_at, expires_at)
       values ($1, $2, 'parent@example.com', $3, now() - interval '2 days', now() - interval '1 day')`,
      [ALPHA, waiver.waiver_id, expiredToken],
    );
    const revokedToken = hex64();
    await q(
      `insert into onzio.waiver_requests (club_id, waiver_id, recipient_email, token_hash, sent_at, expires_at, revoked_at)
       values ($1, $2, 'parent@example.com', $3, now(), now() + interval '1 day', now())`,
      [ALPHA, waiver.waiver_id, revokedToken],
    );
    await asService();
    // A link that was already signed keeps returning its stored receipt, even after revocation.
    const repeat = await rpc("sign_waiver", sign({ p_request_token_hash: token }));
    expect(repeat).toMatchObject({ signature_id: signed.signature_id, already_signed: true });
    expect(
      (await row("select count(*)::int as n from onzio.waiver_signatures where club_id = $1 and request_id = $2", [ALPHA, request.request_id])).n,
    ).toBe(1);
    // An unsigned revoked link is still refused.
    await expectRpcFailure("55000", "sign_waiver", sign({ p_request_token_hash: revokedToken }), "WAIVER_REQUEST_REVOKED");
    await expectRpcFailure("55000", "sign_waiver", sign({ p_request_token_hash: expiredToken }), "WAIVER_REQUEST_EXPIRED");

    await asOwner();
    await expectFailure(
      "55000",
      "update onzio.waiver_signatures set typed_name = 'Someone Else' where club_id = $1 and id = $2",
      [ALPHA, signed.signature_id],
      "SIGNUP_RECORD_APPEND_ONLY",
    );
  });

  it("counts any signed version, prefers a direct signature, and surfaces standalone email matches", async () => {
    const liability = await publishWaiver("Liability waiver");
    const photo = await publishWaiver("Photo release");
    const formId = await openForm({ waiver_ids: [liability.waiver_id, photo.waiver_id] });
    const standalone = (waiver: Json, name: string) =>
      rpc("sign_waiver", {
        p_club_id: ALPHA,
        p_waiver_id: waiver.waiver_id,
        p_waiver_version_id: waiver.version_id,
        p_signer_email: "parent.one@example.com",
        p_typed_name: "Pat Parent",
        p_signed_for_name: name,
      });
    // Signed from a standalone link before the signup exists.
    await asService();
    const emailSignature = await standalone(liability, "Kid One");
    const signup = await submit(formId, { email: " Parent.One@Example.COM " });
    const other = await submit(formId, { email: "someone.else@example.com" });

    const list = async (signupId: string) => {
      await asUser(OWNER);
      return (await q("select * from onzio.signup_list where signup_id = $1", [signupId])).rows[0];
    };

    let view = await list(signup.signup_id);
    expect(view).toMatchObject({
      waivers_required_count: 2,
      waivers_signed_count: 1,
      all_waivers_signed: false,
      has_email_matched_waiver: true,
      email_matched_signed_for_names: ["Kid One"],
    });
    expect(view.waiver_statuses).toEqual([
      expect.objectContaining({
        waiver_id: liability.waiver_id,
        waiver_title: "Liability waiver",
        signed: true,
        match_kind: "email",
        signature_id: emailSignature.signature_id,
        signed_for_name: "Kid One",
      }),
      expect.objectContaining({ waiver_id: photo.waiver_id, signed: false, match_kind: null, signature_id: null }),
    ]);
    expect(await list(other.signup_id)).toMatchObject({ waivers_signed_count: 0, has_email_matched_waiver: false, email_matched_signed_for_names: [] });

    // A newer version is published; a direct signature of the older version still counts and wins.
    await publishWaiver("Liability waiver", "Liability waiver, second edition", liability.waiver_id);
    await asService();
    const direct = await rpc("sign_waiver", {
      p_club_id: ALPHA,
      p_waiver_id: liability.waiver_id,
      p_waiver_version_id: liability.version_id,
      p_signer_email: "parent.one@example.com",
      p_typed_name: "Pat Parent",
      p_signup_id: signup.signup_id,
    });
    view = await list(signup.signup_id);
    expect(view.waiver_statuses[0]).toMatchObject({
      match_kind: "direct",
      signature_id: direct.signature_id,
      waiver_version_id: liability.version_id,
    });
    expect(view).toMatchObject({ waivers_signed_count: 1, has_email_matched_waiver: false, email_matched_signed_for_names: [] });

    await asService();
    await standalone(photo, "Kid One");
    view = await list(signup.signup_id);
    expect(view).toMatchObject({
      waivers_signed_count: 2,
      all_waivers_signed: true,
      has_email_matched_waiver: true,
      email_matched_signed_for_names: ["Kid One"],
    });
    expect(view.waiver_statuses[1]).toMatchObject({ waiver_id: photo.waiver_id, match_kind: "email", signed_for_name: "Kid One" });
  });

  it("never counts a minor as signed by a parent's email alone, even for a waiver attached after the sign-up", async () => {
    const liability = await publishWaiver("Liability waiver");
    const formId = await openForm({ waiver_ids: [liability.waiver_id] });
    const sign = (extra: Json) =>
      rpc("sign_waiver", {
        p_club_id: ALPHA,
        p_waiver_id: liability.waiver_id,
        p_waiver_version_id: liability.version_id,
        p_signer_email: "parent.one@example.com",
        p_typed_name: "Pat Parent",
        ...extra,
      });
    await asService();
    await sign({ p_signed_for_name: "Kid One" });
    const sibling = await submit(formId, { email: "parent.one@example.com", participantType: "minor" });
    const list = async () => {
      await asUser(OWNER);
      return (await q("select * from onzio.signup_list where signup_id = $1", [sibling.signup_id])).rows[0];
    };

    let view = await list();
    expect(view).toMatchObject({
      waivers_required_count: 1,
      waivers_signed_count: 0,
      all_waivers_signed: false,
      has_email_matched_waiver: false,
      email_matched_signed_for_names: [],
    });
    expect(view.waiver_statuses).toEqual([
      expect.objectContaining({ waiver_id: liability.waiver_id, signed: false, match_kind: null, signature_id: null, signed_for_name: null }),
    ]);

    // A signature made for this sign-up counts.
    await asService();
    await sign({ p_signed_for_name: "Kid Two", p_signup_id: sibling.signup_id });
    view = await list();
    expect(view).toMatchObject({ waivers_signed_count: 1, all_waivers_signed: true, has_email_matched_waiver: false });
    expect(view.waiver_statuses[0]).toMatchObject({ match_kind: "direct", signed_for_name: "Kid Two" });
  });
});

describe("spot limits and the authorize-first payment lifecycle", () => {
  const cappedPaid = () =>
    openForm({
      capacity: 1,
      collect_payment: true,
      prices: [{ label: "Camp", amount_cents: 20000 }],
      payment_method_ids: [methods.stripe],
    });

  it("allows one live checkout per payment, and a new one once it is released", async () => {
    const formId = await openForm({ collect_payment: true, prices: [{ label: "Full", amount_cents: 1000 }], payment_method_ids: [methods.cash] });
    const signup = await submit(formId, { priceId: await priceId(formId, "Full") });
    await attemptFor(signup.signup_id, "cs_live_one", "automatic");
    const second = {
      p_club_id: ALPHA,
      p_signup_id: signup.signup_id,
      p_provider: "stripe",
      p_environment: "test",
      p_provider_checkout_id: "cs_live_two",
      p_capture_mode: "automatic",
      p_expires_at: new Date(Date.now() + 3600_000).toISOString(),
    };
    await asService();
    await expectRpcFailure("55000", "create_payment_attempt", second, "PAYMENT_ATTEMPT_ACTIVE");
    expect(await attemptFor(signup.signup_id, "cs_live_one", "automatic")).toMatchObject({ outcome: "open", already_existed: true });
    await asService();
    await rpc("release_payment_attempt", { p_club_id: ALPHA, p_provider: "stripe", p_outcome: "expired", p_provider_checkout_id: "cs_live_one" });
    expect(await rpc("create_payment_attempt", second)).toMatchObject({ outcome: "open", already_existed: false });
  });

  it("refunds money that arrives after staff cancelled the sign-up, even from a checkout still open", async () => {
    const formId = await openForm({ collect_payment: true, prices: [{ label: "Full", amount_cents: 1000 }], payment_method_ids: [methods.cash] });
    const signup = await submit(formId, { priceId: await priceId(formId, "Full") });
    const open = await attemptFor(signup.signup_id, "cs_cancelled", "automatic");
    await asUser(OWNER);
    await rpc("cancel_signup", { p_club_id: ALPHA, p_signup_id: signup.signup_id });
    expect(await confirmCaptured("pi_cancelled", "cs_cancelled")).toMatchObject({
      action: "refund_released",
      reason: "SIGNUP_CANCELLED",
      attempt_id: open.attempt_id,
    });
    expect(await payment(signup.signup_id)).toMatchObject({ status: "unpaid", spot_confirmed_at: null });
  });

  it("does not hold a spot for an unpaid signup on a capped form", async () => {
    const formId = await cappedPaid();
    const price = await priceId(formId, "Camp");
    const first = await submit(formId, { priceId: price });
    const second = await submit(formId, { priceId: price });
    expect(first).toMatchObject({ spot_confirmed_at: null, amount_cents: 20000, already_existed: false });
    expect(second.signup_id).not.toBe(first.signup_id);
    expect((await payment(first.signup_id)).status).toBe("unpaid");
    expect(await spotsTaken(formId)).toBe(0);
    await asUser(OWNER);
    const list = await q("select spot_confirmed, payment_status from onzio.signup_list where form_id = $1", [formId]);
    expect(list.rows).toEqual([
      { spot_confirmed: false, payment_status: "unpaid" },
      { spot_confirmed: false, payment_status: "unpaid" },
    ]);
  });

  it("replays a submission idempotently and refuses reuse on another form", async () => {
    const formId = await openForm({ capacity: 1 });
    const otherForm = await openForm({});
    const submissionId = randomUUID();
    const first = await submit(formId, { submissionId });
    expect(first.spot_confirmed_at).not.toBeNull();
    // The form is now full, but a replay is answered from the stored signup.
    const replay = await submit(formId, { submissionId });
    expect(replay).toMatchObject({ signup_id: first.signup_id, already_existed: true });
    await asService();
    await expectRpcFailure("23505", "submit_signup", submitArgs(otherForm, { submissionId }), "SUBMISSION_CONFLICT");
  });

  it("fills a free capped form, then frees the spot on cancellation", async () => {
    const formId = await openForm({ capacity: 1, participant_mode: "minor_only" });
    await asService();
    await expectRpcFailure("22023", "submit_signup", submitArgs(formId, { participantType: "adult" }), "INVALID_PARTICIPANT_TYPE");
    const first = await submit(formId, { participantType: "minor" });
    expect(first.spot_confirmed_at).not.toBeNull();
    await asService();
    await expectRpcFailure("P0001", "submit_signup", submitArgs(formId, { participantType: "minor" }), "FORM_FULL");
    await asUser(OWNER);
    await rpc("cancel_signup", { p_club_id: ALPHA, p_signup_id: first.signup_id });
    expect((await submit(formId, { participantType: "minor" })).spot_confirmed_at).not.toBeNull();
  });

  it("validates price options against the form", async () => {
    const free = await openForm({});
    const paid = await openForm({ collect_payment: true, prices: [{ label: "Full", amount_cents: 1000 }], payment_method_ids: [methods.cash] });
    const price = await priceId(paid, "Full");
    await asService();
    await expectRpcFailure("22023", "submit_signup", submitArgs(free, { priceId: price }), "UNEXPECTED_PRICE_OPTION");
    await expectRpcFailure("22023", "submit_signup", submitArgs(paid), "INVALID_PRICE_OPTION");
    await expectRpcFailure("22023", "submit_signup", submitArgs(paid, { priceId: randomUUID() }), "INVALID_PRICE_OPTION");
    const draft = await saveForm({ slug: slug(), title: "Draft", fields: FIELDS });
    await asService();
    await expectRpcFailure("P0001", "submit_signup", submitArgs(draft.form_id), "FORM_NOT_OPEN");
  });

  it("holds the spot while authorized or capturing, releases it on expiry, and confirms on capture", async () => {
    const formId = await cappedPaid();
    const price = await priceId(formId, "Camp");
    const one = await submit(formId, { priceId: price });
    const two = await submit(formId, { priceId: price });

    await asService();
    await expectRpcFailure(
      "22023",
      "create_payment_attempt",
      {
        p_club_id: ALPHA,
        p_signup_id: one.signup_id,
        p_provider: "stripe",
        p_environment: "test",
        p_provider_checkout_id: "cs_test_auto",
        p_capture_mode: "automatic",
        p_expires_at: new Date(Date.now() + 3600_000).toISOString(),
      },
      "CAPPED_FORM_REQUIRES_MANUAL_CAPTURE",
    );
    const a1 = await attemptFor(one.signup_id, "cs_test_one");
    expect(a1).toMatchObject({ outcome: "open", already_existed: false });
    expect(await attemptFor(one.signup_id, "cs_test_one")).toMatchObject({ attempt_id: a1.attempt_id, already_existed: true });
    const late = await submit(formId, { priceId: price });
    const a2 = await attemptFor(two.signup_id, "cs_test_two");
    expect(await spotsTaken(formId)).toBe(0);

    // Authorized: the attempt holds the spot; the payment stays unpaid and the signup unconfirmed.
    expect(await authorize("cs_test_one", "pi_test_one")).toMatchObject({ action: "capture_intent", attempt_id: a1.attempt_id });
    expect((await attempt(a1.attempt_id)).outcome).toBe("authorized");
    expect(await payment(one.signup_id)).toMatchObject({ status: "unpaid", spot_confirmed_at: null, confirmed_at: null });
    expect(await spotsTaken(formId)).toBe(1);
    await asUser(OWNER);
    expect((await q("select has_active_hold, active_hold_capture_before is not null as has_deadline, spot_confirmed from onzio.signup_list where signup_id = $1", [one.signup_id])).rows[0])
      .toEqual({ has_active_hold: true, has_deadline: true, spot_confirmed: false });

    // While held, nobody else gets in.
    await asService();
    await expectRpcFailure("P0001", "submit_signup", submitArgs(formId, { priceId: price }), "FORM_FULL");
    await expectRpcFailure(
      "P0001",
      "create_payment_attempt",
      {
        p_club_id: ALPHA,
        p_signup_id: late.signup_id,
        p_provider: "stripe",
        p_environment: "test",
        p_provider_checkout_id: "cs_test_two_b",
        p_capture_mode: "manual",
        p_expires_at: new Date(Date.now() + 3600_000).toISOString(),
      },
      "FORM_FULL",
    );
    expect(await authorize("cs_test_two", "pi_test_two")).toEqual({ action: "cancel_intent", reason: "FORM_FULL", attempt_id: a2.attempt_id });
    expect(await attempt(a2.attempt_id)).toMatchObject({ outcome: "cancelled", provider_payment_intent_id: "pi_test_two" });

    await asService();
    expect(await rpc("mark_payment_attempt_capturing", { p_club_id: ALPHA, p_attempt_id: a1.attempt_id })).toMatchObject({ outcome: "capturing" });
    expect(await spotsTaken(formId)).toBe(1);
    await asService();
    await expectRpcFailure("P0001", "submit_signup", submitArgs(formId, { priceId: price }), "FORM_FULL");
    await expectRpcFailure("55000", "mark_payment_attempt_capturing", { p_club_id: ALPHA, p_attempt_id: a2.attempt_id }, "INVALID_ATTEMPT_STATE");

    // Capture failed / intent expired: the hold is released, nothing is marked paid.
    expect(
      await rpc("release_payment_attempt", {
        p_club_id: ALPHA,
        p_provider: "stripe",
        p_outcome: "expired",
        p_provider_payment_intent_id: "pi_test_one",
      }),
    ).toMatchObject({ action: "released", previous_outcome: "capturing", outcome: "expired" });
    expect(await payment(one.signup_id)).toMatchObject({ status: "unpaid", spot_confirmed_at: null });
    expect(await spotsTaken(formId)).toBe(0);
    await asService();
    await expectRpcFailure("22023", "release_payment_attempt", { p_club_id: ALPHA, p_provider: "stripe", p_outcome: "captured", p_provider_checkout_id: "cs_test_one" }, "INVALID_OUTCOME");

    // The spot is free again: a new signup takes it through authorize, capture and confirmation.
    const three = await submit(formId, { priceId: price });
    const a4 = await attemptFor(three.signup_id, "cs_test_four");
    const a5 = await strayAttempt(three.payment_id, "cs_test_five");
    const a6 = await strayAttempt(three.payment_id, "cs_test_six");
    await authorize("cs_test_four", "pi_test_four");
    await asService();
    await rpc("mark_payment_attempt_capturing", { p_club_id: ALPHA, p_attempt_id: a4.attempt_id });
    const confirmed = await confirmCaptured("pi_test_four", null, "evt_test_four");
    expect(confirmed).toMatchObject({ action: "confirmed", attempt_id: a4.attempt_id, signup_id: three.signup_id, already_applied: false });
    expect((await attempt(a4.attempt_id)).outcome).toBe("captured");
    const paid = await payment(three.signup_id);
    expect(paid).toMatchObject({
      status: "paid",
      paid_attempt_id: a4.attempt_id,
      method_kind: "provider",
      provider: "stripe",
      provider_payment_id: "pi_test_four",
      confirmed_via: "provider_event",
    });
    expect(paid.spot_confirmed_at).not.toBeNull();
    expect(await events(paid.id)).toEqual([
      {
        from_status: "unpaid",
        to_status: "paid",
        amount_cents: 20000,
        actor_type: "provider",
        actor_user_id: null,
        provider_event_id: "evt_test_four",
        reason: null,
      },
    ]);
    expect(await spotsTaken(formId)).toBe(1);

    // Replays and duplicates are answered cleanly.
    expect(await confirmCaptured("pi_test_four")).toMatchObject({ action: "confirmed", already_applied: true });
    expect(await events(paid.id)).toHaveLength(1);
    expect(await authorize("cs_test_five", "pi_test_five")).toEqual({ action: "cancel_intent", reason: "ALREADY_PAID", attempt_id: a5.attempt_id });
    expect((await attempt(a5.attempt_id)).outcome).toBe("duplicate_cancelled");
    expect(await confirmCaptured("pi_test_six", "cs_test_six")).toEqual({ action: "refund_duplicate", attempt_id: a6.attempt_id, payment_id: paid.id });
    expect(await attempt(a6.attempt_id)).toMatchObject({ outcome: "duplicate_paid", provider_payment_intent_id: "pi_test_six" });
    await asService();
    expect(
      await rpc("release_payment_attempt", { p_club_id: ALPHA, p_provider: "stripe", p_outcome: "cancelled", p_provider_checkout_id: "cs_test_four" }),
    ).toMatchObject({ action: "none", outcome: "captured" });
    expect((await payment(three.signup_id)).status).toBe("paid");
    expect(await events(paid.id)).toHaveLength(1);
  });

  it("serializes concurrent submissions to a free capped form: one wins, one gets FORM_FULL", async () => {
    const config = localPostgresConfig();
    const setup = new Client(config);
    const first = new Client(config);
    const second = new Client(config);
    await setup.connect();
    let formId: string | undefined;
    try {
      await setup.query("begin");
      await setup.query("select set_config('request.jwt.claims', $1, true)", [claims(OWNER)]);
      await setup.query("set local role authenticated");
      const saved = await setup.query("select onzio.save_form($1, $2) as r", [
        ALPHA,
        JSON.stringify({ slug: slug("race"), title: "One spot", capacity: 1, fields: FIELDS }),
      ]);
      formId = saved.rows[0].r.form_id as string;
      await setup.query("select onzio.publish_form($1, $2, 1)", [ALPHA, formId]);
      await setup.query("commit");

      await first.connect();
      await second.connect();
      const { sql, values } = rpcSql("submit_signup", submitArgs(formId));
      const other = rpcSql("submit_signup", submitArgs(formId));
      for (const client of [first, second]) {
        await client.query("begin");
        await client.query("set local role service_role");
      }
      const secondPid = (await second.query("select pg_backend_pid() as pid")).rows[0].pid;

      const winner = await first.query(sql, values);
      expect(winner.rows[0].r.spot_confirmed_at).not.toBeNull();
      const loser = second.query(other.sql, other.values).then(
        () => null,
        (error: PgError) => error,
      );
      // Wait until the second submission is blocked on the form's advisory lock.
      let waiting = false;
      for (let i = 0; i < 100 && !waiting; i += 1) {
        const { rows } = await setup.query("select wait_event_type, wait_event from pg_stat_activity where pid = $1", [secondPid]);
        waiting = rows[0]?.wait_event_type === "Lock" && rows[0]?.wait_event === "advisory";
        if (!waiting) await new Promise((done) => setTimeout(done, 50));
      }
      expect(waiting, "second submission waits on the form lock").toBe(true);
      await first.query("commit");
      const error = await loser;
      expect(error?.code).toBe("P0001");
      expect(error?.message).toContain("FORM_FULL");
      await second.query("rollback");
    } finally {
      await first.end().catch(() => undefined);
      await second.end().catch(() => undefined);
      if (formId) {
        await setup.query("rollback").catch(() => undefined);
        await setup.query("begin");
        await setup.query("select set_config('onzio.purging', 'true', true)");
        await setup.query("delete from onzio.signups where club_id = $1 and form_id = $2", [ALPHA, formId]);
        await setup.query("delete from onzio.forms where club_id = $1 and id = $2", [ALPHA, formId]);
        await setup.query("commit");
      }
      await setup.end();
    }
  });

  it("deduplicates webhook events and refuses a changed payload for the same event id", async () => {
    const eventId = `evt_${randomUUID().replaceAll("-", "")}`;
    const digestValue = hex64();
    const record = (payloadDigest: string) =>
      rpc("record_payment_provider_event", {
        p_provider: "stripe",
        p_event_id: eventId,
        p_club_id: ALPHA,
        p_environment: "test",
        p_event_type: "checkout.session.completed",
        p_occurred_at: new Date().toISOString(),
        p_payload_digest: payloadDigest,
      });
    await asService();
    expect(await record(digestValue)).toEqual({ already_received: false, outcome: "received" });
    expect(await record(digestValue)).toEqual({ already_received: true, outcome: "received" });
    await rpc("finish_payment_provider_event", { p_provider: "stripe", p_event_id: eventId, p_outcome: "applied" });
    expect(await record(digestValue)).toEqual({ already_received: true, outcome: "applied" });
    await expectRpcFailure(
      "23505",
      "record_payment_provider_event",
      {
        p_provider: "stripe",
        p_event_id: eventId,
        p_club_id: ALPHA,
        p_environment: "test",
        p_event_type: "checkout.session.completed",
        p_occurred_at: new Date().toISOString(),
        p_payload_digest: hex64(),
      },
      "PAYLOAD_DIGEST_MISMATCH",
    );
    await expectRpcFailure("22023", "finish_payment_provider_event", { p_provider: "stripe", p_event_id: eventId, p_outcome: "lost" }, "INVALID_OUTCOME");
    await expectRpcFailure("P0002", "finish_payment_provider_event", { p_provider: "stripe", p_event_id: "evt_missing", p_outcome: "ignored" }, "EVENT_NOT_FOUND");
    const stored = await row("select outcome, applied_at is not null as applied from onzio_private.payment_provider_events where provider = 'stripe' and event_id = $1", [eventId]);
    expect(stored).toEqual({ outcome: "applied", applied: true });
  });

  it("reconciles provider refunds idempotently", async () => {
    const formId = await openForm({ collect_payment: true, prices: [{ label: "Full", amount_cents: 10000 }], payment_method_ids: [methods.stripe] });
    const signup = await submit(formId, { priceId: await priceId(formId, "Full") });
    await attemptFor(signup.signup_id, "cs_test_refund", "automatic");
    await confirmCaptured("pi_test_refund", "cs_test_refund");
    const refund = (amount: number, release = false) =>
      rpc("apply_provider_refund_event", {
        p_club_id: ALPHA,
        p_provider: "stripe",
        p_provider_payment_id: "pi_test_refund",
        p_amount_refunded_cents: amount,
        p_provider_event_id: `evt_refund_${amount}`,
        p_release_spot: release,
      });
    await asService();
    expect(await refund(2500)).toMatchObject({ status: "refunded", amount_refunded_cents: 2500, already_applied: false });
    expect(await refund(2500)).toMatchObject({ already_applied: true });
    expect(await refund(10000, true)).toMatchObject({ amount_refunded_cents: 10000, already_applied: false });
    const stored = await payment(signup.signup_id);
    expect(stored).toMatchObject({ status: "refunded", amount_refunded_cents: 10000 });
    expect(stored.confirmed_at).not.toBeNull();
    expect(stored.cancelled_at).not.toBeNull();
    expect((await events(stored.id)).map((e) => [e.from_status, e.to_status, e.amount_cents, e.actor_type])).toEqual([
      ["unpaid", "paid", 10000, "provider"],
      ["paid", "refunded", 2500, "provider"],
      ["refunded", "refunded", 10000, "provider"],
    ]);
    await asService();
    await expectRpcFailure("22023", "apply_provider_refund_event", {
      p_club_id: ALPHA, p_provider: "stripe", p_provider_payment_id: "pi_test_refund", p_amount_refunded_cents: 10001, p_provider_event_id: "evt_x",
    }, "INVALID_REFUND_AMOUNT");
  });
});

describe("money buttons: owner/admin only, fresh session, tenant isolated, idempotent", () => {
  const paidForm = () =>
    openForm({
      collect_payment: true,
      prices: [{ label: "Full season", amount_cents: 12500 }],
      payment_method_ids: [methods.cash, methods.stripe],
    });

  for (const [role, actor] of [
    ["owner", OWNER],
    ["admin", ADMIN],
  ] as const) {
    it(`lets a fresh-session ${role} mark paid, undo, waive, refund and cancel, recording every transition`, async () => {
      const formId = await paidForm();
      const price = await priceId(formId, "Full season");
      const signup = await submit(formId, { priceId: price });

      await asUser(actor);
      expect(
        await rpc("mark_signup_payment_paid", {
          p_club_id: ALPHA,
          p_signup_id: signup.signup_id,
          p_method_id: methods.cash,
          p_reason: "Cash at the field",
        }),
      ).toMatchObject({ status: "paid" });
      let stored = await payment(signup.signup_id);
      expect(stored).toMatchObject({
        status: "paid",
        method_id: methods.cash,
        method_kind: "manual",
        provider: "manual",
        confirmed_by: actor,
        confirmed_via: "staff",
        paid_attempt_id: null,
      });
      expect(stored.confirmed_at).not.toBeNull();
      expect(stored.spot_confirmed_at).not.toBeNull();

      await asUser(actor);
      await rpc("undo_mark_signup_payment_paid", { p_club_id: ALPHA, p_signup_id: signup.signup_id, p_reason: "Entered by mistake" });
      stored = await payment(signup.signup_id);
      expect(stored).toMatchObject({ status: "unpaid", confirmed_at: null, confirmed_by: null, confirmed_via: null, spot_confirmed_at: null });

      await asUser(actor);
      await rpc("waive_signup_payment", { p_club_id: ALPHA, p_signup_id: signup.signup_id, p_reason: "Scholarship" });
      stored = await payment(signup.signup_id);
      expect(stored).toMatchObject({ status: "waived", confirmed_by: actor, confirmed_via: "staff" });
      expect(stored.spot_confirmed_at).not.toBeNull();
      expect((await events(stored.id)).map((e) => [e.from_status, e.to_status, e.actor_type, e.actor_user_id, e.reason])).toEqual([
        ["unpaid", "paid", "user", actor, "Cash at the field"],
        ["paid", "unpaid", "user", actor, "Entered by mistake"],
        ["unpaid", "waived", "user", actor, "Scholarship"],
      ]);

      const refunded = await submit(formId, { priceId: price });
      await asUser(actor);
      await rpc("mark_signup_payment_paid", { p_club_id: ALPHA, p_signup_id: refunded.signup_id, p_reason: "Check" });
      await expectRpcFailure("22023", "mark_signup_payment_refunded", { p_club_id: ALPHA, p_signup_id: refunded.signup_id, p_amount_refunded_cents: 12501 }, "INVALID_REFUND_AMOUNT");
      await rpc("mark_signup_payment_refunded", {
        p_club_id: ALPHA,
        p_signup_id: refunded.signup_id,
        p_amount_refunded_cents: 5000,
        p_reason: "Partial refund",
      });
      stored = await payment(refunded.signup_id);
      expect(stored).toMatchObject({ status: "refunded", amount_refunded_cents: 5000, cancelled_by: actor });
      expect(stored.confirmed_at).not.toBeNull();
      expect(stored.cancelled_at).not.toBeNull();
      expect(stored.spot_confirmed_at).not.toBeNull();
      await asUser(actor);
      await expectRpcFailure("22023", "mark_signup_payment_refunded", { p_club_id: ALPHA, p_signup_id: refunded.signup_id, p_amount_refunded_cents: 4000 }, "INVALID_REFUND_AMOUNT");
      expect((await events(stored.id)).map((e) => [e.from_status, e.to_status, e.amount_cents, e.actor_user_id, e.reason])).toEqual([
        ["unpaid", "paid", 12500, actor, "Check"],
        ["paid", "refunded", 5000, actor, "Partial refund"],
      ]);

      const cancelled = await submit(formId, { priceId: price });
      await asUser(actor);
      expect(await rpc("cancel_signup", { p_club_id: ALPHA, p_signup_id: cancelled.signup_id })).toMatchObject({
        signup_id: cancelled.signup_id,
        cancelled_by: actor,
        has_active_hold: false,
      });
      await expectRpcFailure("55000", "mark_signup_payment_paid", { p_club_id: ALPHA, p_signup_id: cancelled.signup_id }, "SIGNUP_CANCELLED");

      const method = await rpc("save_club_payment_method", {
        p_club_id: ALPHA,
        p_request: { kind: "manual", label: `Bank transfer ${role}`, instructions: "Reference the player name", position: 5 },
      });
      expect(method).toMatchObject({ club_id: ALPHA, kind: "manual", label: `Bank transfer ${role}`, enabled: true, position: 5 });
      const updated = await rpc("save_club_payment_method", { p_club_id: ALPHA, p_request: { id: method.id, expected_revision: 1, enabled: false } });
      expect(updated).toMatchObject({ id: method.id, enabled: false, label: `Bank transfer ${role}` });
    });
  }

  async function expectMoneyButtonsDenied(signupId: string, label: string): Promise<void> {
    const calls: Array<[string, Record<string, unknown>]> = [
      ["mark_signup_payment_paid", { p_club_id: ALPHA, p_signup_id: signupId }],
      ["undo_mark_signup_payment_paid", { p_club_id: ALPHA, p_signup_id: signupId }],
      ["waive_signup_payment", { p_club_id: ALPHA, p_signup_id: signupId }],
      ["mark_signup_payment_refunded", { p_club_id: ALPHA, p_signup_id: signupId, p_amount_refunded_cents: 100 }],
      ["cancel_signup", { p_club_id: ALPHA, p_signup_id: signupId }],
      ["save_club_payment_method", { p_club_id: ALPHA, p_request: { kind: "manual", label: "Sneaky" } }],
    ];
    for (const [name, args] of calls) {
      const { sql, values } = rpcSql(name, args);
      const error = await failure(sql, values);
      expect(error.code, `${label} ${name}: ${error.message}`).toBe("42501");
    }
  }

  it("refuses every money button and payment-method change to editors, stale sessions, anon and other clubs' staff", async () => {
    const formId = await paidForm();
    const signup = await submit(formId, { priceId: await priceId(formId, "Full season") });
    const before = await digest("onzio.signup_payments");
    const methodsBefore = await digest("onzio.club_payment_methods");

    await asStaleUser(OWNER);
    await expectMoneyButtonsDenied(signup.signup_id, "stale owner");
    await asAnon();
    await expectMoneyButtonsDenied(signup.signup_id, "anon");
    await asUser(BRAVO_ADMIN);
    await expectMoneyButtonsDenied(signup.signup_id, "other club admin");
    await asUser(USER_IDS.removed);
    await expectMoneyButtonsDenied(signup.signup_id, "removed admin");

    // Another club's owner.
    await asOwner();
    await q("insert into onzio.club_members (user_id, club_id, role, status) values ($1, $2, 'owner', 'active')", [USER_IDS.unaffiliated, BRAVO]);
    await asUser(USER_IDS.unaffiliated);
    await expectMoneyButtonsDenied(signup.signup_id, "other club owner");
    await asOwner();
    await q("delete from onzio.club_members where user_id = $1 and club_id = $2", [USER_IDS.unaffiliated, BRAVO]);

    // An editor passes the content-edit decision (forms) but never the owner/admin money check.
    await addEditor(USER_IDS.unaffiliated);
    const edited = await saveForm({ form_id: formId, title: "Edited by an editor" }, USER_IDS.unaffiliated);
    expect(edited.status).toBe("open");
    await asUser(USER_IDS.unaffiliated);
    await expectMoneyButtonsDenied(signup.signup_id, "editor");

    expect(await digest("onzio.signup_payments")).toBe(before);
    expect(await digest("onzio.club_payment_methods")).toBe(methodsBefore);
    expect((await payment(signup.signup_id)).status).toBe("unpaid");
  });

  it("refuses to undo a provider payment, and to mark paid, waive or cancel while a provider hold is active", async () => {
    const formId = await paidForm();
    const price = await priceId(formId, "Full season");
    const provider = await submit(formId, { priceId: price });
    await attemptFor(provider.signup_id, "cs_test_provider", "automatic");
    expect(await confirmCaptured("pi_test_provider", "cs_test_provider")).toMatchObject({ action: "confirmed" });
    await asUser(OWNER);
    await expectRpcFailure("55000", "undo_mark_signup_payment_paid", { p_club_id: ALPHA, p_signup_id: provider.signup_id }, "CANNOT_UNDO_PROVIDER_PAYMENT");
    await expectRpcFailure("55000", "mark_signup_payment_paid", { p_club_id: ALPHA, p_signup_id: provider.signup_id }, "PAYMENT_NOT_UNPAID");
    expect((await payment(provider.signup_id)).status).toBe("paid");

    const held = await submit(formId, { priceId: price });
    await attemptFor(held.signup_id, "cs_test_held");
    await authorize("cs_test_held", "pi_test_held");
    await asUser(OWNER);
    await expectRpcFailure("55000", "mark_signup_payment_paid", { p_club_id: ALPHA, p_signup_id: held.signup_id }, "PAYMENT_HOLD_ACTIVE");
    await expectRpcFailure("55000", "waive_signup_payment", { p_club_id: ALPHA, p_signup_id: held.signup_id }, "PAYMENT_HOLD_ACTIVE");
    await expectRpcFailure("55000", "cancel_signup", { p_club_id: ALPHA, p_signup_id: held.signup_id }, "PAYMENT_HOLD_ACTIVE");
  });

  it("shows signup_list rows only to the club's own fresh-session staff", async () => {
    const alphaForm = await paidForm();
    const alphaSignup = await submit(alphaForm, { priceId: await priceId(alphaForm, "Full season") });
    const bravoSaved = await saveForm({ slug: slug("bravo"), title: "Bravo tryouts", fields: FIELDS }, BRAVO_ADMIN, BRAVO);
    await publishForm(bravoSaved.form_id, BRAVO_ADMIN, BRAVO);
    const bravoSignup = await submit(bravoSaved.form_id, { club: BRAVO });

    const visible = async () => (await q("select club_id, signup_id from onzio.signup_list")).rows;

    await asUser(OWNER);
    const alphaRows = await visible();
    expect(alphaRows.every((r) => r.club_id === ALPHA)).toBe(true);
    expect(alphaRows.map((r) => r.signup_id)).toContain(alphaSignup.signup_id);
    expect(alphaRows.map((r) => r.signup_id)).not.toContain(bravoSignup.signup_id);
    expect(new Set(alphaRows.map((r) => r.signup_id)).size).toBe(alphaRows.length);

    await asUser(BRAVO_ADMIN);
    const bravoRows = await visible();
    expect(bravoRows.every((r) => r.club_id === BRAVO)).toBe(true);
    expect(bravoRows.map((r) => r.signup_id)).toContain(bravoSignup.signup_id);

    await asStaleUser(OWNER);
    expect(await visible()).toEqual([]);
    await asUser(USER_IDS.unaffiliated);
    expect(await visible()).toEqual([]);
    await asAnon();
    await expectFailure("42501", "select * from onzio.signup_list limit 1");
  });

  it("replays an operation id from its receipt and refuses it for another action", async () => {
    const formId = await paidForm();
    const signup = await submit(formId, { priceId: await priceId(formId, "Full season") });
    const operationId = randomUUID();
    await asUser(OWNER);
    const first = await rpc("mark_signup_payment_paid", { p_club_id: ALPHA, p_signup_id: signup.signup_id, p_operation_id: operationId });
    const replay = await rpc("mark_signup_payment_paid", { p_club_id: ALPHA, p_signup_id: signup.signup_id, p_operation_id: operationId });
    expect(replay).toEqual(first);
    expect(await events((await payment(signup.signup_id)).id)).toHaveLength(1);
    await asUser(OWNER);
    await expectRpcFailure("23505", "waive_signup_payment", { p_club_id: ALPHA, p_signup_id: signup.signup_id, p_operation_id: operationId }, "IDEMPOTENCY_CONFLICT");
    expect(
      await row("select action from onzio_private.signup_action_receipts where club_id = $1 and operation_id = $2", [ALPHA, operationId]),
    ).toEqual({ action: "mark_signup_payment_paid" });

    const saveOperation = randomUUID();
    const formSlug = slug();
    const saved = await saveForm({ slug: formSlug, title: "Once", fields: FIELDS }, OWNER, ALPHA, saveOperation);
    const savedAgain = await saveForm({ slug: formSlug, title: "Once", fields: FIELDS }, OWNER, ALPHA, saveOperation);
    expect(savedAgain).toEqual(saved);
    expect((await row("select count(*)::int as n from onzio.forms where club_id = $1 and slug = $2", [ALPHA, formSlug])).n).toBe(1);
  });
});

describe("hardening, rollback and purge compatibility", () => {
  const sql = readFileSync(MIGRATION, "utf8");
  const functionsIn = (text: string) =>
    [...text.matchAll(/create (?:or replace )?function (onzio(?:_private)?)\.([a-z_]+)\(/g)].map((m) => ({ schema: m[1], name: m[2] }));
  const created = functionsIn(sql);
  // Everything the later assistant-foundation migration added or redefined is held to the same rules.
  const all = [...new Map([...created, ...functionsIn(readFileSync(FOUNDATION, "utf8"))].map((f) => [`${f.schema}.${f.name}`, f])).values()];
  const header = sql.slice(0, sql.indexOf("-- 1. Snapshot store"));

  async function functionRows() {
    await asOwner();
    const { rows } = await q(
      `select n.nspname as schema, p.proname as name, p.oid::regprocedure::text as signature, p.prosecdef, p.proconfig,
              has_function_privilege('anon', p.oid, 'execute') as anon,
              has_function_privilege('authenticated', p.oid, 'execute') as authenticated,
              has_function_privilege('service_role', p.oid, 'execute') as service_role,
              coalesce(array_to_string(p.proacl, ','), '') as acl
       from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where (n.nspname, p.proname) in (select * from unnest($1::text[], $2::text[]))`,
      [all.map((f) => f.schema), all.map((f) => f.name)],
    );
    return rows;
  }

  it("hardens every function: empty search path, no PUBLIC or anon execute, one role per definer", async () => {
    const rows = await functionRows();
    expect(rows).toHaveLength(all.length);
    for (const fn of rows) {
      expect(fn.proconfig, fn.signature).toContain('search_path=""');
      expect(fn.anon, `${fn.signature} anon`).toBe(false);
      expect(fn.acl, `${fn.signature} PUBLIC`).not.toMatch(/(^|,)=/);
      if (fn.schema === "onzio") expect(fn.prosecdef, fn.signature).toBe(false);
      if (fn.prosecdef) {
        expect(fn.schema, fn.signature).toBe("onzio_private");
        expect(Number(fn.authenticated) + Number(fn.service_role), `${fn.signature} one role`).toBe(1);
        // Its wrapper carries the same single grant.
        const wrapper = rows.find((other) => other.schema === "onzio" && other.name === fn.name);
        expect(wrapper, `${fn.name} wrapper`).toBeDefined();
        expect([wrapper.authenticated, wrapper.service_role]).toEqual([fn.authenticated, fn.service_role]);
      }
    }
    const definers = rows.filter((fn) => fn.prosecdef).map((fn) => fn.name);
    // Helpers: no API role may call them.
    for (const fn of rows.filter((other) => other.schema === "onzio_private" && !definers.includes(other.name) && !other.prosecdef)) {
      expect([fn.authenticated, fn.service_role], `${fn.signature} helper`).toEqual([false, false]);
    }
    const moneyAndForms = ["save_form", "publish_form", "close_form", "archive_form", "restore_form_snapshot", "save_club_payment_method",
      "publish_waiver_version", "archive_waiver", "create_waiver_request", "mark_signup_payment_paid", "undo_mark_signup_payment_paid",
      "waive_signup_payment", "mark_signup_payment_refunded", "cancel_signup"];
    for (const fn of rows.filter((other) => other.prosecdef)) {
      expect(fn.authenticated, fn.name).toBe(moneyAndForms.includes(fn.name));
    }
  });

  it("makes signup_list a security-invoker view readable by staff roles only, and keeps snapshots private", async () => {
    await asOwner();
    const view = await q("select reloptions from pg_class where oid = 'onzio.signup_list'::regclass");
    expect(view.rows[0].reloptions).toContain("security_invoker=true");
    const grants = await q(
      `select r.role, has_table_privilege(r.role, 'onzio.signup_list', 'select') as can_select
       from unnest(array['anon', 'authenticated', 'service_role']) as r(role) order by 1`,
    );
    expect(grants.rows).toEqual([
      { role: "anon", can_select: false },
      { role: "authenticated", can_select: true },
      { role: "service_role", can_select: true },
    ]);
    const snapshots = await q(
      `select r.role, p.privilege
       from unnest(array['anon', 'authenticated', 'service_role']) as r(role)
       cross join unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) as p(privilege)
       where has_table_privilege(r.role, 'onzio_private.form_snapshots', p.privilege) order by 1, 2`,
    );
    expect(snapshots.rows).toEqual([
      { role: "service_role", privilege: "INSERT" },
      { role: "service_role", privilege: "SELECT" },
    ]);
    expect((await q("select relrowsecurity from pg_class where oid = 'onzio_private.form_snapshots'::regclass")).rows[0].relrowsecurity).toBe(true);
    // One payment row per signup.
    const index = await q("select indexdef from pg_indexes where schemaname = 'onzio' and indexname = 'signup_payments_one_per_signup_key'");
    expect(index.rows[0].indexdef).toMatch(/CREATE UNIQUE INDEX .* \(club_id, signup_id\)/);
    const formId = await openForm({ collect_payment: true, prices: [{ label: "Full", amount_cents: 1000 }], payment_method_ids: [methods.cash] });
    const signup = await submit(formId, { priceId: await priceId(formId, "Full") });
    await asOwner();
    await expectFailure(
      "23505",
      "insert into onzio.signup_payments (club_id, signup_id, amount_cents) values ($1, $2, 1000)",
      [ALPHA, signup.signup_id],
    );
  });

  it("names every new object in its rollback notes, and the rollback removes them all without touching M1a", async () => {
    for (const fn of created) expect(header, `${fn.schema}.${fn.name}`).toContain(fn.name);
    for (const name of ["drop view onzio.signup_list", "signup_payments_one_per_signup_key", "drop table onzio_private.form_snapshots", "notify pgrst, 'reload schema'"]) {
      expect(header).toContain(name);
    }
    expect(header.indexOf("drop view onzio.signup_list")).toBeLessThan(header.indexOf("drop table onzio_private.form_snapshots"));

    // M1a data, seeded through the new functions, must survive the rollback.
    const formId = await openForm({ collect_payment: true, prices: [{ label: "Full", amount_cents: 1000 }], payment_method_ids: [methods.cash] });
    const signup = await submit(formId, { priceId: await priceId(formId, "Full") });
    await asUser(OWNER);
    await rpc("mark_signup_payment_paid", { p_club_id: ALPHA, p_signup_id: signup.signup_id });
    const m1a = ["onzio.forms", "onzio.form_fields", "onzio.form_prices", "onzio.form_payment_methods", "onzio.signups", "onzio.signup_payments", "onzio.signup_payment_events"];
    const before = Object.fromEntries(await Promise.all(m1a.map(async (table) => [table, await digest(table)])));

    const signatures = (await functionRows()).map((fn) => ({ schema: fn.schema, signature: fn.signature as string }));
    await asOwner();
    await q("drop view onzio.signup_list");
    for (const schema of ["onzio", "onzio_private"]) {
      for (const fn of signatures.filter((item) => item.schema === schema)) await q(`drop function ${fn.signature}`);
    }
    await q("drop index onzio.signup_payments_one_per_signup_key");
    await q("drop table onzio_private.form_snapshots");
    await q("notify pgrst, 'reload schema'");

    expect(await functionRows()).toEqual([]);
    expect((await q("select to_regclass('onzio.signup_list') as v, to_regclass('onzio_private.form_snapshots') as t, to_regclass('onzio.signup_payments_one_per_signup_key') as i")).rows[0])
      .toEqual({ v: null, t: null, i: null });
    expect(Object.fromEntries(await Promise.all(m1a.map(async (table) => [table, await digest(table)])))).toEqual(before);
    expect((await q("select to_regprocedure('onzio_private.purge_archived_club(uuid,text,text,uuid)') is not null as ok")).rows[0].ok).toBe(true);
  });

  it("cascades snapshots with their form and club, so the archived-club purge needs no change", async () => {
    await asOwner();
    const { rows } = await q(
      `select conname, confdeltype from pg_constraint
       where conrelid = 'onzio_private.form_snapshots'::regclass and contype = 'f' order by conname`,
    );
    expect(rows).toEqual([
      { conname: "form_snapshots_club_id_fkey", confdeltype: "c" },
      { conname: "form_snapshots_club_id_form_id_fkey", confdeltype: "c" },
    ]);
    const saved = await saveForm({ slug: slug(), title: "Short lived", fields: FIELDS });
    await saveForm({ form_id: saved.form_id, title: "Short lived, renamed" });
    await asOwner();
    const count = async () =>
      (await q("select count(*)::int as n from onzio_private.form_snapshots where club_id = $1 and form_id = $2", [ALPHA, saved.form_id])).rows[0].n;
    expect(await count()).toBe(2);
    await q("delete from onzio.forms where club_id = $1 and id = $2", [ALPHA, saved.form_id]);
    expect(await count()).toBe(0);
    // The purge's own definition is untouched by this migration.
    expect(sql).not.toMatch(/function onzio_private\.purge_archived_club/);
  });
});

describe("every change names the revision it replaces", () => {
  it("refuses a form change with no expected revision, and changes nothing", async () => {
    const formId = await openForm({});
    const before = await digest("onzio.forms");
    await asUser(OWNER);
    const calls: Array<[string, Record<string, unknown>]> = [
      ["save_form", { p_request: { form_id: formId, title: "Blind write" } }],
      ["save_form", { p_request: { form_id: formId, expected_revision: null, title: "Blind write" } }],
      ["publish_form", { p_form_id: formId }],
      ["close_form", { p_form_id: formId }],
      ["archive_form", { p_form_id: formId }],
      ["restore_form_snapshot", { p_form_id: formId, p_target_revision: 1 }],
    ];
    for (const [name, args] of calls) {
      await expectRpcFailure("22023", name, { p_club_id: ALPHA, ...args }, "EXPECTED_REVISION_REQUIRED");
    }
    for (const name of ["publish_form", "close_form", "archive_form"]) {
      await expectRpcFailure("PT409", name, { p_club_id: ALPHA, p_form_id: formId, p_expected_revision: 1 }, "REVISION_CONFLICT");
    }
    expect(await digest("onzio.forms")).toBe(before);
  });

  it("refuses a revision sent without an id, instead of creating a duplicate", async () => {
    await asUser(OWNER);
    const club = { p_club_id: ALPHA };
    await expectRpcFailure("22023", "save_form", { ...club, p_request: { expected_revision: 4, slug: slug(), title: "Camp" } }, "INVALID_FORM_REQUEST");
    await expectRpcFailure("22023", "save_club_payment_method", { ...club, p_request: { expected_revision: 4, kind: "manual", label: "Wire" } }, "INVALID_PAYMENT_METHOD_REQUEST");
    await expectRpcFailure("22023", "publish_waiver_version", { ...club, p_waiver_id: null, p_title: "Release", p_body: "Text", p_expected_revision: 4 }, "INVALID_WAIVER_REQUEST");
  });

  it("holds a way to pay to its revision, and leaves creating one unchanged", async () => {
    await asUser(OWNER);
    const save = (request: Json) => ({ p_club_id: ALPHA, p_request: request });
    const method = await rpc("save_club_payment_method", save({ kind: "manual", label: "Bank transfer" }));
    expect(method.revision).toBe(1);
    await expectRpcFailure("22023", "save_club_payment_method", save({ id: method.id, label: "Blind" }), "EXPECTED_REVISION_REQUIRED");
    expect(await rpc("save_club_payment_method", save({ id: method.id, expected_revision: 1, label: "Wire" }))).toMatchObject({ label: "Wire", revision: 2 });
    await expectRpcFailure("PT409", "save_club_payment_method", save({ id: method.id, expected_revision: 1, label: "Stale" }), "REVISION_CONFLICT");
    expect(await row("select label, revision::int from onzio.club_payment_methods where id = $1", [method.id])).toEqual({ label: "Wire", revision: 2 });
  });

  it("holds a waiver to its revision when publishing a new version", async () => {
    const waiver = await publishWaiver("Liability waiver");
    expect(waiver.revision).toBe(1);
    const publish = (extra: Json) => ({ p_club_id: ALPHA, p_waiver_id: waiver.waiver_id, p_title: null, p_body: "Second edition", ...extra });
    await asUser(OWNER);
    await expectRpcFailure("22023", "publish_waiver_version", publish({}), "EXPECTED_REVISION_REQUIRED");
    expect(await rpc("publish_waiver_version", publish({ p_expected_revision: 1 }))).toMatchObject({ version_number: 2, revision: 2 });
    await expectRpcFailure("PT409", "publish_waiver_version", publish({ p_expected_revision: 1 }), "REVISION_CONFLICT");
    expect((await row("select count(*)::int as n from onzio.waiver_versions where waiver_id = $1", [waiver.waiver_id])).n).toBe(2);
  });

  it("archives a waiver once, at the revision the caller saw, for that club's staff only", async () => {
    const waiver = await publishWaiver("Old waiver");
    const operationId = randomUUID();
    const args = { p_club_id: ALPHA, p_waiver_id: waiver.waiver_id };
    for (const actor of [BRAVO_ADMIN, USER_IDS.removed, USER_IDS.unaffiliated]) {
      await asUser(actor);
      await expectRpcFailure("42501", "archive_waiver", { ...args, p_expected_revision: 1 });
    }
    await asAnon();
    await expectRpcFailure("42501", "archive_waiver", { ...args, p_expected_revision: 1 });
    await asUser(BRAVO_ADMIN);
    await expectRpcFailure("P0002", "archive_waiver", { ...args, p_club_id: BRAVO, p_expected_revision: 1 }, "WAIVER_NOT_FOUND");
    await asUser(OWNER);
    await expectRpcFailure("22023", "archive_waiver", args, "EXPECTED_REVISION_REQUIRED");
    await expectRpcFailure("PT409", "archive_waiver", { ...args, p_expected_revision: 2 }, "REVISION_CONFLICT");
    const archived = await rpc("archive_waiver", { ...args, p_expected_revision: 1, p_operation_id: operationId });
    expect(archived).toMatchObject({ waiver_id: waiver.waiver_id, revision: 2 });
    expect(await rpc("archive_waiver", { ...args, p_expected_revision: 1, p_operation_id: operationId })).toEqual(archived);
    await expectRpcFailure("55000", "archive_waiver", { ...args, p_expected_revision: 2 }, "WAIVER_ARCHIVED");
    expect(await row("select revision::int, archived_at is not null as archived from onzio.waivers where id = $1", [waiver.waiver_id])).toEqual({ revision: 2, archived: true });
  });
});

describe("an operation id belongs to one request", () => {
  // Same id: the same content replays the stored answer, any other content is refused.
  async function expectOneRequest(name: string, args: Record<string, unknown>, changed: Record<string, unknown>) {
    const p_operation_id = randomUUID();
    await asUser(OWNER);
    const first = await rpc(name, { ...args, p_operation_id });
    expect(await rpc(name, { ...args, p_operation_id }), `${name} replay`).toEqual(first);
    await expectRpcFailure("23505", name, { ...args, ...changed, p_operation_id }, "IDEMPOTENCY_CONFLICT");
    const stored = await row("select action, request_hash from onzio_private.signup_action_receipts where operation_id = $1", [p_operation_id]);
    expect(stored.action).toBe(name);
    expect(stored.request_hash).toMatch(/^[0-9a-f]{64}$/);
    return { first, p_operation_id };
  }

  it("for form, way-to-pay and waiver changes", async () => {
    const club = { p_club_id: ALPHA };
    const request = { slug: slug(), title: "Camp", fields: FIELDS };
    const { first: form } = await expectOneRequest("save_form", { ...club, p_request: request }, { p_request: { ...request, title: "Other" } });
    const byForm = { ...club, p_form_id: form.form_id };
    await expectOneRequest("publish_form", { ...byForm, p_expected_revision: 1 }, { p_expected_revision: 2 });
    await expectOneRequest("close_form", { ...byForm, p_expected_revision: 2 }, { p_expected_revision: 3 });
    await expectOneRequest("restore_form_snapshot", { ...byForm, p_target_revision: 1, p_expected_revision: 3 }, { p_target_revision: 2 });
    await expectOneRequest("archive_form", { ...byForm, p_expected_revision: 4 }, { p_form_id: randomUUID() });
    await expectOneRequest(
      "save_club_payment_method",
      { ...club, p_request: { kind: "manual", label: "Wire" } },
      { p_request: { kind: "manual", label: "Check" } },
    );
    const { first: waiver } = await expectOneRequest(
      "publish_waiver_version",
      { ...club, p_waiver_id: null, p_title: "Release", p_body: "One" },
      { p_body: "Two" },
    );
    const byWaiver = { ...club, p_waiver_id: waiver.waiver_id };
    const link = { ...byWaiver, p_recipient_email: "parent@example.com", p_token_hash: hex64(), p_expires_at: new Date(Date.now() + 3600_000).toISOString() };
    const { first: sent, p_operation_id } = await expectOneRequest("create_waiver_request", link, { p_recipient_email: "other@example.com" });
    // A retry mints a new secret and expiry on the server; it is still the same request.
    await asUser(OWNER);
    expect((await rpc("create_waiver_request", { ...link, p_token_hash: hex64(), p_expires_at: new Date(Date.now() + 7200_000).toISOString(), p_operation_id })).request_id).toBe(sent.request_id);
    await expectOneRequest("archive_waiver", { ...byWaiver, p_expected_revision: 1 }, { p_expected_revision: 2 });
  });

  it("for the money buttons", async () => {
    const formId = await openForm({
      collect_payment: true,
      prices: [{ label: "Full season", amount_cents: 12500 }],
      payment_method_ids: [methods.cash],
    });
    const price = await priceId(formId, "Full season");
    const signup = async () => ({ p_club_id: ALPHA, p_signup_id: (await submit(formId, { priceId: price })).signup_id });
    const paid = await signup();
    await expectOneRequest("mark_signup_payment_paid", { ...paid, p_reason: "Cash" }, { p_reason: "Check" });
    await expectOneRequest("undo_mark_signup_payment_paid", { ...paid, p_reason: "Mistake" }, { p_reason: "Other" });
    await asUser(OWNER);
    await rpc("mark_signup_payment_paid", paid);
    await expectOneRequest("mark_signup_payment_refunded", { ...paid, p_amount_refunded_cents: 5000 }, { p_amount_refunded_cents: 6000 });
    await expectOneRequest("waive_signup_payment", { ...(await signup()), p_reason: "Scholarship" }, { p_reason: "Other" });
    const other = await signup();
    await expectOneRequest("cancel_signup", await signup(), { p_signup_id: other.p_signup_id });
  });

  it("refuses a receipt stored before hashes existed instead of guessing", async () => {
    const operationId = randomUUID();
    await asOwner();
    await q("insert into onzio_private.signup_action_receipts (club_id, operation_id, action, response) values ($1, $2, 'save_form', '{}'::jsonb)", [ALPHA, operationId]);
    await asUser(OWNER);
    await expectRpcFailure("23505", "save_form", { p_club_id: ALPHA, p_request: { slug: slug(), title: "Camp", fields: FIELDS }, p_operation_id: operationId }, "IDEMPOTENCY_CONFLICT");
  });
});
