import { execFile, fork, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { once } from "node:events";
import { promisify } from "node:util";
import { Client } from "pg";
import { z } from "zod";
import { chmod, mkdtemp, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { expect, it, vi } from "vitest";
import { academySchemaFingerprint, academyTenantFingerprint } from "../helpers/academy-coordination-content";
import { coordinationProofTenant } from "../helpers/coordination-proof-identity";
import { CLUB_IDS, USER_IDS } from "../fixtures/entities";
import { coordinationDigests, discardVerifiedCleanJournal, openCoordinationProof, recoverCoordinationProof } from "../helpers/site-coordination-proof";

async function runFullSiteProof() {
  const proof = await openCoordinationProof();
  const failures: unknown[] = [];
  try {
    expect(proof.tenant).toEqual(coordinationProofTenant(proof.clubId));
    expect((await proof.db.query("select slug from onzio.clubs where id=$1", [proof.clubId])).rows).toEqual([{ slug: proof.tenant.slug }]);
    expect((await proof.db.query("select hostname from onzio.club_domains where club_id=$1", [proof.clubId])).rows).toEqual([{ hostname: proof.tenant.hostname }]);
    const parameters = await proof.populateAcademy();
    expect(parameters.programSlug).toBe("proof-academy-program");
    expect((await stat(proof.recoveryFile)).mode & 0o777).toBe(0o600);
    const journal = JSON.parse(await readFile(proof.recoveryFile, "utf8"));
    expect(journal).toMatchObject({ version: 2, ownerPid: process.pid, stage: "populated", baseline: { scope: "academy", immutableTrigger: "O" } });
    expect(journal.baseline.protectedSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(journal.baseline.schemaSha256).toMatch(/^[a-f0-9]{64}$/);
    await expect(recoverCoordinationProof(proof.recoveryFile)).rejects.toThrow("Cannot recover a live proof owner");
    for (const [table, minimum] of [["programs", 1], ["tryouts", 1], ["players", 2], ["staff", 1], ["matches", 2], ["shop_kit_section", 4], ["forms", 1], ["club_subscriptions", 1], ["stripe_events", 1]] as const) {
      expect((await proof.db.query(`select count(*)::int as count from onzio.${table} where club_id=$1`, [proof.clubId])).rows[0].count).toBeGreaterThanOrEqual(minimum);
    }
    expect((await proof.db.query("select environment from onzio.club_stripe_connect where club_id=$1", [proof.clubId])).rows).toEqual([{ environment: "test" }]);
    await proof.registerRelease(coordinationDigests.a, proof.documents.a);
    await proof.registerRelease(coordinationDigests.b, proof.documents.b);
    const worker = await proof.registerWorker([coordinationDigests.a, coordinationDigests.b]);
    const generation = await proof.replaceFleet((await proof.snapshot()).generation, [worker]);
    const a = await proof.transition(null, generation, coordinationDigests.a);
    const b = await proof.transition(a, generation, coordinationDigests.b);
    const actor = await proof.connection("authenticated");
    const second = Number((await proof.db.query("select floor(extract(epoch from now()))::bigint as value")).rows[0].value);
    await actor.query("select set_config('request.jwt.claims',$1,false)", [JSON.stringify({ sub: USER_IDS.ownerAal2, role: "authenticated", aal: "aal1", amr: [{ method: "otp", timestamp: second }] })]);
    const loaded = (await actor.query("select onzio.load_homepage($1) as data", [proof.clubId])).rows[0].data;
    await actor.query("select onzio.save_homepage($1,$2) as data", [proof.clubId, { operationId: randomUUID(), expectedRevision: loaded.revision, designRevision: loaded.designRevision, sections: { hero: { intro: "Current full-site content before rollback" } } }]);
    const before = await proof.checkpoint();
    await proof.db.query("begin");
    try {
      await proof.db.query("update onzio.club_subscriptions set paid_through=paid_through+interval '1 day' where club_id=$1", [proof.clubId]);
      await expect(proof.assertPreserved(before)).rejects.toThrow("Rollback changed content");
    } finally { await proof.db.query("rollback"); }
    const authorityBefore = await proof.assignmentAuthority();
    const rollback = await proof.transition(b, generation, coordinationDigests.a, proof.db, "rollback");
    await proof.assertPreserved(before);
    const authorityAfter = await proof.assignmentAuthority();
    expect(authorityAfter.state).toMatchObject({ pointer: proof.documents.a, event: { id: rollback, previousId: b } });
    expect(authorityAfter.epoch).not.toBe(authorityBefore.epoch);
    expect((await proof.db.query("select intro from onzio.homepage_hero_content where club_id=$1", [proof.clubId])).rows[0].intro).toBe("Current full-site content before rollback");
    const restore = await proof.invalidAssignment();
    expect((await proof.snapshot()).pointer).not.toBe(proof.documents.a);
    await restore();
    expect((await proof.snapshot()).pointer).toBe(proof.documents.a);
  } catch (error) { failures.push(error); }
  const cleanup = await Promise.allSettled([proof.close(), proof.close()]);
  for (const result of cleanup) {
    if (result.status === "rejected" && !failures.includes(result.reason)) failures.push(result.reason);
  }
  // A failed test whose cleanup still verified clean has nothing left to recover, so do not leave its folder behind.
  if (failures.length > 0) await discardVerifiedCleanJournal(proof.recoveryFile).catch(() => undefined);
  if (failures.length === 1) throw failures[0];
  if (failures.length > 1) throw new AggregateError(failures, "Full-site regression and cleanup both failed");
  expect(JSON.parse(await readFile(proof.recoveryFile, "utf8")).stage).toBe("verified-clean");
  await expect(proof.close()).resolves.toBeUndefined();
  await discardVerifiedCleanJournal(proof.recoveryFile);
}

it("populates its own complete Academy, preserves current content and billing through rollback, and verifies cleanup", runFullSiteProof, 60_000);

it("recovers the original baselines after a cleanup failure and owner exit", async () => {
  const control = `academy_recovery_control_${randomUUID().replaceAll("-", "")}`;
  const db = new Client({ host: "127.0.0.1", port: 54322, user: "postgres", password: "postgres", database: "postgres" });
  await db.connect();
  let child: ReturnType<typeof fork> | undefined;
  let exited: Promise<unknown[]> | undefined;
  const failures: unknown[] = [];
  let target: { recoveryFile: string; clubId: string; schema: string } | undefined;
  let controlCreated = false;
  let changedControl = false;
  let wrongOwner = false;
  const peerId = randomUUID();
  let peerCreated = false;
  let fixtureVerifiedClean = false;
  async function removePeer() {
    await db.query("begin");
    try {
      await db.query("delete from onzio.club_members where club_id=$1", [peerId]);
      await db.query("delete from onzio.audit_events where club_id=$1", [peerId]);
      await db.query("delete from onzio.clubs where id=$1", [peerId]);
      await db.query("commit");
      peerCreated = false;
    } catch (error) { await db.query("rollback"); throw error; }
  }
  async function message(phase: "opened" | "populated" | "cleanup-failed") {
    if (!child || !exited) throw new Error("Recovery child has not started");
    const active = child;
    const done = exited;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const value = await Promise.race([
        once(active, "message").then(([value]) => value),
        done.then(() => { throw new Error("Recovery child exited before its expected message"); }),
        new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`Recovery child ${phase} message timed out`)), 30_000); }),
      ]);
      if (typeof value === "object" && value !== null && "kind" in value && value.kind === "unexpected-failure") {
        const failure = z.object({ kind: z.literal("unexpected-failure"), phase: z.enum(["opening", "populating", "closing"]), code: z.string().regex(/^(?:[0-9A-Z]{5}|UNKNOWN)$/) }).strict().parse(value);
        throw new Error(`Recovery child failed during ${failure.phase} (${failure.code})`);
      }
      return value;
    } finally { if (timer) clearTimeout(timer); }
  }
  try {
    await db.query("set statement_timeout='8s'");
    const schemaBefore = await academySchemaFingerprint(db, `site_coordination_${randomUUID().replaceAll("-", "")}`);
    await db.query(`create schema ${control}`);
    controlCreated = true;
    child = fork(resolve("tests/fixtures/site-coordination/recovery-child.ts"), [], {
      execArgv: ["--import", createRequire(import.meta.url).resolve("tsx")], detached: true,
      stdio: ["ignore", "ignore", "ignore", "ipc"],
    });
    exited = once(child, "exit");
    target = z.object({ kind: z.literal("opened"), recoveryFile: z.string(), clubId: z.uuid(), schema: z.string().regex(/^site_coordination_[a-f0-9]{32}$/) }).strict().parse(await message("opened"));
    await expect(recoverCoordinationProof(target.recoveryFile)).rejects.toThrow("Cannot recover a live proof owner");
    const populated = message("populated");
    child.send({ action: "populate" });
    expect(await populated).toEqual({ kind: "populated" });
    const persisted = JSON.parse(await readFile(target.recoveryFile, "utf8"));
    expect(persisted).toMatchObject({ version: 2, ownerPid: child.pid, baseline: { scope: "academy" } });
    expect((await db.query("select obj_description(oid,'pg_namespace') as owner from pg_namespace where nspname=$1", [target.schema])).rows).toEqual([{ owner: `onzio-academy-proof:${target.clubId}` }]);
    await db.query("begin");
    await db.query("lock table onzio.presentation_documents in access share mode");
    const failed = message("cleanup-failed");
    child.send({ action: "close" });
    expect(await failed).toEqual({ kind: "cleanup-failed", code: "57014" });
    expect(await exited).toEqual([0, null]);
    await db.query("rollback");
    await db.query(`comment on schema ${target.schema} is 'onzio-academy-proof:${randomUUID()}'`);
    wrongOwner = true;
    await expect(recoverCoordinationProof(target.recoveryFile)).rejects.toThrow("Recovery schema does not belong to its club");
    expect((await db.query("select count(*)::int as n from onzio.clubs where id=$1", [target.clubId])).rows[0].n).toBe(1);
    await db.query(`comment on schema ${target.schema} is 'onzio-academy-proof:${target.clubId}'`);
    wrongOwner = false;
    await db.query("begin");
    await db.query(`insert into onzio.clubs(id,slug,name,kind,lifecycle,public_access,tier,primary_color,secondary_color,store_enabled)
      select $1,$2,'Recovery peer','test','active','live',tier,primary_color,secondary_color,store_enabled from onzio.clubs where id=$3`,
      [peerId, `recovery-peer-${peerId}`, target.clubId]);
    await db.query("insert into onzio.club_members(club_id,user_id,role,status) values($1,$2,'owner','active')", [peerId, USER_IDS.ownerAal2]);
    await db.query("commit");
    peerCreated = true;
    await expect(recoverCoordinationProof(target.recoveryFile)).rejects.toThrow("Unrelated club inventory changed during full-site proof");
    expect((await db.query("select count(*)::int as n from onzio.clubs where id=$1", [target.clubId])).rows[0].n).toBe(1);
    expect((await db.query("select count(*)::int as n from onzio.clubs where id=$1", [peerId])).rows[0].n).toBe(1);
    await removePeer();
    await db.query(`create table ${control}.changed_after_baseline(id integer)`);
    changedControl = true;
    await expect(recoverCoordinationProof(target.recoveryFile)).rejects.toThrow("Application schema changed during full-site proof");
    expect((await db.query("select count(*)::int as n from onzio.clubs where id=$1", [target.clubId])).rows[0].n).toBe(1);
    expect((await db.query("select count(*)::int as n from pg_namespace where nspname=$1", [target.schema])).rows[0].n).toBe(1);
    await db.query(`drop table ${control}.changed_after_baseline`);
    changedControl = false;
    const recovered = await promisify(execFile)(process.execPath, ["--import", createRequire(import.meta.url).resolve("tsx"), resolve("scripts/recover-pilot-site-coordination.ts"), "--recovery", target.recoveryFile], {
      env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: tmpdir(), TMPDIR: tmpdir(), LANG: "en_US.UTF-8", CI: "1", NODE_ENV: "test", SUPABASE_LOCAL: "1", SUPABASE_TEST_URL: "http://127.0.0.1:54321" },
      timeout: 30_000, killSignal: "SIGKILL",
    });
    expect(JSON.parse(recovered.stdout)).toEqual({ verdict: "VERIFIED-CLEAN", recoveryFile: target.recoveryFile });
    expect(JSON.parse(await readFile(target.recoveryFile, "utf8")).stage).toBe("verified-clean");
    expect((await stat(target.recoveryFile)).mode & 0o777).toBe(0o600);
    const committed = JSON.parse(await readFile(target.recoveryFile, "utf8"));
    await writeFile(target.recoveryFile, JSON.stringify({ ...committed, stage: "cleaning" }), { mode: 0o600 });
    await recoverCoordinationProof(target.recoveryFile);
    await db.query(`create table ${control}.changed_after_baseline(id integer)`);
    changedControl = true;
    await expect(recoverCoordinationProof(target.recoveryFile)).rejects.toThrow("Application schema changed during full-site proof");
    await db.query(`drop table ${control}.changed_after_baseline`);
    changedControl = false;
    await recoverCoordinationProof(target.recoveryFile);
    expect((await db.query("select count(*)::int as n from onzio.clubs where id=$1", [target.clubId])).rows[0].n).toBe(0);
    expect((await db.query("select count(*)::int as n from pg_namespace where nspname=$1", [target.schema])).rows[0].n).toBe(0);
    expect((await db.query("select tgenabled from pg_trigger where tgrelid='onzio.presentation_documents'::regclass and tgname='presentation_documents_immutable'")).rows).toEqual([{ tgenabled: "O" }]);
    fixtureVerifiedClean = true;
    await db.query(`drop schema ${control}`);
    controlCreated = false;
    expect(await academySchemaFingerprint(db, target.schema)).toBe(schemaBefore);
  } catch (error) { failures.push(error); }
  try {
    await db.query("rollback");
    if (child && exited && child.exitCode === null && child.signalCode === null) {
      try { if (child.pid) process.kill(-child.pid, "SIGTERM"); } catch (error) {
        if (!(typeof error === "object" && error !== null && "code" in error && error.code === "ESRCH")) throw error;
      }
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const stopped = await Promise.race([exited.then(() => true), new Promise<false>(resolve => { timer = setTimeout(() => resolve(false), 3_000); })]);
        if (!stopped && child.pid) {
          process.kill(-child.pid, "SIGKILL");
          await exited;
        }
      } finally { if (timer) clearTimeout(timer); }
    }
    if (wrongOwner && target) await db.query(`comment on schema ${target.schema} is 'onzio-academy-proof:${target.clubId}'`);
    if (changedControl) await db.query(`drop table ${control}.changed_after_baseline`);
    if (peerCreated) await removePeer();
    if (target && !fixtureVerifiedClean) await recoverCoordinationProof(target.recoveryFile);
    if (target) await discardVerifiedCleanJournal(target.recoveryFile);
    if (controlCreated) await db.query(`drop schema ${control}`);
  } catch (error) { failures.push(error); }
  try { await db.end(); } catch (error) { failures.push(error); }
  if (failures.length === 1) throw failures[0];
  if (failures.length > 1) throw new AggregateError(failures, "Recovery regression and cleanup both failed");
}, 90_000);


