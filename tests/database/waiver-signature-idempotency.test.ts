import { randomBytes, randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CLUB_IDS, USER_IDS } from "../fixtures/entities";
import { assertSafeTestEnvironment } from "../helpers/environment";
import { localPostgresConfig } from "../helpers/local-postgres";

// Waiver signature idempotency (supabase/migrations/20261219130000_waiver_signature_request_idempotency.sql):
// one immutable signature per (club, request), enforced by waiver_signatures_club_request_key and by
// onzio_private.sign_waiver locking the request. Each test runs in one transaction that is rolled back,
// except the concurrency test, which commits its own waiver and request on separate connections and then
// removes them with the archived-club purge flag (the only path the append-only triggers allow).

const ALPHA = CLUB_IDS.alpha;
const OWNER = USER_IDS.ownerAal2;

type PgError = { code?: string; message: string; constraint?: string };
type Json = Record<string, any>;

let db: Client;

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

async function asService(): Promise<void> {
  await asOwner();
  await q("set local role service_role");
}

async function asStaff(client: Client): Promise<void> {
  const { rows } = await client.query("select floor(extract(epoch from now()))::bigint as second");
  const claims = JSON.stringify({
    sub: OWNER,
    role: "authenticated",
    aal: "aal1",
    amr: [{ method: "otp", timestamp: Number(rows[0].second) }],
  });
  await client.query("select set_config('request.jwt.claims', $1, true)", [claims]);
  await client.query("set local role authenticated");
}

async function publish(client: Client, title: string): Promise<Json> {
  const { rows } = await client.query("select onzio.publish_waiver_version($1, null, $2, $3) as r", [
    ALPHA,
    title,
    `${title} ${randomUUID()}`,
  ]);
  return rows[0].r;
}

async function createRequest(client: Client, waiverId: string, tokenHash: string, expiresAt: string): Promise<Json> {
  const { rows } = await client.query("select onzio.create_waiver_request($1, $2, $3, $4, $5) as r", [
    ALPHA,
    waiverId,
    "parent@example.com",
    tokenHash,
    expiresAt,
  ]);
  return rows[0].r;
}

const inAnHour = () => new Date(Date.now() + 3600_000).toISOString();

function signSql() {
  return `select onzio.sign_waiver(
    p_club_id => $1, p_waiver_id => $2, p_waiver_version_id => $3, p_signer_email => $4,
    p_typed_name => $5, p_signed_for_name => $6, p_signup_id => $7, p_request_token_hash => $8
  ) as r`;
}

function signValues(waiver: Json, tokenHash: string | null, typedName = "Pat Parent") {
  return [ALPHA, waiver.waiver_id, waiver.version_id, "parent@example.com", typedName, null, null, tokenHash];
}

