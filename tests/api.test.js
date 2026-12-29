import { testStories } from "./stories.js";
import { testFeed } from "./feed.js";
import { provisionFounder } from "../services/api/founder.js";
import argon from "argon2";
import { testExpiry } from "./expiry.js";
import { testCalls } from "./calls.js";
import { testRooms } from "./rooms.js";
import { testProfiles } from "./profiles.js";
import { testAttachments } from "./attachments.js";
import "fake-indexeddb/auto";
import {
  identity,
  verifyContact,
  strictMode,
  setStrictMode,
  requireTrust,
  seal,
  unseal,
  openMessage,
  backup,
  deriveSync,
  syncSalt,
  syncEnvelope,
  restore,
  forget,
  contact,
} from "../apps/client/vault.js";
import { test } from "node:test";
import { once } from "node:events";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import pg from "pg";
import { createApp } from "../services/api/app.js";
import { migrate } from "../services/api/db.js";
import { random } from "../services/api/security.js";

async function database() {
  if (process.env.CI_DATABASE_URL) {
    const connectionString = process.env.CI_DATABASE_URL;
    assert.equal(new URL(connectionString).pathname, "/gyert_ci");
    return new pg.Pool({ connectionString });
  }
  // Embedded Postgres has one connection. Serialize leases, including BEGIN..COMMIT.
  const db = new PGlite();
  let tail = Promise.resolve();
  async function connect() {
    const previous = tail;
    let release;
    tail = new Promise((done) => {
      release = done;
    });
    await previous;
    return {
      release,
      query: (sql, args) =>
        args ? db.query(sql, args) : db.exec(sql).then((a) => a.at(-1)),
    };
  }
  return {
    connect,
    async query(...a) {
      const c = await connect();
      try {
        return await c.query(...a);
      } finally {
        c.release();
      }
    },
    end: () => db.close(),
  };
}