it("closes live connections after a journal failure and retries from the unchanged baseline", async () => {
  const proof = await openCoordinationProof();
  const service = await proof.connection();
  const failures: unknown[] = [];
  try {
    await chmod(dirname(proof.recoveryFile), 0o500);
    await expect(proof.close()).rejects.toThrow();
    await expect(proof.db.query("select 1")).rejects.toThrow();
    await expect(service.query("select 1")).rejects.toThrow();
  } catch (error) { failures.push(error); }
  try {
    await chmod(dirname(proof.recoveryFile), 0o700);
    await proof.close();
    expect(JSON.parse(await readFile(proof.recoveryFile, "utf8")).stage).toBe("verified-clean");
    await discardVerifiedCleanJournal(proof.recoveryFile);
  } catch (error) { failures.push(error); }
  if (failures.length === 1) throw failures[0];
  if (failures.length > 1) throw new AggregateError(failures, "Journal-failure regression and cleanup both failed");
}, 30_000);

const localDatabase = { host: "127.0.0.1", port: 54322, user: "postgres", password: "postgres", database: "postgres" };
const childOpened = z.object({ kind: z.literal("opened"), recoveryFile: z.string(), clubId: z.uuid(), schema: z.string().regex(/^site_coordination_[a-f0-9]{32}$/) }).strict();
type ChildProof = z.infer<typeof childOpened>;

