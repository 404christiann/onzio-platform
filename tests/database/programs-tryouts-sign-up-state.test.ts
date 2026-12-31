import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CLUB_IDS, USER_IDS } from "../fixtures/entities";
import { assertSafeTestEnvironment } from "../helpers/environment";

// ADMIN-RE-12b (20261110180000_programs_tryouts_sign_up_state.sql) and SIGNUPS P10-1
// (20261223120000_signups_programs_tryouts_link.sql): a sign-up form takes sign-ups only while a
// program or tryout using it does; a tryout closes the day after its date in club time; at most 500
// tryouts per club on every write path. Every test runs in one transaction that is rolled back.

let db: Client;
const clubId = CLUB_IDS.alpha;

async function asOwner(userId: string = USER_IDS.ownerAal2) {
  await db.query("reset role");
  const second = Number((await db.query("select floor(extract(epoch from now()))::bigint as second")).rows[0].second);
  await db.query("select set_config('request.jwt.claims',$1,true)", [JSON.stringify({
    sub: userId, role: "authenticated", aal: "aal1", amr: [{ method: "otp", timestamp: second }],
  })]);
  await db.query("set local role authenticated");
}
async function one<T = Record<string, unknown>>(text: string, values: unknown[] = []): Promise<T> {
  return (await db.query(text, values)).rows[0] as T;
}
async function rejects(action: () => Promise<unknown>, message: string) {
  await db.query("savepoint expected_failure");
  try { await expect(action()).rejects.toThrow(message); }
  finally { await db.query("rollback to savepoint expected_failure"); }
}

/** An open, free form owned by Alpha. Inserted as postgres. */
async function form(slug = `re12-${randomUUID().slice(0, 8)}`) {
  const id = randomUUID();
  await db.query("insert into onzio.forms(id,club_id,slug,title,status) values($1,$2,$3,'RE-12 form','open')", [id, clubId, slug]);
  return { id };
}
async function program(overrides: Record<string, unknown> = {}) {
  const values = { slug: `re12-${randomUUID().slice(0, 8)}`, display_title: "RE-12 camp", status: "active", ...overrides };
  const keys = Object.keys(values);
  return one<{ id: string; stamp: string; slug: string; sort_order: number }>(
    `insert into onzio.programs(club_id,${keys.join(",")}) values($1,${keys.map((_, i) => `$${i + 2}`).join(",")}) returning *, updated_at::text as stamp`,
    [clubId, ...Object.values(values)],
  );
}
async function tryout(overrides: Record<string, unknown> = {}) {
  const values = { headline: "RE-12 tryout", status: "open", ...overrides };
  const keys = Object.keys(values);
  return one<{ id: string; stamp: string; sort_order: number }>(
    `insert into onzio.tryouts(club_id,${keys.join(",")}) values($1,${keys.map((_, i) => `$${i + 2}`).join(",")}) returning *, updated_at::text as stamp`,
    [clubId, ...Object.values(values)],
  );
}
async function accepting(formId: string) {
  return (await one<{ ok: boolean }>("select onzio_private.form_accepting($1,$2) as ok", [clubId, formId])).ok;
}
async function clubToday() {
  return (await one<{ d: string }>("select onzio_private.club_today($1)::text as d", [clubId])).d;
}
async function daysFromToday(days: number) {
  return (await one<{ d: string }>("select (onzio_private.club_today($1) + $2::int)::text as d", [clubId, days])).d;
}
async function asService() {
  await db.query("reset role");
  await db.query("set local role service_role");
}
async function submit(formId: string, submissionId: string = randomUUID()) {
  await asService();
  try {
    return (await one<{ r: Record<string, unknown> }>(
      "select onzio.submit_signup($1,$2,$3,'adult','{}'::jsonb,'parent@example.test',null,$4,'[]'::jsonb) as r",
      [clubId, formId, submissionId, randomUUID().replaceAll("-", "").padEnd(64, "0")],
    )).r;
  } finally { await db.query("reset role").catch(() => undefined); }
}

beforeEach(async () => {
  assertSafeTestEnvironment();
  db = new Client({ host: "127.0.0.1", port: 54322, user: "postgres", password: "postgres", database: "postgres" });
  await db.connect();
  await db.query("begin");
});
afterEach(async () => { if (db) { await db.query("rollback"); await db.end(); } });

describe("new columns", () => {
  it("start at the values that keep today's behavior, without rewriting rows", async () => {
    const t = await tryout();
    const p = await program();
    expect(await one("select hidden,sign_up_by_contact,stays_open_after_date from onzio.tryouts where id=$1", [t.id]))
      .toEqual({ hidden: false, sign_up_by_contact: false, stays_open_after_date: false });
    expect(await one("select sign_ups_closed,sign_up_by_contact from onzio.programs where id=$1", [p.id]))
      .toEqual({ sign_ups_closed: false, sign_up_by_contact: false });
  });

  it("clears a reopen when the date changes, and keeps it when something else does", async () => {
    const t = await tryout({ event_date: "2026-03-07", stays_open_after_date: true });
    await db.query("update onzio.tryouts set location='Riverside' where id=$1", [t.id]);
    expect((await one("select stays_open_after_date as v from onzio.tryouts where id=$1", [t.id])).v).toBe(true);
    await db.query("update onzio.tryouts set event_date='2026-03-14' where id=$1", [t.id]);
    expect((await one("select stays_open_after_date as v from onzio.tryouts where id=$1", [t.id])).v).toBe(false);
  });
});

