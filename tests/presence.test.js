import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setImmediate } from "node:timers/promises";
import { PGlite } from "@electric-sql/pglite";
import { channel } from "../services/api/events.js";

test("presence is mutual, on by default and hidden across sessions by either party", async (t) => {
  const pool = new PGlite();
  const events = channel(pool);
  t.after(async () => {
    events.stop();
    await pool.close();
  });
  const a = randomUUID(),
    b = randomUUID(),
    dialog = randomUUID(),
    viewer = {
      id: a,
      session: randomUUID(),
      expires_at: new Date(Date.now() + 3600000),
    },
    peer = { id: b, session: randomUUID(), expires_at: viewer.expires_at };
  await pool.exec(`
 CREATE TABLE members (user_id uuid,peer_id uuid,dialog_id uuid);
 CREATE TABLE privacy_exceptions(owner uuid,peer uuid,hide_presence boolean,PRIMARY KEY(owner,peer));
 CREATE TABLE contacts(owner uuid,peer uuid);
 CREATE TABLE blocks(actor uuid,peer uuid);
 CREATE TABLE sessions(id uuid,user_id uuid,expires_at timestamptz);
 INSERT INTO members VALUES ('${a}','${b}','${dialog}');
 INSERT INTO contacts VALUES ('${a}','${b}');
 INSERT INTO sessions VALUES ('${peer.session}','${b}',now()+interval '1 hour');
 `);
  const handlers = new Map();
  const app = {
    get: (path, opts, fn) => handlers.set(path, fn),
    post: (path, opts, fn) => handlers.set("POST " + path, fn),
  };
  events.attach(app, {});
  events.presence(app, {}, { limit() {} });
  const set = (user, enabled) =>
    handlers.get("POST /api/v1/presence")({ user, body: { enabled } });
  const read = (user = viewer, id = dialog) =>
    handlers.get("/api/v1/dialogs/:id/presence")({ user, params: { id } });
  const callbacks = {};
  const ws = {
    readyState: 1,
    on: (key, handler) => (callbacks[key] = handler),
  };
  handlers.get("/api/v1/ws")(ws, { user: peer });
  const hidden = { status: "hidden" };
  assert.deepEqual(await read(), hidden);
  await assert.rejects(set(peer, 1), { statusCode: 400 });

  await pool.query("INSERT INTO contacts VALUES ($1,$2)", [b, a]);
  assert.deepEqual(await read(), { status: "online" });
  assert.deepEqual(await read({ ...viewer, session: randomUUID() }), {
    status: "online",
  });
  await set(viewer, false);
  assert.deepEqual(await read({ ...viewer, session: randomUUID() }), hidden);
  await set(viewer, true);
  await pool.query("DELETE FROM privacy_exceptions");
  assert.deepEqual(await read(viewer, randomUUID()), hidden);
  for (const pair of [
    [a, b],
    [b, a],
    [b, b],
    [a, a],
  ]) {
    await pool.query(
      "INSERT INTO privacy_exceptions VALUES ($1,$2,true)",
      pair,
    );
    assert.deepEqual(await read(), hidden);
    await pool.query("DELETE FROM privacy_exceptions");
  }
  await pool.query("INSERT INTO blocks VALUES ($1,$2)", [b, a]);
  assert.deepEqual(await read(), hidden);
  await pool.query("DELETE FROM blocks");
  await set(peer, false);
  assert.deepEqual(await read(), hidden);
  await set(peer, true);
  callbacks.close();
  await setImmediate();
  const offline = await read();
  assert.equal(offline.status, "offline");
  assert.equal(offline.last_seen % 60000, 0);
  events.revoke(peer.session);
  assert.deepEqual(await read(), hidden);
});
