import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

export async function testRooms({ t, api, pool, a, b, c }) {
  const create = async (kind) =>
    "rooms/" +
    (await api("rooms", a.cookie, { kind, title: "Gyert " + kind })).data.id;
  const publish = { action: "send", nonce: randomUUID(), body: "Всем привет!" };
  await t.test(
    "public groups require membership for posting, support moderation, blocking and idempotent retry",
    async () => {
      await api("rooms", "", undefined, 401);
      await api("rooms", a.cookie, { kind: "private", title: "Hidden" }, 400);
      await api("rooms", a.cookie, { kind: "group", title: "\u202eabc" }, 400);
      const path = await create("group");
      assert.equal((await api("rooms?q=group", b.cookie)).data[0].mine, false);
      await api(path, b.cookie, publish, 403);
      await api(path, b.cookie, { action: "join" });
      const {
        data: { id },
      } = await api(path, b.cookie, publish);
      assert.equal((await api(path, b.cookie, publish)).data.id, id);
      await api(path, b.cookie, { ...publish, body: "different" }, 409);
      const bot = {
        action: "bot",
        name: "Помощник",
        greeting: "Привет!",
        commands: [{ command: "/HELP", answer: "Правила" }],
      };
      await api(path, b.cookie, bot, 403);
      await api(
        path,
        a.cookie,
        { ...bot, commands: [...bot.commands, ...bot.commands] },
        400,
      );
      const created = (await api(path, a.cookie, bot)).data;
      await api(path + "/bots", c.cookie, undefined, 403);
      const listBots = async () =>
        (await api(path + "/bots", b.cookie)).data.bots;
      assert.equal((await listBots())[0].commands[0].command, "/help");
      const update = {
        ...bot,
        id: created.id,
        revision: 1,
        greeting: "Добрый день",
      };
      await api(path, a.cookie, update);
      await api(path, a.cookie, update, 409);
      const removeBot = { action: "delete-bot", id: created.id, revision: 2 };
      await api(path, b.cookie, removeBot, 403);
      await api(path, a.cookie, removeBot);
      assert.deepEqual(await listBots(), []);
      const view = async (viewer) => (await api(path, viewer.cookie)).data;
      const data = await view(c);
      assert.equal(data.posts.length, 1);
      assert.equal(data.members, 2);
      assert.equal(data.posts[0].body, publish.body);
      const pin = { action: "pin", id, enabled: true };
      const react = { action: "react", id, emoji: "🔥" };
      await api(path, b.cookie, pin, 403);
      await api(path, a.cookie, pin);
      assert.equal((await view(c)).pin.body, publish.body);
      await api(path, c.cookie, react, 403);
      await api(path, b.cookie, react);
      await api(path, b.cookie, react);
      assert.equal((await view(b)).posts[0].reactions[0].total, 1);
      assert.equal((await view(a)).posts[0].reactions[0].mine, false);
      await api(path, b.cookie, { ...react, emoji: null });
      assert.equal((await view(b)).posts[0].reactions, null);
      const empty = await api(path + "?q=missing", b.cookie);
      assert.deepEqual(empty.data.posts, []);
      assert.deepEqual(
        (await api(path + "?before=" + data.posts[0].seq, c.cookie)).data.posts,
        [],
      );
      await api(path, c.cookie, { action: "remove", id }, 404);
      await api(path, c.cookie, { action: "report", id });
      assert.deepEqual((await view(c)).posts, []);
      assert.equal((await view(c)).pin, undefined);
      assert.equal((await view(a)).posts.length, 1);
      await api(path, a.cookie, { action: "remove", id });
      assert.deepEqual((await view(b)).posts, []);
      assert.equal((await view(b)).pin, undefined);
      await api(path, b.cookie, { action: "leave" });
      await api(path, b.cookie, publish, 403);
      await pool.query("INSERT INTO blocks(actor,peer) VALUES($1,$2)", [
        a.data.id,
        c.data.id,
      ]);
      await api(path, c.cookie, undefined, 404);
      await api(path, c.cookie, { action: "join" }, 404);
      await pool.query("DELETE FROM blocks WHERE actor=$1 AND peer=$2", [
        a.data.id,
        c.data.id,
      ]);
    },
  );
  await t.test(
    "channels allow the owner and appointed admins to publish, excluding subscribers",
    async () => {
      const path = await create("channel");
      assert.equal((await api(path, a.cookie)).data.verified, false);
      const lookup = (
        await api("bots/identity", a.cookie, { username: b.data.username })
      ).data;
      assert.equal(lookup.username, b.data.username);
      assert.match(lookup.number, /^[1-9][0-9]*$/);
      await api(path, b.cookie, { action: "join" });
      await api(path, b.cookie, { ...publish, mine: true }, 403);
      await api(path, a.cookie, publish);
      assert.equal(
        (await api(path, b.cookie)).data.posts[0].username,
        a.data.username,
      );
      await api(path, a.cookie, { action: "leave" }, 403);
      const role = {
        action: "moderator",
        username: b.data.username,
        enabled: true,
      };
      await api(path, b.cookie, role, 403);
      await api(path, a.cookie, role);
      await api(path, b.cookie, { ...publish, nonce: randomUUID() });
      await api(path, a.cookie, { ...role, enabled: false });
      await api(path, b.cookie, { ...publish, nonce: randomUUID() }, 403);
      const bot = (
        await api(path, a.cookie, {
          action: "bot",
          name: "Новости",
          greeting: "Привет",
          commands: [{ command: "/start", answer: "Да" }],
        })
      ).data;
      const issue = { action: "token", enabled: true, id: bot.id };
      await api(path, b.cookie, issue, 403);
      const token = (await api(path, a.cookie, issue)).data.token;
      const headers = { authorization: "Bearer " + token };
      const post = { text: "Новости дня", nonce: randomUUID() };
      await api("bots/send", "", post, 401);
      const sent = await api("bots/send", "", post, 200, headers);
      assert.equal(
        (await api("bots/send", "", post, 200, headers)).data.id,
        sent.data.id,
      );
      await api(path, a.cookie, { ...issue, enabled: false });
      await api("bots/send", "", post, 401, headers);
      const last = (await api(path, b.cookie)).data.posts.at(-1);
      assert.equal(last.bot_name, "Новости");
      const joined = async () =>
        (await api("rooms/joined", b.cookie)).data.find(
          (x) => x.id === path.slice(6),
        );
      assert.ok((await joined()).unread > 0);
      await api(path, b.cookie, { action: "read", seq: String(last.seq) });
      assert.equal((await joined()).unread, 0);
    },
  );
}
