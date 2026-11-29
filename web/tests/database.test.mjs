import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
const db = new PGlite();
await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
 create schema auth;create table auth.users(id uuid primary key);
 create schema storage;create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);`);
await db.exec(
  await readFile("../supabase/migrations/20261120_product.sql", "utf8"),
);
const person = "00000000-0000-4000-8000-000000000001";
const photo = "00000000-0000-4000-8000-000000000002";
const obs = "00000000-0000-4000-8000-000000000003";
await db.query("insert into auth.users values($1)", [person]);
await db.query(
  "insert into bc_photos values($1,$2,'private/photo','image/jpeg','{}',now())",
  [photo, person],
);
async function add(id, facility = null, type = "new") {
  await db.query(
    `insert into bc_observations(id,owner_id,photo_id,title,lat,lng,kind,report_type,note,observed_at,facility_id)
 values($1,$2,$3,'Checked facility',22.28,114.13,'bin_with_cigarette_tray',$4,'A field-checked photograph.',now(),$5)`,
    [id, person, photo, type, facility],
  );
}
await add(obs);
async function review(id, decision, checked) {
  return db.query("select bc_review($1,$2,$3,$4,$5) as id", [
    id,
    person,
    decision,
    "Reviewed independently in the field.",
    checked,
  ]);
}
test.after(() => db.close());
test("migration creates a private evidence bucket", async () => {
  assert.equal(
    (await db.query("select public from storage.buckets")).rows[0].public,
    false,
  );
});
test("privileged RPCs set an empty search path", async () => {
  const { rows } = await db.query(`
    select p.proname, p.prosecdef, p.proconfig
    from pg_catalog.pg_proc p
    join pg_catalog.pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname in ('bc_rate_limit', 'bc_review')
    order by p.proname
  `);
  assert.deepEqual(
    rows.map((row) => row.proname),
    ["bc_rate_limit", "bc_review"],
  );
  for (const { proname, prosecdef, proconfig } of rows) {
    assert.equal(prosecdef, true, proname);
    // PostgreSQL serializes the empty search path as a quoted empty list.
    assert.ok(proconfig?.includes('search_path=""'), proname);
  }
});
test("anon cannot write records, read pending observations, or run privileged RPC", async () => {
  await db.exec("set role anon");
  try {
    await assert.rejects(
      db.exec("select * from bc_observations"),
      /permission denied/,
    );
    await assert.rejects(
      db.exec("insert into bc_facilities(title) values('invalid')"),
      /permission denied/,
    );
    await assert.rejects(
      db.query("select bc_rate_limit('forged',100,now())"),
      /permission denied/,
    );
    await assert.rejects(review(obs, "approved", true), /permission denied/);
    assert.equal(
      (await db.query("select * from bc_facilities")).rows.length,
      0,
    );
  } finally {
    await db.exec("reset role");
  }
});
test("authenticated role has no direct pending or privileged access", async () => {
  await db.exec("set role authenticated");
  try {
    await assert.rejects(
      db.exec("select * from bc_photos"),
      /permission denied/,
    );
    await assert.rejects(review(obs, "approved", true), /permission denied/);
  } finally {
    await db.exec("reset role");
  }
});
let facility;
test("review rejects a null reviewer, decision, or note", async () => {
  const message = "Reviewed independently in the field.";
  for (const args of [
    [null, "rejected", message],
    [person, null, message],
    [person, "rejected", null],
  ]) {
    await assert.rejects(
      db.query("select bc_review($1,$2,$3,$4,false)", [obs, ...args]),
      /Invalid review/,
    );
  }
});
test("failed verification leaves observation pending and map empty", async () => {
  await assert.rejects(review(obs, "approved", false), /Field verification/);
  await assert.rejects(review(obs, "approved", null), /Field verification/);
  assert.equal(
    (await db.query("select state from bc_observations where id=$1", [obs]))
      .rows[0].state,
    "pending",
  );
  assert.equal((await db.query("select * from bc_facilities")).rows.length, 0);
});
test("approval publishes once and records history atomically", async () => {
  facility = (await review(obs, "approved", true)).rows[0].id;
  const rows = (
    await db.query("select * from bc_observations where id=$1", [obs])
  ).rows;
  assert.equal(rows[0].state, "approved");
  assert.equal(rows[0].facility_id, facility);
  assert.equal(rows[0].reviewer_id, person);
  await assert.rejects(review(obs, "approved", true), /Already reviewed/);
  assert.equal((await db.query("select * from bc_facilities")).rows.length, 1);
});
test("checked missing report changes status while retaining old observation", async () => {
  const missing = "00000000-0000-4000-8000-000000000004";
  await add(missing, facility, "missing");
  await review(missing, "approved", true);
  assert.equal(
    (await db.query("select status from bc_facilities where id=$1", [facility]))
      .rows[0].status,
    "unavailable",
  );
  assert.equal(
    (
      await db.query("select * from bc_observations where facility_id=$1", [
        facility,
      ])
    ).rows.length,
    2,
  );
});
test("rejection does not publish; unknown receptacle cannot be approved", async () => {
  const rejected = "00000000-0000-4000-8000-000000000005";
  await add(rejected);
  await review(rejected, "rejected", false);
  const unknown = "00000000-0000-4000-8000-000000000006";
  await add(unknown);
  await db.query(
    "update bc_observations set kind='needs_identification' where id=$1",
    [unknown],
  );
  await assert.rejects(
    review(unknown, "approved", true),
    /Identify receptacle/,
  );
  assert.equal((await db.query("select * from bc_facilities")).rows.length, 1);
});
test("an older approval records history without overwriting the facility", async () => {
  const older = "00000000-0000-4000-8000-000000000007";
  await add(older, facility, "present");
  await db.query(
    "update bc_observations set observed_at=now()-interval '1 day', note='An older field observation.' where id=$1",
    [older],
  );
  const before = (
    await db.query("select * from bc_facilities where id=$1", [facility])
  ).rows[0];
  assert.equal(before.status, "unavailable");
  await review(older, "approved", true);
  assert.deepEqual(
    (await db.query("select * from bc_facilities where id=$1", [facility]))
      .rows[0],
    before,
  );
  const row = (
    await db.query("select * from bc_observations where id=$1", [older])
  ).rows[0];
  assert.equal(row.state, "approved");
  assert.equal(row.facility_id, facility);
  assert.equal(row.reviewer_id, person);
  assert.ok(row.reviewed_at);
  assert.equal(row.review_note, "Reviewed independently in the field.");
});
test("rate limit counter admits maximum requests and rejects excess", async () => {
  for (let i = 0; i < 3; i++)
    assert.equal(
      (
        await db.query(
          "select bc_rate_limit('user-hour',3,now()+interval '1 hour') as ok",
        )
      ).rows[0].ok,
      true,
    );
  assert.equal(
    (
      await db.query(
        "select bc_rate_limit('user-hour',3,now()+interval '1 hour') as ok",
      )
    ).rows[0].ok,
    false,
  );
});
test("rate limit prunes expired buckets and resets a reused key", async () => {
  await db.exec(
    `insert into bc_limits values
     ('expired', 99, now()-interval '1 hour'),
     ('unused-expired', 2, now()-interval '1 hour'),
     ('active', 3, now()+interval '1 hour')`,
  );
  const expiry = "2099-01-01T00:00:00.000Z";
  const hit = (maximum) =>
    db.query("select bc_rate_limit('expired',$1,$2) as ok", [maximum, expiry]);
  assert.equal((await hit(0)).rows[0].ok, false);
  assert.equal(
    (await db.query("select count from bc_limits where key='expired'")).rows[0]
      .count,
    99,
  );
  assert.equal((await hit(1)).rows[0].ok, true);
  const bucket = (
    await db.query("select count,expires_at from bc_limits where key='expired'")
  ).rows[0];
  assert.equal(bucket.count, 1);
  assert.equal(bucket.expires_at.toISOString(), expiry);
  assert.deepEqual(
    (
      await db.query(
        "select key,count from bc_limits where key in ('unused-expired','active')",
      )
    ).rows,
    [{ key: "active", count: 3 }],
  );
  assert.equal((await hit(1)).rows[0].ok, false);
});
