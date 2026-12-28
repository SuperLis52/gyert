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
  await list(b, "?scope=following");
  await list(b, "?scope=personal");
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
  assert.equal((await list(b)).filter((p) => !p.studio).length, 0);
  await flag("like", true, 404);
  await api(thread, b.cookie, body, 404);
  await pool.query("DELETE FROM blocks WHERE actor=$1 AND peer=$2", [
    a.data.id,
    b.data.id,
  ]);
  await flag("report");
  assert.equal((await list(b)).filter((p) => !p.studio).length, 0);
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
  const studio = await list(b, "?publisher=studio");
  assert.deepEqual(
    studio.map((p) => p.studio),
    [1, 2],
  );
  const art = "feed/" + studio[0].id;
  await api(art + "/flag", b.cookie, { kind: "like", on: true });
  await api(art + "/flag", b.cookie, { kind: "save", on: true });
  await api(art + "/comments", b.cookie, {
    nonce: randomUUID(),
    body: "Супер",
  });
  const [savedArt] = await list(b, "?scope=saved");
  assert.equal(savedArt.likes, 1);
  assert.equal(savedArt.comments, 1);
  await api(art, b.cookie, {}, 404, {}, "DELETE");
  await api(art + "/flag", b.cookie, { kind: "report", on: true });
  await api("feed/studio/1", b.cookie, null, 404);
  assert.equal((await list(b, "?publisher=studio")).length, 1);
  const channel = (
    await api("rooms", a.cookie, { title: "Кино", kind: "channel" })
  ).data.id;
  const group = (await api("rooms", a.cookie, { title: "Клуб", kind: "group" }))
    .data.id;
  const pub = { ...data, nonce: randomUUID(), channel };
  await api("feed", b.cookie, pub, 403);
  await api("feed", a.cookie, { ...pub, channel: group }, 403);
  assert.ok(
    (await api("feed/publishers", a.cookie)).data.some((c) => c.id === channel),
  );
  assert.ok(
    !(await api("feed/publishers", b.cookie)).data.some(
      (c) => c.id === channel,
    ),
  );
  const created = (await api("feed", a.cookie, pub)).data;
  const [clip] = await list(b, "?publisher=" + channel);
  assert.equal(clip.nickname, "Кино");
  assert.equal(clip.username, null);
  assert.equal(clip.publisher, channel);
  assert.equal(clip.id, created.id);
  assert.equal((await list(a, "?publisher=" + a.data.id)).length, 0);
  await api("feed", a.cookie, { ...pub, channel: null }, 409);
  await pool.query("DELETE FROM rooms WHERE id IN ($1,$2)", [channel, group]);
  assert.equal((await list(a, "?publisher=" + channel)).length, 0);
  await api("contacts/phone-book", "", null, 401);
  await api(
    "contacts/phone-book",
    a.cookie,
    { revision: null, armor: "+12345" },
    400,
  );
}