// Runs the same owner fixture as the cleanup-failure test, so a test can kill a real proof owner at a chosen stage.
function startProofChild() {
  const child = fork(resolve("tests/fixtures/site-coordination/recovery-child.ts"), [], {
    execArgv: ["--import", createRequire(import.meta.url).resolve("tsx")], detached: true,
    stdio: ["ignore", "ignore", "ignore", "ipc"],
  });
  const exited = once(child, "exit");
  // Messages are queued from the start, so one sent before a test starts waiting is not lost.
  const queued: unknown[] = [];
  const waiting: ((value: unknown) => void)[] = [];
  child.on("message", value => { const next = waiting.shift(); if (next) next(value); else queued.push(value); });
  const nextMessage = () => queued.length ? Promise.resolve(queued.shift()) : new Promise<unknown>(resolve => { waiting.push(resolve); });
  async function receive(phase: string) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        nextMessage(),
        exited.then(() => { throw new Error(`Proof child exited before its ${phase} message`); }),
        new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`Proof child ${phase} message timed out`)), 30_000); }),
      ]);
    } finally { if (timer) clearTimeout(timer); }
  }
  return {
    child, exited,
    async open() { return childOpened.parse(await receive("opened")); },
    async populate() {
      const populated = receive("populated");
      child.send({ action: "populate" });
      expect(await populated).toEqual({ kind: "populated" });
    },
    async kill() {
      if (child.exitCode !== null || child.signalCode !== null || !child.pid) return;
      try { process.kill(-child.pid, "SIGKILL"); } catch (error) {
        if (!(typeof error === "object" && error !== null && "code" in error && error.code === "ESRCH")) throw error;
      }
      await exited;
    },
  };
}

