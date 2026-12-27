import "fake-indexeddb/auto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import pg from "pg";
import { migrate, ready } from "../services/api/db.js";

async function memoryPool(t) {
  const db = new PGlite();
  t.after(() => db.close());
  const query = (sql, args) =>
    args ? db.query(sql, args) : db.exec(sql).then((results) => results.at(-1));
  return {
    query,
    async connect() {
      return { query, release() {} };
    },
  };
}

// The workflow creates a throwaway PostgreSQL container. Never touch the
// database used concurrently by the API tests or use a deployment URL.
async function ciPool(t, transfer = false) {
  const password = process.env.POSTGRES_PASSWORD;
  assert.ok(/^[a-f0-9]{64}$/.test(password));
  assert.ok(
    process.env.CI_DATABASE_URL ===
      `postgres://postgres:${password}@127.0.0.1:55432/gyert_ci`,
  );
  const options = {
    user: "postgres",
    host: "127.0.0.1",
    port: 55432,
    password,
    connectionTimeoutMillis: 5000,
  };
  const admin = new pg.Client({ ...options, database: "postgres" });
  await admin.connect();
  try {
    await admin.query(
      transfer
        ? "CREATE DATABASE gyert_ci_transfer TEMPLATE template0"
        : "CREATE DATABASE gyert_ci_snapshot TEMPLATE template0",
    );
  } finally {
    await admin.end();
  }
  const pool = new pg.Pool({
    ...options,
    database: transfer ? "gyert_ci_transfer" : "gyert_ci_snapshot",
  });
  t.after(() => pool.end());
  return pool;
}

async function prepareLegacy(pool) {
  await pool.query(
    "CREATE TABLE public.gyert_schema(version text PRIMARY KEY, checksum text NOT NULL)",
  );
  for (const file of ["001_alpha.sql", "002_private.sql"]) {
    const sql = await readFile(
      new URL("../db/migrations/" + file, import.meta.url),
      "utf8",
    );
    await pool.query(sql);
    await pool.query("INSERT INTO public.gyert_schema VALUES ($1,$2)", [
      file,
      createHash("sha256").update(sql).digest("hex"),
    ]);
  }
  await pool.query(`
    CREATE TABLE public.unrelated_fixture (note text);
    CREATE SCHEMA other_fixture;
    CREATE TABLE other_fixture.users (note text);
    INSERT INTO public.users (username) VALUES ('first1'),('second2');
    INSERT INTO public.identities SELECT id, 'test-hash' FROM public.users;
    INSERT INTO public.dialogs (lo,hi,last_seq)
      SELECT a.id,b.id,1 FROM public.users a JOIN public.users b ON a.id < b.id;
    INSERT INTO public.messages(dialog_id,seq,sender_id,client_message_id,format,body)
      SELECT id,1,lo,gen_random_uuid(),'test-text-v1','test message' FROM public.dialogs;
    INSERT INTO public.read_cursors SELECT hi,id,1 FROM public.dialogs;
    INSERT INTO public.invites(digest,expires_at) VALUES ('test-digest', now());
  `);
}

const snapshotExists = async (pool) =>
  (
    await pool.query(
      "SELECT to_regnamespace('gyert_before_003') IS NOT NULL AS present",
    )
  ).rows[0].present;

// Simulate a copy defect inside the same transaction. The wrapper is confined
// to this test connection. No hook or alternate migration path in the service.
function afterCopy(pool, fault) {
  return {
    async connect() {
      const c = await pool.connect();
      return {
        release: () => c.release(),
        async query(sql, args) {
          const res = await c.query(sql, args);
          if (
            sql.startsWith(
              "REVOKE ALL ON ALL TABLES IN SCHEMA gyert_before_003",
            )
          )
            await c.query(fault);
          return res;
        },
      };
    },
  };
}