async function signatureCount(client: Client, requestId: string): Promise<number> {
  const { rows } = await client.query(
    "select count(*)::int as n from onzio.waiver_signatures where club_id = $1 and request_id = $2",
    [ALPHA, requestId],
  );
  return rows[0].n;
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

describe("waiver signature idempotency", () => {
  async function liveRequest() {
    await asOwner();
    await asStaff(db);
    const waiver = await publish(db, "Liability waiver");
    const token = hex64();
    const request = await createRequest(db, waiver.waiver_id, token, inAnHour());
    await asOwner();
    return { waiver, token, request };
  }

  it("returns the same signature for repeated signing of one request and stores exactly one row", async () => {
    const { waiver, token, request } = await liveRequest();
    await asService();
    const first = (await q(signSql(), signValues(waiver, token))).rows[0].r;
    const second = (await q(signSql(), signValues(waiver, token, "Someone Else"))).rows[0].r;
    const third = (await q(signSql(), signValues(waiver, token))).rows[0].r;

    expect(first).toMatchObject({ request_id: request.request_id, already_signed: false });
    expect(second).toMatchObject({ signature_id: first.signature_id, already_signed: true });
    expect(third).toMatchObject({ signature_id: first.signature_id, already_signed: true });
    // The stored row is the first signing, not the repeat's inputs.
    await asOwner();
    const stored = await q("select typed_name from onzio.waiver_signatures where id = $1", [first.signature_id]);
    expect(stored.rows[0].typed_name).toBe("Pat Parent");
    expect(await signatureCount(db, request.request_id)).toBe(1);
  });

  it("rejects a direct duplicate (club_id, request_id) insert with waiver_signatures_club_request_key", async () => {
    const { waiver, token, request } = await liveRequest();
    await asService();
    await q(signSql(), signValues(waiver, token));
    await asOwner();
    await q("savepoint duplicate");
    let error: PgError | null = null;
    try {
      await q(
        `insert into onzio.waiver_signatures
           (club_id, waiver_id, waiver_version_id, content_sha256, signer_email, typed_name, request_id)
         select club_id, waiver_id, waiver_version_id, content_sha256, signer_email, 'Another Name', request_id
         from onzio.waiver_signatures where club_id = $1 and request_id = $2`,
        [ALPHA, request.request_id],
      );
    } catch (caught) {
      error = caught as PgError;
    }
    await q("rollback to savepoint duplicate");
    expect(error?.code).toBe("23505");
    expect(error?.constraint).toBe("waiver_signatures_club_request_key");
  });

  it("still allows many signatures without a request on the same waiver", async () => {
    const { waiver } = await liveRequest();
    await asService();
    const a = (await q(signSql(), signValues(waiver, null))).rows[0].r;
    const b = (await q(signSql(), signValues(waiver, null))).rows[0].r;
    expect(a.signature_id).not.toBe(b.signature_id);
    expect(a).toMatchObject({ request_id: null, already_signed: false });
    await asOwner();
    const { rows } = await q(
      "select count(*)::int as n from onzio.waiver_signatures where club_id = $1 and waiver_id = $2 and request_id is null",
      [ALPHA, waiver.waiver_id],
    );
    expect(rows[0].n).toBe(2);
  });

  it("keeps returning the existing signature after the request expires, then still rejects an unsigned expired link", async () => {
    const { waiver, token, request } = await liveRequest();
    await asService();
    const first = (await q(signSql(), signValues(waiver, token))).rows[0].r;

    await asOwner();
    await q(
      "update onzio.waiver_requests set sent_at = now() - interval '3 days', expires_at = now() - interval '1 day' where club_id = $1 and id = $2",
      [ALPHA, request.request_id],
    );
    await asService();
    const repeat = (await q(signSql(), signValues(waiver, token))).rows[0].r;
    expect(repeat).toMatchObject({ signature_id: first.signature_id, already_signed: true });

    // An expired link that was never signed is still refused.
    await asOwner();
    const unsignedToken = hex64();
    await q(
      `insert into onzio.waiver_requests (club_id, waiver_id, recipient_email, token_hash, sent_at, expires_at)
       values ($1, $2, 'parent@example.com', $3, now() - interval '2 days', now() - interval '1 day')`,
      [ALPHA, waiver.waiver_id, unsignedToken],
    );
    await asService();
    await q("savepoint expired");
    let error: PgError | null = null;
    try {
      await q(signSql(), signValues(waiver, unsignedToken));
    } catch (caught) {
      error = caught as PgError;
    }
    await q("rollback to savepoint expired");
    expect(error?.code).toBe("55000");
    expect(error?.message).toContain("WAIVER_REQUEST_EXPIRED");
  });
});

describe("concurrent signing of one request", () => {
  it("serializes two committed signings: both succeed with one signature and one row", async () => {
    const config = localPostgresConfig();
    const setup = new Client(config);
    const first = new Client(config);
    const second = new Client(config);
    await setup.connect();
    let waiver: Json | undefined;
    let request: Json | undefined;
    try {
      await setup.query("begin");
      await asStaff(setup);
      waiver = await publish(setup, "Concurrent waiver");
      const token = hex64();
      request = await createRequest(setup, waiver.waiver_id, token, inAnHour());
      await setup.query("commit");

      await first.connect();
      await second.connect();
      for (const client of [first, second]) {
        await client.query("begin");
        await client.query("set local role service_role");
      }
      const secondPid = (await second.query("select pg_backend_pid() as pid")).rows[0].pid;

      // The first signing holds the request row lock until it commits.
      const winner = (await first.query(signSql(), signValues(waiver, token, "First Signer"))).rows[0].r;
      expect(winner.already_signed).toBe(false);

      const loser = second.query(signSql(), signValues(waiver, token, "Second Signer")).then(
        (result) => ({ result: result.rows[0].r as Json, error: null as PgError | null }),
        (error: PgError) => ({ result: null, error }),
      );
      let waiting = false;
      for (let i = 0; i < 100 && !waiting; i += 1) {
        const { rows } = await setup.query("select wait_event_type from pg_stat_activity where pid = $1", [secondPid]);
        waiting = rows[0]?.wait_event_type === "Lock";
        if (!waiting) await new Promise((done) => setTimeout(done, 50));
      }
      expect(waiting, "second signing waits on the request row lock").toBe(true);

      await first.query("commit");
      const outcome = await loser;
      expect(outcome.error).toBeNull();
      expect(outcome.result).toMatchObject({ signature_id: winner.signature_id, already_signed: true });
      await second.query("commit");

      expect(await signatureCount(setup, request.request_id)).toBe(1);
      const stored = await setup.query("select typed_name from onzio.waiver_signatures where id = $1", [winner.signature_id]);
      expect(stored.rows[0].typed_name).toBe("First Signer");
    } finally {
      await first.end().catch(() => undefined);
      await second.end().catch(() => undefined);
      if (waiver) {
        // Append-only rows can only be deleted under the archived-club purge flag.
        await setup.query("rollback").catch(() => undefined);
        await setup.query("begin");
        await setup.query("select set_config('onzio.purging', 'true', true)");
        await setup.query("delete from onzio.waiver_signatures where club_id = $1 and waiver_id = $2", [ALPHA, waiver.waiver_id]);
        await setup.query("delete from onzio.waiver_requests where club_id = $1 and waiver_id = $2", [ALPHA, waiver.waiver_id]);
        await setup.query("update onzio.waivers set current_version_id = null where club_id = $1 and id = $2", [ALPHA, waiver.waiver_id]);
        await setup.query("delete from onzio.waiver_versions where club_id = $1 and waiver_id = $2", [ALPHA, waiver.waiver_id]);
        await setup.query("delete from onzio.waivers where club_id = $1 and id = $2", [ALPHA, waiver.waiver_id]);
        await setup.query("commit");
      }
      await setup.end();
    }
  });
});