async function deadPid() {
  const child = spawn(process.execPath, ["-e", ""], { stdio: "ignore" });
  await once(child, "exit");
  return z.number().int().positive().parse(child.pid);
}

async function journalStage(file: string) {
  return z.object({ stage: z.string(), ownerPid: z.number() }).passthrough().parse(JSON.parse(await readFile(file, "utf8")));
}

async function expectProofGone(db: Client, target: ChildProof) {
  expect((await db.query("select count(*)::int as n from onzio.clubs where id=$1", [target.clubId])).rows[0].n).toBe(0);
  expect((await db.query("select count(*)::int as n from pg_namespace where nspname=$1", [target.schema])).rows[0].n).toBe(0);
  for (const table of ["club_domains", "club_members", "presentation_documents", "presentation_state"]) {
    expect((await db.query(`select count(*)::int as n from onzio.${table} where club_id=$1`, [target.clubId])).rows[0].n).toBe(0);
  }
}

async function databaseState(db: Client, proofSchema: string) {
  const clubs = z.array(z.object({ id: z.uuid() })).parse((await db.query("select id from onzio.clubs order by id")).rows).map(row => row.id);
  return {
    clubs,
    tenants: await academyTenantFingerprint(db, clubs, true),
    schema: await academySchemaFingerprint(db, proofSchema),
    proofSchema: (await db.query("select count(*)::int as n from pg_namespace where nspname=$1", [proofSchema])).rows[0].n,
    trigger: (await db.query("select tgenabled from pg_trigger where tgrelid='onzio.presentation_documents'::regclass and tgname='presentation_documents_immutable'")).rows,
  };
}

