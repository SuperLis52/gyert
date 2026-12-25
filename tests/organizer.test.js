import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import "fake-indexeddb/auto";
import { JSDOM } from "jsdom";
import { setTimeout as wait } from "node:timers/promises";
import { localBook, organizer } from "../apps/client/organizer.js";
import { identity } from "../apps/client/vault.js";
const account = () => identity(randomUUID(), async () => ({}));
const history = () => ({
  archive: [randomUUID()],
  folders: [{ id: randomUUID(), name: "Тайное", items: [randomUUID()] }],
  notes: [{ id: randomUUID(), time: Date.now(), body: "наедине" }],
});
function stored(id) {
  return new Promise((resolve, reject) => {
    const request = globalThis.indexedDB.open("gyert-organizer");
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const item = db.transaction("accounts").objectStore("accounts").get(id);
      item.onsuccess = () => {
        db.close();
        resolve(item.result);
      };
      item.onerror = () => reject(item.error);
    };
  });
}
test("local archive, folder names and notes persist only as ciphertext bound to one account", async () => {
  const me = await account(),
    stranger = await account();
  const a = localBook(me),
    data = history();
  await a.write(data);
  assert.deepEqual(await localBook(me).read(), data);
  const disk = await stored(me.id);
  assert.deepEqual(Object.keys(disk).sort(), ["armor", "rev"]);
  assert.match(disk.armor, /^-----BEGIN PGP MESSAGE-----/);
  for (const raw of [data.archive[0], data.folders[0].name, data.notes[0].body])
    assert.ok(!disk.armor.includes(raw));
  assert.deepEqual((await localBook(stranger).read()).notes, []);
  await assert.rejects(localBook({ ...stranger, id: me.id }).read());
  await a.erase();
  assert.equal(await stored(me.id), undefined);
});
test("stale tabs and oversized notes cannot overwrite a local notebook", async () => {
  const me = await account(),
    a = localBook(me),
    b = localBook(me),
    data = history();
  await Promise.all([a.read(), b.read()]);
  await a.write(data);
  await assert.rejects(b.write(history()), /stale/);
  const tooLong = history();
  tooLong.notes[0].body = "x".repeat(4001);
  await assert.rejects(a.write(tooLong), /limit/);
  assert.deepEqual(await b.read(), data);
});
test("local organizer saves text and filters archived chats", async (t) => {
  const me = await account();
  const dom = new JSDOM("<dialog></dialog>");
  const doc = dom.window.document;
  globalThis.document = doc;
  t.after(() => {
    dom.window.close();
    delete globalThis.document;
  });
  const dialog = doc.querySelector("dialog");
  dialog.showModal = () => {
    dialog.open = true;
  };
  dialog.close = () => {
    dialog.open = false;
  };
  const chats = [{ id: randomUUID(), username: "sample" }];
  const org = organizer({ me, dialog, chats: () => chats, changed: () => {} });
  doc.body.append(org.bar);
  async function until(fn) {
    for (let i = 0; i < 100 && !fn(); i++) await wait(10);
    assert.ok(fn());
  }
  await org.saveText("כתיבה");
  dialog.querySelector(".org-note-add").click();
  await until(() => dialog.querySelector(".org-saved-body"));
  assert.equal(dialog.querySelector(".org-saved-body").textContent, "כתיבה");
  dialog.close();
  org.bar.querySelector(".org-manage").click();
  await until(() => dialog.querySelector(".org-chat"));
  dialog.querySelector(".org-chat").click();
  dialog.querySelector(".org-pin").click();
  await until(() => !dialog.open);
  const next = { id: randomUUID(), username: "other", unread: 2 };
  assert.deepEqual(org.filter([next, ...chats]), [...chats, next]);
  assert.deepEqual((await localBook(me).read()).pins, [chats[0].id]);
  org.bar.querySelector(".org-unread").click();
  assert.deepEqual(org.filter([next, ...chats]), [next]);
  org.reset();
  org.bar.querySelector(".org-manage").click();
  await until(() => dialog.open && dialog.querySelector(".org-chat"));
  dialog.querySelector(".org-chat").click();
  dialog.querySelector(".org-toggle-archive").click();
  await until(() => !org.filter(chats).length);
  org.bar.querySelector(".org-unread").click();
  assert.equal(org.filter(chats).length, 0);
  org.bar.querySelector(".org-archive").click();
  assert.deepEqual(org.filter(chats), chats);
  await org.erase();
});
