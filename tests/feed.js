import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { mediaQuota } from "../services/api/attachments.js";

export async function testFeed({ api, pool, a, b, c, app, host }) {
  const video = async (ext) =>
    (
      await readFile(new URL("fixtures/short." + ext, import.meta.url))
    ).toString("base64");
  const data = {
    nonce: randomUUID(),
    caption: "Привет",
    media: await video("mp4"),
  };
  await api("feed", "", null, 401);
  await api("feed", "", data, 401);
  await api("feed", a.cookie, { ...data, media: "PHNjcmlwdD4=" }, 415);
  await api("feed", a.cookie, { ...data, caption: "a".repeat(501) }, 400);
  const post = (await api("feed", a.cookie, data)).data;
  const path = "feed/" + post.id;
  assert.deepEqual((await api("feed", a.cookie, data)).data, post);
  const list = async (u, query = "") =>
    (await api("feed" + query, u.cookie)).data.items;
  const flag = async (kind, on = true, status = 200) =>
    api(path + "/flag", b.cookie, { kind, on }, status);
  const get = async (cookie) =>
    app.inject({
      url: "/api/v1/" + path + "/video",
      headers: { host, cookie },
    });
  assert.equal((await get("")).statusCode, 401);
  const response = await get(b.cookie);
  assert.equal(response.statusCode, 200);
  assert.equal(response.headers["content-type"], "video/mp4");
  assert.ok(!response.rawPayload.includes("example-private-tag"));
  assert.equal((await list(a, "?scope=mine"))[0].mine, true);
  assert.equal((await list(b, "?scope=mine")).length, 0);
  assert.equal((await list(b))[0].nickname, "");
  assert.equal((await list(b))[0].caption, "Привет");
  await flag("like");
  await flag("like");
  await flag("save");
  const saved = (await list(b, "?scope=saved"))[0];
  assert.equal(saved.likes, 1);
  assert.equal(saved.liked, true);
  assert.equal(saved.saved, true);
  assert.equal((await list(c, "?scope=saved")).length, 0);
  await flag("like", false);
  assert.equal((await list(a))[0].likes, 0);
  const thread = path + "/comments",
    body = { nonce: randomUUID(), body: "Добрый день!" };
  const msg = (await api(thread, b.cookie, body)).data;
  assert.equal((await api(thread, b.cookie, body)).data.id, msg.id);
  await api(thread, b.cookie, { ...body, body: " " }, 400);
  assert.equal((await api(thread, c.cookie)).data[0].removable, false);
  await api(thread + "/" + msg.id, c.cookie, {}, 404, {}, "DELETE");
  await api(thread + "/" + msg.id, a.cookie, {}, 200, {}, "DELETE");
  await api(path, b.cookie, {}, 404, {}, "DELETE");
  await pool.query("INSERT INTO blocks(actor,peer) VALUES($1,$2)", [
    a.data.id,
    b.data.id,
  ]);
  assert.equal((await get(b.cookie)).statusCode, 404);
  assert.equal((await list(b)).length, 0);
  await flag("like", true, 404);
  await api(thread, b.cookie, body, 404);
  await pool.query("DELETE FROM blocks WHERE actor=$1 AND peer=$2", [
    a.data.id,
    b.data.id,
  ]);
  await flag("report");
  assert.equal((await list(b)).length, 0);
  assert.equal((await get(b.cookie)).statusCode, 404);
  const webm = (
    await api("feed", c.cookie, {
      ...data,
      nonce: randomUUID(),
      media: await video("webm"),
    })
  ).data;
  const posts = await list(a);
  assert.equal(posts[0].id, webm.id);
  assert.equal((await list(a, "?before=" + posts[0].cursor))[0].id, post.id);
  await assert.rejects(mediaQuota(pool, a.data.id, 25 * 1024 * 1024), {
    statusCode: 413,
  });
  await api(path, a.cookie, {}, 200, {}, "DELETE");
  assert.equal((await get(a.cookie)).statusCode, 404);
  assert.equal((await pool.query("SELECT * FROM feed_flags")).rows.length, 0);
  await api("feed/" + webm.id, c.cookie, {}, 200, {}, "DELETE");
}