function settle(failures: unknown[], label: string) {
  if (failures.length === 1) throw failures[0];
  if (failures.length > 1) throw new AggregateError(failures, label);
}

it("finishes a proof club whose owner died while cleaning, then a second recovery is a verified-clean no-op", async () => {
  const db = new Client(localDatabase);
  await db.connect();
  // Separate connection: pg_stat_activity is snapshotted per transaction, so polling it on `db` inside its open transaction would never change.
  const observer = new Client(localDatabase);
  await observer.connect();
  const owner = startProofChild();
  const failures: unknown[] = [];
  let target: ChildProof | undefined;
  let recovered = false;
  try {
    await db.query("set statement_timeout='8s'");
    target = await owner.open();
    const tenant = coordinationProofTenant(target.clubId);
    expect((await db.query("select kind,slug from onzio.clubs where id=$1", [target.clubId])).rows).toEqual([{ kind: "test", slug: tenant.slug }]);
    expect((await db.query("select hostname from onzio.club_domains where club_id=$1", [target.clubId])).rows).toEqual([{ hostname: tenant.hostname }]);
    await owner.populate();
    await db.query("begin");
    await db.query("lock table onzio.presentation_documents in access share mode");
    owner.child.send({ action: "close" });
    // The owner is blocked inside its offline cleanup, after recording the cleaning stage.
    await expect.poll(async () => (await observer.query(`select count(*)::int as n from pg_stat_activity
      where pid<>pg_backend_pid() and wait_event_type='Lock' and query like 'lock table onzio.presentation_documents%'`)).rows[0].n, { timeout: 15_000, interval: 20 }).toBe(1);
    expect((await journalStage(target.recoveryFile)).stage).toBe("cleaning");
    await owner.kill();
    expect(await owner.exited).toEqual([null, "SIGKILL"]);
    await db.query("rollback");
    expect(await journalStage(target.recoveryFile)).toMatchObject({ stage: "cleaning", ownerPid: owner.child.pid });
    expect((await db.query("select count(*)::int as n from onzio.clubs where id=$1", [target.clubId])).rows[0].n).toBe(1);
    await recoverCoordinationProof(target.recoveryFile);
    expect((await journalStage(target.recoveryFile)).stage).toBe("verified-clean");
    expect((await stat(target.recoveryFile)).mode & 0o777).toBe(0o600);
    await expectProofGone(db, target);
    const before = await databaseState(db, target.schema);
    await recoverCoordinationProof(target.recoveryFile);
    expect((await journalStage(target.recoveryFile)).stage).toBe("verified-clean");
    expect(await databaseState(db, target.schema)).toEqual(before);
    recovered = true;
  } catch (error) { failures.push(error); }
  try {
    await db.query("rollback");
    await owner.kill();
    if (target && !recovered) await recoverCoordinationProof(target.recoveryFile);
    if (target) await discardVerifiedCleanJournal(target.recoveryFile);
  } catch (error) { failures.push(error); }
  try { await db.end(); } catch (error) { failures.push(error); }
  try { await observer.end(); } catch (error) { failures.push(error); }
  settle(failures,"Cleaning-stage recovery regression and cleanup both failed");
}, 90_000);