async function upgrade(pool) {
  await prepareLegacy(pool);
  assert.equal(await ready(pool), false);
  for (const fault of [
    "DELETE FROM gyert_before_003.messages",
    "INSERT INTO gyert_before_003.invites TABLE public.invites",
  ]) {
    await assert.rejects(
      migrate(afterCopy(pool, fault)),
      /database snapshot mismatch/,
    );
    assert.equal(await snapshotExists(pool), false);
    assert.equal(
      (await pool.query("SELECT count(*)::int AS n FROM public.gyert_schema"))
        .rows[0].n,
      2,
    );
  }

  // A conflict during 004 must undo the verified copy, 003 and the version
  // records together. The original conversation must still be readable.
  await assert.rejects(
    migrate(afterCopy(pool, "CREATE TABLE public.attachments (collision int)")),
    { code: "42P07" },
  );
  assert.equal(await snapshotExists(pool), false);
  assert.equal(
    (await pool.query("SELECT to_regclass('public.profiles') AS profiles"))
      .rows[0].profiles,
    null,
  );
  assert.equal(
    (await pool.query("SELECT body FROM public.messages")).rows[0].body,
    "test message",
  );

  await migrate(pool);
  assert.equal(await ready(pool), true);
  assert.equal(await snapshotExists(pool), true);
  const { rows } = await pool.query(`
    SELECT relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='gyert_before_003' AND c.relkind='r' ORDER BY relname`);
  assert.deepEqual(
    rows.map((row) => row.relname),
    [
      "blocks",
      "dialogs",
      "gyert_schema",
      "identities",
      "invites",
      "messages",
      "public_keys",
      "read_cursors",
      "reports",
      "sessions",
      "users",
    ],
  );
  const acl = await pool.query(`
    SELECT 1 FROM pg_namespace n, aclexplode(n.nspacl) a
      WHERE n.nspname='gyert_before_003' AND a.grantee=0
    UNION ALL SELECT 1 FROM pg_class c, aclexplode(c.relacl) a
      WHERE c.relnamespace='gyert_before_003'::regnamespace AND a.grantee=0`);
  assert.equal(acl.rows.length, 0);
  assert.equal(
    (await pool.query("SELECT body FROM gyert_before_003.messages")).rows[0]
      .body,
    "test message",
  );
  assert.equal(
    (
      await pool.query(
        "SELECT count(*)::int AS n FROM gyert_before_003.gyert_schema",
      )
    ).rows[0].n,
    2,
  );
  // Rebuild the old constraints and member view in an isolated test schema.
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    await c.query("CREATE SCHEMA restore_test");
    await c.query("SET LOCAL search_path TO restore_test,pg_temp");
    await c.query(
      "CREATE TABLE gyert_schema(version text PRIMARY KEY, checksum text NOT NULL)",
    );
    for (const file of ["001_alpha.sql", "002_private.sql"]) {
      await c.query(
        await readFile(
          new URL("../db/migrations/" + file, import.meta.url),
          "utf8",
        ),
      );
    }
    for (const table of [
      "gyert_schema",
      "users",
      "identities",
      "invites",
      "sessions",
      "dialogs",
      "messages",
      "read_cursors",
      "public_keys",
      "blocks",
      "reports",
    ]) {
      await c.query(
        `INSERT INTO restore_test.${table} TABLE gyert_before_003.${table}`,
      );
      const check = await c.query(
        `SELECT EXISTS(TABLE gyert_before_003.${table} EXCEPT ALL TABLE restore_test.${table}) AS missing`,
      );
      assert.equal(check.rows[0].missing, false);
    }
    const restored = await c.query(
      "SELECT body FROM members JOIN messages USING(dialog_id) JOIN read_cursors USING(dialog_id,user_id,seq) JOIN identities USING(user_id) WHERE sender_id=peer_id",
    );
    assert.deepEqual(restored.rows, [{ body: "test message" }]);
  } finally {
    await c.query("ROLLBACK");
    c.release();
  }
  await pool.query("UPDATE public.messages SET body='later'");
  await migrate(pool);
  assert.equal(
    (await pool.query("SELECT body FROM gyert_before_003.messages")).rows[0]
      .body,
    "test message",
  );
  assert.equal(
    (await pool.query("SELECT body FROM public.messages")).rows[0].body,
    "later",
  );
}

test("fresh PGlite migration creates no copy", async (t) => {
  const pool = await memoryPool(t);
  await migrate(pool);
  assert.equal(await ready(pool), true);
  assert.equal(await snapshotExists(pool), false);
});