test("closed alpha contract", { timeout: 150000 }, async (t) => {
  const pool = await database();
  const host = "alpha.invalid",
    origin = "https://" + host;
  const env = {
    APP_ORIGIN: origin,
    SESSION_SECRET: random(),
    OWNER_SECRET: random(),
    INVITE_ONLY: "true",
    GYERT_TEST_MARKET: "1",
  };
  let delivered;
  async function proof() {
    const email = random().toLowerCase() + "@example.invalid";
    await api("auth/code", "", { email });
    return { email, code: delivered };
  }
  let app = await createApp(pool, env);
  t.after(async () => {
    for (const socket of app.websocketServer.clients) socket.terminate();
    await app.close();
    await pool.end();
  });
  await t.test(
    "Paused marketplace keeps NFT metadata but exposes no issuer, bids or wallet",
    async () => {
      const paused = await createApp(pool, {
        ...env,
        GYERT_TEST_MARKET: undefined,
      });
      try {
        for (const path of [
          "frequency",
          "frequency/testnet",
          "collection/developer",
        ]) {
          const res = await paused.inject({
            url: "/" + path,
            headers: { host },
          });
          assert.equal(res.statusCode, 302);
          assert.equal(res.headers.location, "/");
        }
        for (const path of [
          "tonconnect.js",
          "tonconnect-manifest.json",
          "api/v1/frequency/trials",
        ]) {
          assert.equal(
            (await paused.inject({ url: "/" + path, headers: { host } }))
              .statusCode,
            404,
          );
        }
        for (const path of ["plan", "trials"]) {
          assert.equal(
            (
              await paused.inject({
                method: "POST",
                url: "/api/v1/frequency/" + path,
                headers: { host, origin, "x-gyert": "1" },
                payload: {},
              })
            ).statusCode,
            404,
          );
        }
        const meta = await paused.inject({
          url: "/ton/meta/developer-001.json",
          headers: { host },
        });
        assert.equal(meta.json().name, "Developer #001");
        assert.ok(
          meta.json().external_url.endsWith("/ton/art/developer-001.png"),
        );
      } finally {
        await paused.close();
      }
    },
  );
  const base = { host, origin, "x-gyert": "1" };
  async function api(
    path,
    cookie = "",
    payload,
    status = 200,
    extra = {},
    method = payload ? "POST" : "GET",
  ) {
    const res = await app.inject({
      method,
      url: "/api/v1/" + path,
      payload,
      headers: { ...base, cookie, ...extra },
    });
    assert.equal(
      res.statusCode,
      status,
      method + " " + path + " returned " + res.statusCode,
    );
    return {
      data: res.json(),
      cookie: res.headers["set-cookie"]?.split(";")[0],
      flags: res.headers["set-cookie"]?.split(";").slice(1).join(";"),
    };
  }
  const owner = { authorization: "Bearer " + env.OWNER_SECRET };
  const invite = async () =>
    (await api("owner/invites", "", {}, 201, owner)).data;
  const password = random();
  const register = (username, code, status) =>
    api(
      "auth/register",
      "",
      { username, invite: code, password, testOnly: true },
      status,
    );
  const socket = (cookie, from = origin, path = "/api/v1/ws") =>
    app.injectWS(path, {
      socket: { remoteAddress: "192.0.2.1" },
      headers: { host, origin: from, cookie },
    });
  await t.test("01 readiness, origin and anonymous access", async () => {
    assert.equal((await app.inject("/readyz")).statusCode, 503);
    await migrate(pool);
    assert.equal((await app.inject("/readyz")).statusCode, 200);
    await api("dialogs", "", null, 401);
    await api("owner/invites", "", {}, 403);
    await api("owner/invites", "", {}, 403, {
      ...owner,
      origin: "https://other.invalid",
    });
    await api("owner/invites", "", {}, 403, { ...owner, "x-gyert": "0" });
    await api("auth/register", "", {}, 400);
    await api("me", "", null, 403, { host: "other.invalid" });
  });
  let a, b, c, first;
  await t.test(
    "02/03 single use, revoked, expired and case collision rollback",
    async () => {
      const revoked = await invite();
      await api("owner/revoke", "", { id: revoked.id }, 200, owner);
      await register("alpha1", revoked.code, 403);
      const expired = await invite();
      await pool.query("UPDATE invites SET expires_at=now() WHERE id=$1", [
        expired.id,
      ]);
      await register("alpha1", expired.code, 403);
      first = await invite();
      a = await register("Alpha1", first.code);
      assert.match(a.flags, /HttpOnly; Secure; SameSite=Strict/);
      await register("bravo2", first.code, 403);
      const second = await invite();
      await register("ALPHA1", second.code, 409);
      b = await register("bravo2", second.code);
      c = await register("third3", (await invite()).code);
      assert.notEqual(a.data.id, b.data.id);
      assert.deepEqual(
        (await api("users/lookup", b.cookie, { username: "AlphA1" })).data,
        a.data,
      );
      await api("users/lookup", b.cookie, { username: "alpha" }, 404);
      const { rows } = await pool.query("SELECT password_hash FROM identities");
      assert.match(rows[0].password_hash, /^\$argon2id\$/);
    },
  );
  await t.test(
    "Feed upload, media normalization, saved posts, comments, reports, visibility and quotas",
    async () => testFeed({ api, pool, a, b, c, app, host }),
  );
  await t.test(
    "Frequency auction membership, ownership, bid increment, extension, expiry and cancellation",
    async () => {
      const path = "frequency/trials";
      await api("frequency/plan", a.cookie, {}, 403);
      await api(path, "", null, 401);
      const offer = { handle: a.data.username, cents: 5000 };
      await api(path, b.cookie, offer, 400);
      await api(path, a.cookie, { ...offer, cents: 4999 }, 400);
      const lot = (await api(path, a.cookie, offer)).data;
      await api(path, a.cookie, offer, 409);
      const bid = path + "/" + lot.id + "/bid",
        drop = path + "/" + lot.id + "/withdraw";
      await api(drop, b.cookie, {}, 404);
      await api(bid, a.cookie, { cents: 10000 }, 409);
      await api(bid, b.cookie, { cents: 5249 }, 409);
      await pool.query(
        "UPDATE frequency_trials SET ends=now()+interval '2 minutes' WHERE id=$1",
        [lot.id],
      );
      const placed = (await api(bid, b.cookie, { cents: 5250 })).data;
      assert.ok(Date.parse(placed.ends) - Date.now() > 800000);
      await api(bid, b.cookie, { cents: 6000 }, 409);
      await api(bid, c.cookie, { cents: 5512 }, 409);
      await api(bid, c.cookie, { cents: 5513 });
      const [entry] = (await api(path, c.cookie)).data.rows;
      assert.equal(entry.leading, true);
      assert.equal(entry.amount, 5513);
      assert.equal(entry.bidder, undefined);
      await pool.query(
        "UPDATE frequency_trials SET ends=now()-interval '1 minute' WHERE id=$1",
        [lot.id],
      );
      await api(bid, b.cookie, { cents: 6000 }, 409);
      await api(drop, a.cookie, {});
      assert.equal((await api(path, a.cookie)).data.rows.length, 0);
    },
  );
  await t.test(
    "Frequency resolves TON sandbox images, metadata and catalog entries",
    async () => {
      for (const path of [
        "frequency",
        "catalog.js",
        "tonconnect-manifest.json",
        "ton/meta/names.json",
        "ton/meta/developer-001.json",
        "ton/art/names-001.png",
        "ton/sandbox/genesis-100",
      ]) {
        const res = await app.inject({ url: "/" + path, headers: { host } });
        assert.equal(res.statusCode, 200, path);
        if (path.endsWith(".png"))
          assert.equal(res.rawPayload.readUInt32BE(), 0x89504e47);
      }
      assert.equal(
        (
          await app.inject({
            url: "/ton/meta/names-012.json",
            headers: { host },
          })
        ).statusCode,
        404,
      );
    },
  );
  await t.test(
    "operator suspension expires sessions, blocks login and permits recovery after release",
    async () => {
      const target = await register("limited45", (await invite()).code);
      const limited = await createApp(pool, {
        ...env,
        GYERT_SUSPENDED_IDS: target.data.id,
      });
      try {
        const result = await limited.inject({
          url: "/api/v1/me",
          headers: { ...base, cookie: target.cookie },
        });
        assert.equal(result.statusCode, 401);
        const login = await limited.inject({
          url: "/api/v1/auth/login",
          method: "POST",
          payload: { username: "limited45", password },
          headers: base,
        });
        assert.equal(login.statusCode, 401);
        assert.equal(
          (
            await limited.inject({
              url: "/api/v1/me",
              headers: { ...base, cookie: a.cookie },
            })
          ).statusCode,
          200,
        );
      } finally {
        await limited.close();
      }
      await api("me", target.cookie, null, 401);
      await api("auth/login", "", { username: "limited45", password });
    },
  );
  await t.test("02 concurrent redemption has exactly one winner", async () => {
    const { code } = await invite();
    const attempts = await Promise.all(
      ["delta4", "gamma5"].map((username) =>
        app.inject({
          method: "POST",
          url: "/api/v1/auth/register",
          headers: base,
          payload: { username, password, invite: code, testOnly: true },
        }),
      ),
    );
    assert.deepEqual(attempts.map((res) => res.statusCode).sort(), [200, 403]);
  });
  await t.test(
    "dev is reserved, created once with no privileged session",
    async () => {
      const pass = random(),
        settings = {
          GYERT_DEV_PASSWORD_HASH: await argon.hash(pass),
          GYERT_DEV_NICKNAME: "Founder",
        };
      await api("auth/register", "", { username: "dev", password: pass }, 400);
      await provisionFounder(pool, settings);
      await provisionFounder(pool, {
        ...settings,
        GYERT_DEV_PASSWORD_HASH: await argon.hash(random()),
      });
      const result = await api("auth/login", "", {
        username: "DEV",
        password: pass,
      });
      assert.equal(result.data.username, "dev");
      const profile = (await api("profile", result.cookie)).data;
      assert.equal(profile.nickname, "Founder");
      assert.equal(profile.public_nickname, true);
      await api(
        "profile/username",
        result.cookie,
        { username: "other12", password: pass },
        403,
      );
      await api("auth/logout", result.cookie, {});
    },
  );
  let chat, path;
  await t.test("04 simultaneous creation", async () => {
    const [x, y] = await Promise.all([
      api("dialogs", a.cookie, { peer_id: b.data.id }),
      api("dialogs", b.cookie, { peer_id: a.data.id }),
    ]);
    assert.equal(x.data.id, y.data.id);
    chat = "dialogs/" + x.data.id;
    path = chat + "/messages";
  });
  if (process.env.GYERT_LOCAL_LOAD === "1" && !process.env.CI_DATABASE_URL)
    await t.test("100 parallel authenticated dialog reads", async () => {
      const { capacityReport } = await import("../services/api/attachments.js");
      const stats = await capacityReport(pool);
      assert.ok(stats.total >= 3);
      assert.equal(stats.nearLimit, false);
      const isolated = await createApp(pool, env);
      try {
        const start = performance.now();
        const times = await Promise.all(
          Array.from({ length: 100 }, async (_, i) => {
            const session = [a, b, c][i % 3];
            const res = await isolated.inject({
              method: "GET",
              url: "/api/v1/dialogs",
              headers: { ...base, cookie: session.cookie },
            });
            assert.equal(res.statusCode, 200);
            return performance.now() - start;
          }),
        );
        times.sort((a, b) => a - b);
        console.log(
          "LOAD",
          times.length,
          "p95 ms",
          Math.round(times[94]),
          "max ms",
          Math.round(times[99]),
        );
      } finally {
        await isolated.close();
      }
    });
  const setup = (who) =>
    identity(
      who.data.id,
      async (p, body) => (await api(p, who.cookie, body)).data,
    );
  const alice = await setup(a),
    bob = await setup(b);
  const fixtures = {
    t,
    api,
    pool,
    a,
    b,
    c,
    chat,
    alice,
    bob,
    password,
    socket,
  };
  await testStories(fixtures);
  await testProfiles(fixtures);
  await testCalls(fixtures);
  await testAttachments(fixtures);
  await testExpiry(fixtures);
  await testRooms(fixtures);
  await api("gifts", a.cookie, { action: "claim" }, 404);
  await api("gifts", a.cookie, null, 404);
  const toBob = { chat: chat.slice(8), peer: b.data.id, pub: bob.pub };
  const toAlice = { chat: chat.slice(8), peer: a.data.id, pub: alice.pub };
  await t.test(
    "strict sending depends on both verified fingerprints on this device",
    async () => {
      assert.equal(await strictMode(alice), false);
      await setStrictMode(alice, true);
      await assert.rejects(requireTrust(alice, toBob), /unverified/);
      await verifyContact(alice, toBob);
      await requireTrust(alice, toBob);
      await assert.rejects(
        requireTrust(alice, { ...toBob, pub: alice.pub }),
        /unverified/,
      );
      await assert.rejects(
        requireTrust({ ...alice, pub: bob.pub }, toBob),
        /unverified/,
      );
      await assert.rejects(
        contact(
          alice,
          toBob.chat,
          async () => ({ peer: randomUUID(), armor: bob.pub.armor() }),
          bob.id,
        ),
        /changed/,
      );
      assert.equal(await strictMode(bob), false);
      await setStrictMode(alice, false);
    },
  );
  const message = (body) => ({
    body,
    client_message_id: randomUUID(),
    format: "openpgp-v1",
  });
  const content = message("<script>alert(1)</script>\n💬");
  const clear = content.body;
  content.body = await seal(alice, toBob, content.client_message_id, clear);
  const other = await seal(alice, toBob, content.client_message_id, "changed");
  await t.test("encrypted backup, wrong key and key change", async () => {
    const stranger = await setup(c);
    const row = { ...content, sender_id: a.data.id };
    await assert.rejects(unseal(stranger, toAlice, row));
    await assert.rejects(
      unseal(bob, toAlice, { ...row, client_message_id: randomUUID() }),
    );
    await assert.rejects(unseal(bob, { ...toAlice, pub: stranger.pub }, row));
    const copy = await backup(bob, password);
    const route = "key/backup";
    await api(route, b.cookie, { armor: bob.secret.armor() }, 400);
    await api(route, a.cookie, { armor: copy }, 400);
    await api(route, b.cookie, { armor: copy });
    await api(route, b.cookie, { armor: copy }, 409);
    assert.equal((await api(route, a.cookie)).data.armor, null);
    assert.equal((await api(route, b.cookie)).data.armor, copy);
    await api(route, b.cookie, {}, 200, {}, "DELETE");
    assert.equal((await api(route, b.cookie)).data.armor, null);
    await forget(b.data.id);
    const request = async () => ({ armor: bob.pub.armor() });
    await assert.rejects(restore(b.data.id, request, copy, random()));
    await restore(b.data.id, request, copy, password);
    assert.equal(await unseal(await setup(b), toAlice, row), clear);
    await contact(bob, toAlice.chat, async () => ({
      peer: a.data.id,
      armor: alice.pub.armor(),
    }));
    await assert.rejects(
      contact(bob, toAlice.chat, async () => ({
        peer: a.data.id,
        armor: stranger.pub.armor(),
      })),
    );
  });
  await t.test(
    "encrypted replies bind both participants, dialog and message IDs",
    async () => {
      const nonce = randomUUID();
      const reply = { sender: a.data.id, nonce: content.client_message_id };
      const encrypt = async (ref) => ({
        sender_id: b.data.id,
        client_message_id: nonce,
        body: await seal(bob, toAlice, nonce, "answer", ref),
      });
      const row = await encrypt(reply);
      assert.ok(!row.body.includes(reply.nonce));
      assert.deepEqual(await openMessage(alice, toBob, row), {
        body: "answer",
        reply,
      });
      assert.deepEqual(await openMessage(bob, toAlice, row), {
        body: "answer",
        reply,
      });
      assert.equal(await unseal(bob, toAlice, row), "answer");
      await assert.rejects(
        openMessage(alice, { ...toBob, chat: randomUUID() }, row),
      );
      for (const invalid of [
        { ...reply, sender: c.data.id },
        { ...reply, nonce: "not a uuid" },
        { sender: b.data.id, nonce },
      ]) {
        await assert.rejects(openMessage(alice, toBob, await encrypt(invalid)));
      }
    },
  );
  let ws;
  await t.test("05/06/08 membership, push, retry and conflict", async () => {
    await api(path, c.cookie, null, 404);
    await api(path, a.cookie, null, 401, { "x-gyert-user": b.data.id });
    await api(path, a.cookie, { ...content, format: "test-text-v1" }, 400);
    await api("dialogs", a.cookie, { peer_id: a.data.id }, 400);
    await api(path + "?before=10&after=1", a.cookie, null, 400);
    await api(path, c.cookie, content, 404);
    await api(chat + "/read", c.cookie, { seq: 1 }, 404);
    await api(chat + "/attachments", c.cookie, null, 404);
    await assert.rejects(socket(c.cookie, "https://other.invalid"), /403/);
    const outsider = await socket(c.cookie);
    const leaks = [];
    outsider.on("message", (x) => leaks.push(x));
    ws = await socket(b.cookie);
    const event = once(ws, "message");
    const [saved, again] = await Promise.all([
      api(path, a.cookie, { ...content, sender_id: c.data.id }),
      api(path, a.cookie, content),
    ]);
    assert.equal(saved.data.sender_id, a.data.id);
    assert.equal(saved.data.body, content.body);
    assert.ok(!saved.data.body.includes("script"));
    assert.equal(await unseal(bob, toAlice, saved.data), clear);
    assert.equal(await unseal(alice, toBob, saved.data), clear);
    await api(path, a.cookie, message(clear), 400);
    assert.equal(
      (
        await pool.query(
          "SELECT count(*)::int AS n FROM messages WHERE body LIKE '%script%'",
        )
      ).rows[0].n,
      0,
    );
    await api(chat + "/safety", b.cookie, { block: true, reason: "spam" });
    await api(
      path,
      a.cookie,
      { ...content, client_message_id: randomUUID() },
      403,
    );
    await api(chat + "/safety", b.cookie, { block: false });
    assert.equal(saved.data.id, again.data.id);
    const notice = JSON.parse((await event)[0]);
    assert.equal(notice.type, "message.created");
    assert.equal(notice.body, undefined);
    await api(path, a.cookie, { ...content, body: other }, 409);
    await api(path, b.cookie, message(" "), 400);
    await api(path, b.cookie, message("a".repeat(4001)), 400);
    assert.equal(leaks.length, 0);
    outsider.close();
  });
  await t.test("07/10 unread cursor and 120 consecutive messages", async () => {
    for (let i = 1; i < 120; i++) {
      const item = message(String(i));
      item.body = await seal(alice, toBob, item.client_message_id, item.body);
      await api(path, a.cookie, item);
      if (i === 2)
        assert.equal((await api("dialogs", b.cookie)).data[0].unread, 3);
    }
    let cursor = "",
      all = [];
    for (let i = 0; i < 3; i++) {
      const page = (await api(path + cursor, b.cookie)).data;
      all = [...page, ...all];
      cursor = "?before=" + page[0].seq;
    }
    assert.deepEqual(
      all.map((m) => m.seq),
      Array.from({ length: 120 }, (_, i) => i + 1),
    );
    assert.equal((await api(path + "?after=117", b.cookie)).data.length, 3);
    await api(chat + "/read", b.cookie, { seq: 121 }, 400);
    for (const seq of [120, 1]) await api(chat + "/read", b.cookie, { seq });
    assert.equal((await api("dialogs", b.cookie)).data[0].unread, 0);
  });
  await t.test(
    "read privacy is reciprocal per dialog and account without losing unread state",
    async () => {
      const cursor = async (who) =>
        (await api("dialogs", who.cookie)).data.find(
          (d) => d.id === chat.slice(8),
        ).peer_read;
      const field = "hide_reads";
      await api(chat + "/privacy", c.cookie, { field, hidden: true }, 404);
      await api("privacy", a.cookie, { field: "other", hidden: true }, 400);
      await api("privacy", a.cookie, { field, hidden: "true" }, 400);
      assert.equal(await cursor(a), 120);
      await api(chat + "/privacy", b.cookie, { field, hidden: true });
      assert.equal(
        (await api(chat + "/privacy", b.cookie)).data.hide_reads,
        true,
      );
      assert.equal(
        (await api(chat + "/privacy", a.cookie)).data.hide_reads,
        false,
      );
      assert.equal(await cursor(a), null);
      assert.equal(await cursor(b), null);
      await api("privacy", a.cookie, { field, hidden: true });
      await api(chat + "/privacy", b.cookie, { field, hidden: false });
      assert.equal(await cursor(b), null);
      assert.equal((await api("dialogs", b.cookie)).data[0].unread, 0);
      await api("privacy", a.cookie, { field, hidden: false });
      assert.equal(await cursor(a), 120);
    },
  );
  await t.test("09 logout, session revocation and login", async () => {
    const closed = once(ws, "close");
    await api("auth/logout", b.cookie, {});
    assert.equal((await closed)[0], 4001);
    await api(path, b.cookie, null, 401);
    await assert.rejects(socket(b.cookie), /401/);
    const login = await api("auth/login", "", {
      username: b.data.username,
      password,
    });
    const session = (await api("sessions", login.cookie)).data[0];
    await api("sessions/" + session.id, a.cookie, {}, 404, {}, "DELETE");
    await api("sessions/" + session.id, login.cookie, {}, 200, {}, "DELETE");
    await api("me", login.cookie, null, 401);
  });
  await t.test("11 repeat migration and application restart", async () => {
    await app.close();
    await migrate(pool);
    app = await createApp(pool, env);
    await register("again9", first.code, 403);
    assert.equal((await api(path + "?limit=1", a.cookie)).data[0].seq, 120);
  });
  await t.test(
    "open registration requires terms, deletion revokes access",
    async () => {
      await app.close();
      app = await createApp(
        pool,
        {
          ...env,
          INVITE_ONLY: "false",
          GYERT_RESEND_KEY: "fixture",
          GYERT_MAIL_FROM: "fixture@example.invalid",
        },
        async (_, opt) => {
          delivered = JSON.parse(opt.body).text.match(/\d{6}/)[0];
          return { ok: true };
        },
      );
      await api(
        "auth/register",
        "",
        { username: "public1", password, acceptTerms: true },
        403,
      );
      await api("auth/register", "", { username: "public1", password }, 400);
      const fresh = await api("auth/register", "", {
        username: "public1",
        password,
        acceptTerms: true,
        ...(await proof()),
      });
      const freshKey = await setup(fresh);
      const salt = syncSalt();
      const { credential, wrap } = await deriveSync(password, salt);
      assert.notEqual(credential, wrap);
      const armor = await syncEnvelope(freshKey, wrap);
      const sync = { password, salt, credential, armor };
      await api("key/sync", fresh.cookie, { ...sync, password: random() }, 403);
      await api(
        "key/sync",
        fresh.cookie,
        { ...sync, armor: freshKey.secret.armor() },
        400,
      );
      await api("key/sync", fresh.cookie, sync);
      assert.equal((await api("key/sync", fresh.cookie)).data.armor, armor);
      await api(
        "key/sync",
        fresh.cookie,
        { ...sync, password: credential },
        409,
      );
      await api(
        "account/password",
        fresh.cookie,
        { password: credential, newPassword: random() },
        400,
      );
      assert.equal(
        (await api("auth/method", "", { username: "public1" })).data.salt,
        salt,
      );
      await api("auth/login", "", { username: "public1", password }, 401);
      await api("auth/login", "", {
        username: "public1",
        password: credential,
      });
      await api("account/delete", fresh.cookie, { password: credential });
      await api("me", fresh.cookie, null, 401);
    },
  );
  await t.test("DOM to SQL without opening a listening port", async (t) => {
    const { JSDOM } = await import("jsdom");
    const { setTimeout: pause } = await import("node:timers/promises");
    const html = await app.inject({ url: "/", headers: { host } });
    const dom = new JSDOM(html.body, { url: origin, pretendToBeVisual: true });
    const { window } = dom,
      { document } = window;
    t.after(() => dom.window.close());
    // jsdom has no native modal top layer. Playwright exercises the browser implementation.
    window.HTMLDialogElement.prototype.showModal ??= function () {
      this.open = true;
    };
    Object.assign(globalThis, {
      document,
      window,
      history: window.history,
      location: window.location,
      localStorage: window.localStorage,
      matchMedia: () => ({ matches: false }),
    });
    let cookie = "";
    globalThis.fetch = async (url, { method, headers, body }) => {
      const res = await app.inject({
        url,
        method,
        headers: { host, origin, cookie, ...headers },
        payload: body,
      });
      if (res.headers["set-cookie"])
        cookie = res.headers["set-cookie"].split(";")[0];
      return new Response(res.body, { status: res.statusCode });
    };
    globalThis.WebSocket = class {
      constructor() {
        socket(cookie).then((ws) => {
          this.connection = ws;
          ws.on("message", (data) => this.onmessage({ data: data.toString() }));
          ws.on("close", (code) => this.onclose({ code }));
          this.onopen();
        });
      }
      close() {
        this.connection?.close();
      }
    };
    const get = (selector) => document.querySelector(selector);
    async function wait(fn) {
      for (let i = 0; i < 200; i++) {
        if (fn()) return;
        await pause(20);
      }
      assert.fail("Timed out: " + fn.toString());
    }
    await import("../apps/client/app.js");
    await wait(() => get(".tabs"));
    const inputs = document.querySelectorAll("form input");
    inputs[0].value = b.data.username;
    inputs[1].value = password;
    get("form").requestSubmit();
    await wait(() => get(".row"));
    get(".search input").value = "@Alpha1";
    get(".search").requestSubmit();
    await wait(() => get(".match button"));
    get(".match button").click();
    await wait(() => document.querySelectorAll(".bubble").length === 40);
    for (const n of [80, 120]) {
      get(".older").click();
      await wait(() => document.querySelectorAll(".bubble").length === n);
    }
    const input = get("textarea");
    input.value = "reply";
    input.dispatchEvent(
      new window.KeyboardEvent("keydown", { key: "Enter", isComposing: true }),
    );
    assert.equal(input.value, "reply");
    input.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter" }));
    await wait(() => get(".mine:not(.pending) span")?.textContent === "reply");
    await wait(() => get(".row b") === null);
    get(".selfname").click();
    await wait(() => get(".session"));
    get(".secondary.danger").click();
    await wait(() => get(".tabs"));
  });
  const change = "account/password",
    revokeOthers = "sessions/revoke-others";
  await t.test(
    "password confirmation, session continuity and WebSocket revocation",
    async (t) => {
      const username = "rotate1",
        newPassword = random();
      const { cookie } = await api("auth/register", "", {
        username,
        password,
        acceptTerms: true,
        ...(await proof()),
      });
      const keep = await socket(cookie);
      t.after(() => keep.terminate());
      const current = (await api("sessions", cookie)).data;
      const first = await api("auth/login", "", { username, password });
      const second = await api("auth/login", "", { username, password });
      async function revoked(other, path, body, count) {
        const ws = await socket(other);
        t.after(() => ws.terminate());
        const message = once(ws, "message"),
          closed = once(ws, "close");
        const result = await api(path, cookie, body);
        assert.deepEqual(result.data, { revoked: count });
        assert.equal(result.cookie, undefined);
        assert.deepEqual(JSON.parse((await message)[0]), {
          type: "session.revoked",
        });
        assert.equal((await closed)[0], 4001);
        await api("me", other, null, 401);
        await assert.rejects(socket(other), /401/);
        assert.deepEqual((await api("sessions", cookie)).data, current);
        assert.equal(keep.readyState, 1);
        await api("me", a.cookie);
      }
      await api(change, "", { password, newPassword }, 401);
      await api(change, cookie, { password: random(), newPassword }, 403);
      await api(change, cookie, { password, newPassword: "short" }, 400);
      await api(change, cookie, { password, newPassword: password }, 400);
      await api("me", second.cookie);
      await revoked(first.cookie, change, { password, newPassword }, 2);
      await api("me", second.cookie, null, 401);
      await api("auth/login", "", { username, password }, 401);
      const other = await api("auth/login", "", {
        username,
        password: newPassword,
      });
      await api(revokeOthers, cookie, { password }, 403);
      await revoked(other.cookie, revokeOthers, { password: newPassword }, 1);
      assert.deepEqual(
        (await api(revokeOthers, cookie, { password: newPassword })).data,
        { revoked: 0 },
      );
      await api(revokeOthers, cookie, {}, 403);
      await api(
        change,
        cookie,
        { password: newPassword, newPassword: password },
        429,
      );
    },
  );
  await t.test(
    "stale login, password change and deletion cannot commit",
    async () => {
      const username = "racing1";
      let active = password;
      const { cookie } = await api("auth/register", "", {
        username,
        password,
        acceptTerms: true,
        ...(await proof()),
      });
      // Pause after password verification but before BEGIN, without reserving
      // a connection. Works with both the serialized test DB and PostgreSQL.
      async function race(path, session, payload, status, concurrent) {
        const reached = Promise.withResolvers(),
          resume = Promise.withResolvers();
        const paused = await createApp(
          {
            query: (...args) => pool.query(...args),
            async connect() {
              reached.resolve();
              await resume.promise;
              return pool.connect();
            },
          },
          env,
        );
        const request = paused
          .inject({
            url: "/api/v1/" + path,
            method: "POST",
            headers: { ...base, cookie: session },
            payload,
          })
          .then((response) => response);
        try {
          await Promise.race([
            reached.promise,
            request.then(() => assert.fail("Transaction not reached")),
          ]);
          await concurrent();
          resume.resolve();
          const result = await request;
          assert.equal(result.statusCode, status);
          assert.equal(result.headers["set-cookie"], undefined);
        } finally {
          resume.resolve();
          await paused.close();
        }
      }
      const rotate = async () => {
        const newPassword = random();
        await api(change, cookie, { password: active, newPassword });
        active = newPassword;
      };
      await race("auth/login", "", { username, password }, 401, rotate);
      await race("account/delete", cookie, { password: active }, 403, rotate);
      const other = await api("auth/login", "", { username, password: active });
      await race(
        change,
        other.cookie,
        { password: active, newPassword: random() },
        401,
        () => api(revokeOthers, cookie, { password: active }),
      );
      await race("auth/login", "", { username, password: active }, 401, () =>
        api("account/delete", cookie, { password: active }),
      );
      await api("me", cookie, null, 401);
    },
  );
});

