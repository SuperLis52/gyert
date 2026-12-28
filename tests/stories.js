import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
export async function testStories({ t, api, pool, a, b, c, chat }) {
  await t.test(
    "Stories enforce selected mutual contacts, blocks, audience, limits, expiration and removal",
    async () => {
      const post = {
        hours: 6,
        audience: [b.data.id],
        nonce: randomUUID(),
        caption: "story 🌿",
      };
      const publish = (body, status) => api("stories", a.cookie, body, status);
      const list = async (person) => (await api("stories", person.cookie)).data;
      const add = (x, y) => api("contacts", x.cookie, { peer_id: y.data.id });
      const remove = (x, y) =>
        api("contacts/" + y.data.id, x.cookie, {}, 200, {}, "DELETE");
      await add(a, b);
      await publish(post, 403);
      await add(b, a);
      assert.ok(
        (await api("stories/audience", a.cookie)).data.some(
          (u) => u.id === b.data.id,
        ),
      );
      await publish({ ...post, hours: 7 }, 400);
      const {
        data: { id },
      } = await publish(post);
      assert.equal((await publish(post)).data.id, id);
      const path = "stories/" + id;
      assert.equal((await list(b)).length, 1);
      assert.equal((await list(c)).length, 0);
      await api(path, c.cookie, null, 404);
      await api(path, c.cookie, { liked: true }, 404);
      await api(path, b.cookie, { liked: true });
      const own = (await api(path, a.cookie)).data;
      assert.equal(own.views, 1);
      await api(path, b.cookie, { reaction: "🔥" });
      assert.equal((await api(path, a.cookie)).data.reactions["🔥"], 1);
      assert.equal((await api(path, b.cookie)).data.reactions, null);
      await api(path, b.cookie, { reaction: null });
      assert.equal(own.likes, 1);
      assert.equal((await api(path, b.cookie)).data.views, null);
      await api(path, b.cookie, {}, 404, {}, "DELETE");
      await api(chat + "/safety", b.cookie, { block: true });
      await api(path, b.cookie, null, 404);
      await api(chat + "/safety", b.cookie, { block: false });
      await add(a, b);
      await add(b, a);
      const video = (await readFile("tests/fixtures/short.webm")).toString(
        "base64",
      );
      const clip = (
        await publish({ ...post, nonce: randomUUID(), hours: 12, video })
      ).data;
      await api("stories/" + clip.id + "/media", c.cookie, null, 404);
      assert.equal(
        (await api("stories/" + clip.id, b.cookie)).data.mime,
        "video/webm",
      );
      const third = (await publish({ ...post, hours: 48, nonce: randomUUID() }))
        .data;
      await publish({ ...post, hours: 24, nonce: randomUUID() }, 409);
      await remove(a, b);
      assert.deepEqual(await list(b), []);
      await api("stories/" + clip.id + "/media", b.cookie, null, 404);
      await pool.query("UPDATE stories SET expires_at=now() WHERE id=$1", [id]);
      await api(path, a.cookie, null, 404);
      for (const item of [id, clip.id, third.id])
        await api("stories/" + item, a.cookie, {}, 200, {}, "DELETE");
      await remove(b, a);
      assert.deepEqual(await list(a), []);
    },
  );
}
