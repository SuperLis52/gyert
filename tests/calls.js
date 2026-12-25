import { randomUUID } from "node:crypto";
import { packCall, unpackCall } from "../apps/client/calls.js";
import assert from "node:assert/strict";
import { once } from "node:events";
export async function testCalls({ t, api, chat, a, b, c, alice, bob, socket }) {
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
      await send(c, "offer", 404);
      await send(a, "offer", 400, { body: "not encrypted" });
      await send(a, "answer", 404);
      await api("profile", b.cookie, { allow_messages: "contacts" });
      await send(a, "offer", 403);
      await api("profile", b.cookie, { allow_messages: "everyone" });
      await api(chat + "/safety", b.cookie, { block: true });
      await send(a, "offer", 403);
      await api(chat + "/safety", b.cookie, { block: false });
      const receiver = await socket(b.cookie);
      const delivered = once(receiver, "message", {
        signal: AbortSignal.timeout(3000),
      });
      await send(a, "offer");
      const event = JSON.parse((await delivered)[0].toString());
      receiver.close();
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
      await send(a, "answer", 409);
      await send(b, "answer");
      await send(b, "answer", 409);
      await send(b, "ping");
      await send(a, "ping");
      await send(b, "end", 404, { id: randomUUID() });
      await send(a, "end");
      await send(b, "ping", 404);
    },
  );
}