test("Gyert hosts enforce independent origins", async (t) => {
  const app = await createApp(
    {},
    {
      APP_ORIGIN: "https://gyert.onrender.com",
      SESSION_SECRET: random(),
      OWNER_SECRET: random(),
      INVITE_ONLY: "false",
    },
  );
  t.after(() => app.close());
  for (const handle of ["nik", "alpha1", "TestUser99", "a".repeat(32)]) {
    for (const method of ["GET", "HEAD"]) {
      const res = await app.inject({
        method,
        url: "/?from=share",
        headers: { host: handle + ".gyert.ru" },
      });
      assert.equal(
        res.headers.location,
        "https://gyert.ru/" + handle.toLowerCase(),
      );
      assert.equal(res.headers["cache-control"], "no-store");
    }
  }
  for (const host of [
    "admin.gyert.ru",
    "send.gyert.ru",
    "alice.gyert.ru.invalid",
    "one.two.gyert.ru",
    "a.gyert.ru",
  ]) {
    const res = await app.inject({ url: "/", headers: { host } });
    assert.ok([403, 404].includes(res.statusCode));
    assert.equal(res.headers.location, undefined);
  }
  const redirect = await app.inject({
    url: "/",
    headers: { host: "dev.gyert.ru" },
  });
  assert.equal(redirect.headers.location, "https://gyert.ru/dev");
  assert.equal(
    (await app.inject({ url: "/api/v1/me", headers: { host: "dev.gyert.ru" } }))
      .statusCode,
    403,
  );
  for (const host of ["gyert.ru", "gyert.onrender.com"]) {
    for (const source of [
      "gyert.ru",
      "gyert.onrender.com",
      "gyert.ru.invalid",
    ]) {
      const res = await app.inject({
        url: "/",
        headers: { host, origin: "https://" + source },
      });
      assert.equal(res.statusCode, host === source ? 200 : 403);
      assert.ok(
        res.headers["content-security-policy"].includes("wss://" + host + ";"),
      );
    }
  }
});