it.each(["seeded Alpha club", "test club whose slug is derived from another club ID"] as const)("refuses to recover a %s and leaves its rows unchanged", async kind => {
  const db = new Client(localDatabase);
  await db.connect();
  const failures: unknown[] = [];
  const peerId = randomUUID();
  const schema = `site_coordination_${randomUUID().replaceAll("-", "")}`;
  const clubId = kind === "seeded Alpha club" ? CLUB_IDS.alpha : peerId;
  let peerCreated = false;
  let journalDirectory: string | undefined;
  try {
    await db.query("set statement_timeout='8s'");
    if (clubId === peerId) {
      // Everything matches a proof club except the slug and hostname, which belong to a different club ID.
      const imposter = coordinationProofTenant(randomUUID());
      await db.query("begin");
      try {
        await db.query(`insert into onzio.clubs(id,slug,name,kind,lifecycle,public_access,tier,primary_color,secondary_color,store_enabled)
          select $1,$2,'Recovery imposter','test','active','live',tier,primary_color,secondary_color,store_enabled from onzio.clubs where id=$3`,
        [peerId, imposter.slug, CLUB_IDS.alpha]);
        await db.query("insert into onzio.club_members(club_id,user_id,role,status) values($1,$2,'owner','active')", [peerId, USER_IDS.ownerAal2]);
        await db.query(`insert into onzio.club_domains(club_id,hostname,is_primary,verified_at,environment,active)
          values($1,$2,true,now(),'production',true)`, [peerId, imposter.hostname]);
        await db.query(`create schema ${schema}`);
        await db.query(`comment on schema ${schema} is 'onzio-academy-proof:${peerId}'`);
        await db.query("commit");
        peerCreated = true;
      } catch (error) { await db.query("rollback"); throw error; }
    }
    const owned = async () => ({
      tenant: await academyTenantFingerprint(db, [clubId], true),
      schema: (await db.query("select obj_description(oid,'pg_namespace') as owner from pg_namespace where nspname=$1", [schema])).rows,
    });
    const before = await owned();
    journalDirectory = await realpath(await mkdtemp(join(tmpdir(), "onzio-academy-proof-")));
    const recoveryFile = join(journalDirectory, "recovery.json");
    await writeFile(recoveryFile, JSON.stringify({
      version: 2, ownerPid: await deadPid(), clubId, schema, documents: { a: randomUUID(), b: randomUUID(), legacy: randomUUID() }, stage: "cleanup-failed",
      // Deliberately not the real baseline: even a broken ownership check could not commit a deletion.
      baseline: { scope: "base", protectedSha256: "0".repeat(64), immutableTrigger: "O" },
    }), { mode: 0o600 });
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      await expect(recoverCoordinationProof(recoveryFile)).rejects.toThrow("Recovery target is not its disposable club");
      const messages = errorSpy.mock.calls.map(call => String(call[0]));
      expect(messages).toEqual([expect.stringContaining(`club ${clubId} is not a proof club and must not be removed`)]);
    } finally { errorSpy.mockRestore(); }
    expect(await owned()).toEqual(before);
    expect((await journalStage(recoveryFile)).stage).toBe("cleanup-failed");
  } catch (error) { failures.push(error); }
  try {
    if (peerCreated) {
      await db.query("begin");
      try {
        await db.query(`drop schema ${schema}`);
        for (const table of ["club_domains", "club_members", "audit_events"]) await db.query(`delete from onzio.${table} where club_id=$1`, [peerId]);
        await db.query("delete from onzio.clubs where id=$1", [peerId]);
        await db.query("commit");
      } catch (error) { await db.query("rollback"); throw error; }
    }
    if (journalDirectory) await rm(journalDirectory, { recursive: true, force: true });
  } catch (error) { failures.push(error); }
  try { await db.end(); } catch (error) { failures.push(error); }
  settle(failures,"Non-proof recovery regression and cleanup both failed");
}, 30_000);