describe("club_today", () => {
  it("reads the club's own time zone and falls back to Los Angeles for one Postgres doesn't know", async () => {
    await db.query("update onzio.clubs set time_zone='America/Chicago' where id=$1", [clubId]);
    const chicago = (await one<{ d: string }>("select (now() at time zone 'America/Chicago')::date::text as d")).d;
    expect(await clubToday()).toBe(chicago);
    await db.query("update onzio.clubs set time_zone='Mars/Phobos' where id=$1", [clubId]);
    const la = (await one<{ d: string }>("select (now() at time zone 'America/Los_Angeles')::date::text as d")).d;
    expect(await clubToday()).toBe(la);
  });
});

describe("a sign-up form takes sign-ups only while something using it does", () => {
  it("leaves a form nobody uses alone", async () => {
    const f = await form();
    expect(await accepting(f.id)).toBe(true);
  });

  it("follows a program: shown takes sign-ups, hidden or closed does not", async () => {
    const f = await form();
    const p = await program({ registration_form_id: f.id });
    expect(await accepting(f.id)).toBe(true);
    await db.query("update onzio.programs set status='hidden' where id=$1", [p.id]);
    expect(await accepting(f.id)).toBe(false);
    await db.query("update onzio.programs set status='active', sign_ups_closed=true where id=$1", [p.id]);
    expect(await accepting(f.id)).toBe(false);
  });

  it("follows a tryout: open on its date, closed the day after, open again once reopened", async () => {
    const f = await form();
    const t = await tryout({ registration_form_id: f.id, event_date: await clubToday() });
    expect(await accepting(f.id)).toBe(true);
    await db.query("update onzio.tryouts set event_date=$2 where id=$1", [t.id, await daysFromToday(-1)]);
    expect(await accepting(f.id)).toBe(false);
    await db.query("update onzio.tryouts set stays_open_after_date=true where id=$1", [t.id]);
    expect(await accepting(f.id)).toBe(true);
  });

  it("refuses for a tryout its owner closed or hid, even with no date", async () => {
    const f = await form();
    const t = await tryout({ registration_form_id: f.id, status: "closed" });
    expect(await accepting(f.id)).toBe(false);
    await db.query("update onzio.tryouts set status='upcoming', hidden=true where id=$1", [t.id]);
    expect(await accepting(f.id)).toBe(false);
    await db.query("update onzio.tryouts set hidden=false where id=$1", [t.id]);
    expect(await accepting(f.id)).toBe(true);
  });

  it("takes sign-ups while any one of several users still does", async () => {
    const f = await form();
    await program({ registration_form_id: f.id, status: "hidden" });
    await tryout({ registration_form_id: f.id });
    expect(await accepting(f.id)).toBe(true);
  });

  it("refuses a submission while everything using the form is closed, and takes it again once reopened", async () => {
    const f = await form();
    const p = await program({ registration_form_id: f.id });
    const submissionId = randomUUID();
    const first = await submit(f.id, submissionId);
    expect(first).toMatchObject({ already_existed: false });

    await db.query("update onzio.programs set sign_ups_closed=true where id=$1", [p.id]);
    await rejects(() => submit(f.id), "FORM_NOT_OPEN");
    // A retry of a submission that already went through still gets its answer.
    expect(await submit(f.id, submissionId)).toMatchObject({ already_existed: true, signup_id: first.signup_id });

    await db.query("update onzio.programs set sign_ups_closed=false where id=$1", [p.id]);
    expect(await submit(f.id)).toMatchObject({ already_existed: false });
    expect((await one("select count(*)::int as n from onzio.signups where form_id=$1", [f.id])).n).toBe(2);
  });

  it("refuses a submission for a tryout whose date has passed", async () => {
    const f = await form();
    await tryout({ registration_form_id: f.id, event_date: await daysFromToday(-1) });
    await rejects(() => submit(f.id), "FORM_NOT_OPEN");
  });

  it("does not let another club's program or tryout close a form", async () => {
    const f = await form();
    const { rows } = await db.query("select onzio_private.form_accepting($1,$2) as ok", [CLUB_IDS.bravo, f.id]);
    expect(rows[0].ok).toBe(true);
    await program({ registration_form_id: f.id });
    expect(await accepting(f.id)).toBe(true);
  });

  it("is callable by the service role only", async () => {
    const f = await form();
    await asOwner();
    await rejects(() => db.query("select onzio.form_accepting($1,$2)", [clubId, f.id]), "permission denied");
    await db.query("reset role");
    await db.query("set local role service_role");
    expect((await one("select onzio.form_accepting($1,$2) as ok", [clubId, f.id])).ok).toBe(true);
  });
});

describe("at most 500 tryouts per club", () => {
  it("refuses the 501st on a direct write and still lets every existing row be saved", async () => {
    const existing = (await one<{ n: number }>("select count(*)::int as n from onzio.tryouts where club_id=$1", [clubId])).n;
    await db.query(
      "insert into onzio.tryouts(club_id,headline,sort_order) select $1,'Bulk '||g,1000+g from generate_series(1,$2) g",
      [clubId, 500 - existing],
    );
    await rejects(() => tryout({ headline: "One too many" }), "TRYOUT_LIMIT");
    await db.query(`insert into onzio.tryouts(id,club_id,headline) select id,club_id,headline||'!' from onzio.tryouts where club_id=$1
      on conflict(id) do update set headline=excluded.headline`, [clubId]);
    expect((await one("select count(*)::int as n from onzio.tryouts where club_id=$1", [clubId])).n).toBe(500);
    // Another club is counted on its own.
    await db.query("insert into onzio.tryouts(club_id,headline) values($1,'Bravo tryout')", [CLUB_IDS.bravo]);
  });
});
