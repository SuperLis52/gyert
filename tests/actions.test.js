import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { JSDOM } from "jsdom";
import "fake-indexeddb/auto";
import { chatActions, projectHistory, emoji } from "../apps/client/actions.js";
import { bubble } from "../apps/client/ui.js";
import { identity, seal, openMessage } from "../apps/client/vault.js";

const owner = randomUUID(),
  peer = randomUUID(),
  nonce = randomUUID();
const original = {
  id: randomUUID(),
  sender_id: owner,
  client_message_id: nonce,
  body: "Начало",
  created_at: Date.now(),
  seq: 1,
  verified: true,
};
const command = (seq, sender_id, operation, value) => ({
  seq,
  created_at: Date.now(),
  sender_id,
  body: { action: [operation, owner, nonce, value] },
  verified: true,
  client_message_id: randomUUID(),
});

test("signed timeline operations cannot change another author's text or turn ordinary text into an instruction", () => {
  const edit = command(2, owner, "edit", "Новое");
  const events = [
    original,
    edit,
    command(3, peer, "edit", "Нет"),
    command(4, peer, "hide", null),
    { ...command(5, owner, "hide", null), verified: false },
    { ...command(6, owner, "edit", "Нет"), reply: {} },
  ];
  const result = projectHistory(events);
  assert.equal(result.messages.length, 1);
  assert.equal(result.messages[0].body, "Новое");
  assert.equal(result.messages[0].edited, true);
  assert.equal(original.body, "Начало");
  assert.equal(
    projectHistory([
      original,
      { ...edit, created_at: original.created_at + 3600001 },
    ]).messages[0].body,
    "Начало",
  );
  const encoded = JSON.stringify(edit.body);
  assert.equal(
    projectHistory([{ ...original, body: encoded }]).messages[0].body,
    encoded,
  );
  assert.equal(
    projectHistory([{ ...original, verified: false }, edit]).messages[0].body,
    "Начало",
  );
});

test("reaction replacement, pagination, pins and irreversible display tombstones preserve encrypted source", () => {
  assert.ok(emoji("👩🏾‍💻"));
  assert.ok(emoji("🇦🇲"));
  assert.ok(!emoji("🙂🙂"));
  assert.ok(!emoji("a"));
  const tail = [
    command(2, peer, "pin", true),
    command(3, owner, "reaction", "❤️"),
    command(4, peer, "reaction", "🙂"),
    command(5, peer, "reaction", "🔥"),
    command(6, owner, "reaction", null),
  ];
  assert.equal(projectHistory(tail).pinned, undefined);
  const messages = [
    { ...original, attachment: { name: "private.txt" } },
    ...tail,
  ];
  const after = projectHistory(messages);
  assert.equal(after.pinned.id, original.id);
  assert.deepEqual([...after.pinned.reactions], [[peer, "🔥"]]);
  const hidden = projectHistory([
    ...messages,
    command(7, owner, "hide", null),
    command(8, owner, "edit", "Привет"),
    command(9, peer, "pin", true),
  ]);
  assert.equal(hidden.pin, null);
  assert.equal(hidden.messages[0].verified, false);
  assert.equal(hidden.messages[0].attachment, undefined);
  assert.ok(hidden.messages[0].hidden);
  assert.equal(messages[0].attachment.name, "private.txt");
});

test("signed edit survives encryption and fails if replayed into another conversation", async () => {
  const a = await identity(owner, async () => ({})),
    b = await identity(peer, async () => ({}));
  const chat = randomUUID(),
    edit = command(2, owner, "edit", "Кофе");
  const body = await seal(
    a,
    { chat, peer, pub: b.pub },
    edit.client_message_id,
    edit.body,
  );
  const received = { ...edit, body };
  const message = await openMessage(
    b,
    { chat, peer: owner, pub: a.pub },
    received,
  );
  assert.equal(
    projectHistory([original, { ...edit, ...message }]).messages[0].body,
    "Кофе",
  );
  await assert.rejects(
    openMessage(b, { chat: randomUUID(), peer: owner, pub: a.pub }, received),
  );
});

test("menu selects text and asks before forwarding a separate copy to the chosen peer", (t) => {
  const dom = new JSDOM("<dialog></dialog>");
  globalThis.document = dom.window.document;
  t.after(() => {
    dom.window.close();
    delete globalThis.document;
  });
  const dialog = globalThis.document.querySelector("dialog");
  dialog.showModal = () => {
    dialog.open = true;
  };
  dialog.close = () => {
    dialog.open = false;
  };
  const target = { username: "other", id: randomUUID(), peer_id: randomUUID() };
  const added = [];
  const actions = chatActions({
    dialog,
    user: { id: owner },
    row: { id: "here", peer_id: peer },
    queue: {
      add(...items) {
        added.push(items);
      },
    },
    chats: () => [target],
    active: () => true,
  });
  const [message] = actions.project([original]);
  const node = bubble(message, owner);
  actions.decorate(node, message);
  node.querySelector(".msg-menu").click();
  assert.ok(!dialog.textContent.includes("null"));
  dialog.querySelector(".msg-select").click();
  actions.bar.querySelector(".msg-forward").click();
  dialog.querySelector(".secondary").click();
  assert.equal(added.length, 0);
  dialog.querySelector(".msg-forward-confirm").click();
  assert.deepEqual(added, [
    [target.id, "Переслано\nНачало", undefined, undefined, target.peer_id],
  ]);
});