it("runs a complete full-site proof beside a proof club a crashed run left behind, then recovers the leftover", async () => {
  const db = new Client(localDatabase);
  await db.connect();
  const leftover = startProofChild();
  const failures: unknown[] = [];
  let target: ChildProof | undefined;
  let recovered = false;
  try {
    await db.query("set statement_timeout='8s'");
    target = await leftover.open();
    await leftover.populate();
    await leftover.kill();
    expect(await leftover.exited).toEqual([null, "SIGKILL"]);
    expect(await journalStage(target.recoveryFile)).toMatchObject({ stage: "populated", ownerPid: leftover.child.pid });
    expect((await db.query("select kind,slug from onzio.clubs where id=$1", [target.clubId])).rows).toEqual([{ kind: "test", slug: coordinationProofTenant(target.clubId).slug }]);
    // The Academy baseline records the club inventory when it is populated, so the leftover is
    // recovered only after the second proof has closed.
    await runFullSiteProof();
    expect((await db.query("select count(*)::int as n from onzio.clubs where id=$1", [target.clubId])).rows[0].n).toBe(1);
    await recoverCoordinationProof(target.recoveryFile);
    expect((await journalStage(target.recoveryFile)).stage).toBe("verified-clean");
    await expectProofGone(db, target);
    recovered = true;
  } catch (error) { failures.push(error); }
  try {
    await leftover.kill();
    if (target && !recovered) await recoverCoordinationProof(target.recoveryFile);
    if (target) await discardVerifiedCleanJournal(target.recoveryFile);
  } catch (error) { failures.push(error); }
  try { await db.end(); } catch (error) { failures.push(error); }
  settle(failures,"Leftover-club regression and cleanup both failed");
}, 120_000);