test("PGlite snapshots only prior Gyert data, verifies both directions and rolls back mismatches", async (t) => {
  await upgrade(await memoryPool(t));
});

if (process.env.GITHUB_ACTIONS === "true" && process.env.CI_DATABASE_URL) {
  test("PostgreSQL snapshots only prior Gyert data and rolls back copy mismatches", async (t) => {
    await upgrade(await ciPool(t));
  });
}

test("number transfer pins identities, rolls back failures and preserves historical links", async (t) => {
  const { transferNumber } = await import("../services/api/transfer.js");
  const pool =
    process.env.GITHUB_ACTIONS === "true" && process.env.CI_DATABASE_URL
      ? await ciPool(t, true)
      : await memoryPool(t);
  await migrate(pool);
  await pool.query(
    "INSERT INTO users(username) SELECT 'owner'||g FROM generate_series(1,26) g; INSERT INTO users(username) VALUES('dev'); INSERT INTO identities SELECT id,'example' FROM users",
  );
  const ids = (
    await pool.query("SELECT user_id FROM account_numbers ORDER BY number")
  ).rows.map((r) => r.user_id);
  const pins = ids[0] + ":" + ids[26];
  await assert.rejects(
    transferNumber(pool, ids[1] + ":" + ids[26]),
    /mismatch/,
  );
  await pool.query("INSERT INTO account_number_aliases VALUES(27,$1)", [
    ids[26],
  ]);
  await assert.rejects(transferNumber(pool, pins), /duplicate key/);
  assert.equal((await pool.query("SELECT * FROM identities")).rows.length, 27);
  await pool.query("DELETE FROM account_number_aliases");
  await transferNumber(pool, pins);
  await transferNumber(pool, pins);
  assert.equal((await pool.query("SELECT * FROM identities")).rows.length, 26);
  assert.equal(
    (await pool.query("SELECT user_id FROM account_numbers WHERE number=1"))
      .rows[0].user_id,
    ids[26],
  );
  assert.equal(
    (
      await pool.query(
        "SELECT user_id FROM account_number_aliases WHERE number=27",
      )
    ).rows[0].user_id,
    ids[26],
  );
  assert.equal(
    (await pool.query("SELECT user_id FROM gyert_number_backup.identities"))
      .rows[0].user_id,
    ids[0],
  );

  const { cleanAlpha } = await import("../services/api/alphaCleanup.js");
  await assert.rejects(
    cleanAlpha(pool, ids[2], "infinity"),
    /Founder mismatch/,
  );
  await pool.query(
    "INSERT INTO dialogs(lo,hi) SELECT least($1::uuid,$2::uuid),greatest($1::uuid,$2::uuid)",
    [ids[26], ids[2]],
  );
  await pool.query(
    "INSERT INTO assistant_history(owner,armor) VALUES($1,repeat('x',220))",
    [ids[26]],
  );
  await assert.rejects(
    cleanAlpha(pool, ids[26], "-infinity"),
    /Registrations changed/,
  );
  await pool.query(
    "CREATE TABLE prevent_cleanup(id uuid REFERENCES identities); INSERT INTO prevent_cleanup SELECT user_id FROM identities",
  );
  await assert.rejects(cleanAlpha(pool, null, "infinity"), /foreign key/);
  assert.equal((await pool.query("SELECT * FROM dialogs")).rows.length, 1);
  await pool.query("DROP TABLE prevent_cleanup");
  assert.equal(await cleanAlpha(pool, null, "infinity"), true);
  assert.deepEqual((await pool.query("SELECT user_id FROM identities")).rows, [
    { user_id: ids[26] },
  ]);
  assert.equal(
    (await pool.query("SELECT * FROM gyert_alpha_restore.identities")).rows
      .length,
    26,
  );
  assert.equal(
    (await pool.query("SELECT * FROM gyert_alpha_restore.dialogs")).rows.length,
    1,
  );
  await pool.query(
    "WITH newuser AS (INSERT INTO users(username) VALUES('later') RETURNING id) INSERT INTO identities SELECT id,'example' FROM newuser",
  );
  assert.equal(await cleanAlpha(pool, null, "infinity"), false);
  const argon = await import("argon2");
  const pair = {
    email: "reserved@example.invalid",
    hash: await argon.hash("synthetic-passphrase-2"),
  };
  assert.equal(await cleanAlpha(pool, null, "infinity", pair), true);
  assert.equal(await cleanAlpha(pool, null, "infinity", pair), false);
  assert.equal(
    (await pool.query("SELECT * FROM pending_email")).rows.length,
    1,
  );
  assert.equal(
    (
      await pool.query(
        "SELECT username FROM users u JOIN account_numbers n ON u.id=n.user_id WHERE n.number=2",
      )
    ).rows[0].username,
    "nik",
  );
  assert.equal((await pool.query("SELECT * FROM identities")).rows.length, 2);

  const { createApp } = await import("../services/api/app.js");
  const origin = "https://alpha.invalid";
  const email = "reserved@example.invalid";
  let code;
  const app = await createApp(
    pool,
    {
      APP_ORIGIN: origin,
      INVITE_ONLY: "false",
      SESSION_SECRET: "s".repeat(40),
      OWNER_SECRET: "o".repeat(40),
      GYERT_NIK_EMAIL: email,
      GYERT_MAIL_FROM: "test@example.invalid",
      GYERT_RESEND_KEY: "fixture",
    },
    async (_, opt) => {
      code = JSON.parse(opt.body).text.match(/\d{6}/)[0];
      return { ok: true };
    },
  );
  try {
    const post = (path, payload) =>
      app.inject({
        method: "POST",
        url: "/api/v1/auth/" + path,
        headers: { host: "alpha.invalid", origin, "x-gyert": "1" },
        payload,
      });
    const body = {
      username: "nik",
      acceptTerms: true,
      password: "synthetic-passphrase-2",
    };
    assert.equal((await post("register", body)).statusCode, 400);
    const login = await post("login", {
      username: "nik",
      password: body.password,
    });
    assert.equal(login.statusCode, 200);
    assert.equal((await post("code", { email })).statusCode, 200);
    const result = await app.inject({
      method: "POST",
      url: "/api/v1/account/email",
      headers: {
        host: "alpha.invalid",
        origin,
        "x-gyert": "1",
        cookie: login.headers["set-cookie"].split(";")[0],
      },
      payload: { email, code },
    });
    const { identity, syncSalt, deriveSync, syncEnvelope, forget, restore } =
      await import("../apps/client/vault.js");
    const id = login.json().id;
    let cookie = login.headers["set-cookie"].split(";")[0];
    const request = async (path, payload, status = 200) => {
      const response = await app.inject({
        method: payload ? "POST" : "GET",
        url: "/api/v1/" + path,
        headers: { host: "alpha.invalid", origin, "x-gyert": "1", cookie },
        payload,
      });
      assert.equal(response.statusCode, status, path);
      return response.json();
    };
    const salt = syncSalt();
    const keys = await deriveSync(body.password, salt);
    const first = await identity(id, request, async (fresh) => {
      const data = {
        publicKey: fresh.pub.armor(),
        password: body.password,
        salt,
        credential: keys.credential,
        armor: await syncEnvelope(fresh, keys.wrap),
      };
      await request("key/sync", { ...data, armor: "invalid" }, 400);
      assert.equal((await request("key")).armor, null);
      await request("key/sync", data);
    });
    await forget(id);
    const method = await post("method", { username: "nik" });
    const second = await deriveSync(body.password, method.json().salt);
    const newLogin = await post("login", {
      username: "nik",
      password: second.credential,
    });
    assert.equal(newLogin.statusCode, 200);
    cookie = newLogin.headers["set-cookie"].split(";")[0];
    const copy = await request("key/sync");
    await restore(id, request, copy.armor, second.wrap);
    assert.equal(
      (await identity(id, request)).pub.getFingerprint(),
      first.pub.getFingerprint(),
    );
    assert.equal(result.statusCode, 200);
    assert.equal(
      (await pool.query("SELECT * FROM pending_email")).rows.length,
      0,
    );
    assert.equal(
      (
        await pool.query(
          "SELECT address FROM verified_email JOIN account_numbers USING(user_id) WHERE number=2",
        )
      ).rows[0].address,
      email,
    );
  } finally {
    await app.close();
  }
});
