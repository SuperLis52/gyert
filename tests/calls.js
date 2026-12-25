import { relayFor } from "../services/api/calls.js";
import { createHmac } from "node:crypto";
import { randomUUID } from "node:crypto";
import { packCall, unpackCall } from "../apps/client/calls.js";
import assert from "node:assert/strict";
import { once } from "node:events";
export async function testCalls({ t, api, chat, a, b, c, alice, bob, socket }) {
  await t.test(
    "Managed TURN forwards only short-lived TLS endpoints",
    async () => {
      const env = {
        GYERT_CF_TURN_KEY_ID: randomUUID(),
        GYERT_CF_TURN_TOKEN: randomUUID(),
      };
      const tls = "turns:turn.cloudflare.com:443?transport=tcp";
      const grant = await relayFor(env, async (url, options) => {
        assert.equal(new URL(url).hostname, "rtc.live.cloudflare.com");
        assert.equal(
          options.headers.Authorization,
          "Bearer " + env.GYERT_CF_TURN_TOKEN,
        );
        assert.equal(JSON.parse(options.body).ttl, 600);
        return Response.json({
          iceServers: [
            { urls: ["stun:example.org"] },
            {
              urls: [tls, "turns:other.example:443"],
              username: "short",
              credential: "temporary",
            },
          ],
        });
      })();
      assert.deepEqual(grant, {
        urls: [tls],
        username: "short",
        credential: "temporary",
      });
    },
  );
  await t.test(
    "optional TURN REST requires TLS and issues temporary pseudonymous credentials",
    () => {
      const secret = randomUUID();
      const configured = {
        GYERT_TURN_SECRET: secret,
        GYERT_TURN_URLS: "turns:relay.invalid:443?transport=tcp",
      };
      assert.equal(relayFor({}), null);
      assert.throws(() =>
        relayFor({ ...configured, GYERT_TURN_SECRET: "bad" }),
      );
      assert.throws(() =>
        relayFor({ ...configured, GYERT_TURN_URLS: "turn:relay.invalid:3478" }),
      );
      assert.throws(() =>
        relayFor({
          ...configured,
          GYERT_TURN_URLS: "turns:alice@relay.invalid:443",
        }),
      );
      const issue = relayFor(configured);
      const now = Math.floor(Date.now() / 1000),
        grant = issue();
      assert.ok(Number(grant.username.split(":")[0]) >= now + 600);
      assert.ok(
        Number(grant.username.split(":")[0]) <=
          Math.floor(Date.now() / 1000) + 600,
      );
      assert.notEqual(grant.username, issue().username);
      assert.equal(
        grant.credential,
        createHmac("sha1", secret).update(grant.username).digest("base64"),
      );
      assert.ok(!JSON.stringify(grant).includes(secret));
    },
  );
  await t.test(
    "calls enforce membership, blocks, privacy, session state and encrypted signals",
    async () => {
      const id = randomUUID();
      const toBob = { peer: bob.id, chat: chat.slice(8), pub: bob.pub },
        toAlice = { peer: alice.id, chat: chat.slice(8), pub: alice.pub };
      const offer = {
        type: "offer",
        sdp: "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n",
      };
      const body = await packCall(alice, toBob, id, offer, false);
      const answer = await packCall(
        bob,
        toAlice,
        id,
        { ...offer, type: "answer" },
        false,
      );
      const send = (person, action, status = 200, extra = {}) =>
        api(
          chat + "/call",
          person.cookie,
          {
            id,
            action,
            body: action === "answer" ? answer : body,
            device: randomUUID(),
            ...extra,
          },
          status,
        );
      const pending = async (person) =>
        (await api("calls/incoming", person.cookie)).data;
      await api(chat + "/ice", c.cookie, { id }, 404);
      await api(chat + "/ice", "", { id }, 401);
      assert.deepEqual((await api(chat + "/ice", a.cookie, { id })).data, {
        relay: null,
      });
      await send(c, "offer", 404);
      await send(a, "offer", 400, { body: "not encrypted" });
      await send(a, "answer", 404);
      await api("profile", b.cookie, { allow_messages: "contacts" });
      await send(a, "offer", 403);
      await api("profile", b.cookie, { allow_messages: "everyone" });
      await api(chat + "/safety", b.cookie, { block: true });
      await send(a, "offer", 403);
      await api(chat + "/ice", a.cookie, { id }, 403);
      await api(chat + "/safety", b.cookie, { block: false });
      const receiver = await socket(b.cookie);
      const delivered = once(receiver, "message", {
        signal: AbortSignal.timeout(3000),
      });
      await send(a, "offer");
      const event = JSON.parse((await delivered)[0].toString());
      receiver.close();
      assert.deepEqual(await pending(c), {});
      assert.deepEqual(await pending(a), {});
      assert.deepEqual(await pending(b), { offer: event });
      assert.equal(event.type, "call");
      assert.equal(event.sender, alice.id);
      assert.equal(JSON.stringify(event).includes("m=audio"), false);
      assert.deepEqual(await unpackCall(bob, toAlice, event), {
        video: false,
        description: offer,
      });
      await assert.rejects(
        unpackCall(bob, toAlice, { ...event, id: randomUUID() }),
      );
      await assert.rejects(
        unpackCall(bob, toAlice, { ...event, action: "answer" }),
      );
      await send(b, "offer", 409);
      const recover = async (person, status = 200) =>
        (await api("calls/answer", person.cookie, { id }, status)).data;
      await recover(b, 404);
      await recover(c, 404);
      assert.deepEqual(await recover(a), {});
      await send(a, "answer", 409);
      await send(b, "answer");
      assert.deepEqual(await pending(b), {});
      const recovered = await recover(a);
      assert.equal(recovered.answer.body, answer);
      assert.equal(
        (await unpackCall(alice, toBob, recovered.answer)).description.type,
        "answer",
      );
      await recover(b, 404);
      await send(b, "answer", 409);
      await send(b, "ping");
      await send(a, "ping");
      assert.deepEqual(await recover(a), {});
      await send(b, "end", 404, { id: randomUUID() });
      await send(a, "end");
      await send(b, "ping", 404);
    },
  );
}
