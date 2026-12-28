import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mayMessage } from "../services/api/profiles.js";
import {
  readBook,
  sealSavedFile,
  decryptFile,
  packSaved,
  unpackSaved,
  packAI,
  unpackAI,
  protectBook,
  protectPortrait,
  readPortrait,
  seal,
} from "../apps/client/vault.js";

// A single black pixel encoded by canvas.toDataURL("image/jpeg", .65).
const photo =
  "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAsICAoIBwsKCQoNDAsNERwSEQ8PESIZGhQcKSQrKigkJyctMkA3LTA9MCcnOEw5PUNFSElIKzZPVU5GVEBHSEX/2wBDAQwNDREPESESEiFFLicuRUVFRUVFRUVFRUVFRUVFRUVFRUVFRUVFRUVFRUVFRUVFRUVFRUVFRUVFRUVFRUVFRUX/wAARCAABAAEDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAf/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAAAP/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/AJEAD//Z";
const defaults = {
  nickname: "",
  public_nickname: false,
  bio: "",
  avatar: null,
  visibility: "contacts",
  allow_messages: "everyone",
  notify: "all",
};

export async function testProfiles({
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
}) {
  const one = async (viewer, person) =>
    (await api("profiles/" + person.data.id, viewer.cookie)).data;
  const list = async (viewer, route = "contacts") =>
    (await api(route, viewer.cookie)).data;
  const remove = async (owner, peer) =>
    api("contacts/" + peer.data.id, owner.cookie, {}, 200, {}, "DELETE");
  const save = async (owner, peer, private_avatar, status = 200) =>
    api(
      "contacts",
      owner.cookie,
      { peer_id: peer.data.id, private_avatar },
      status,
    );
  const edit = async (patch, status = 200) =>
    (await api("profile", a.cookie, patch, status)).data;
  const number = (await list(a, "profile")).number;
  const shown = {
    nickname: "Алиса 👩🏻‍💻",
    bio: "Первая строка\nВторая строка",
    avatar: photo,
  };
  const hidden = { nickname: "", bio: "", avatar: null };
  await t.test(
    "JPEG metadata is removed and rejected edits identify the offending profile field",
    async () => {
      const savePatch = async (patch, status = 200) =>
        (await api("profile", c.cookie, patch, status)).data;
      // The same JPEG crop with an ImageIO-style APP1 block before JFIF.
      const bytes = Buffer.from(photo.split(",")[1], "base64");
      const exif = Buffer.from(
        "Exif\0\0MM\x00*\x00\x00\x00\x08\x00\x00\x00\x00\x00\x00",
        "binary",
      );
      const tagged =
        "data:image/jpeg;base64," +
        Buffer.concat([
          bytes.subarray(0, 2),
          Buffer.from([255, 225, 0, exif.length + 2]),
          exif,
          bytes.subarray(2),
        ]).toString("base64");
      const profilePatch = {
        avatar: tagged,
        nickname: "Test User",
        bio: "First line\r\n\r\n" + "💡".repeat(145),
      };
      const saved = await savePatch(profilePatch);
      assert.equal(saved.avatar, photo);
      assert.equal(saved.bio, "First line\n\n" + "💡".repeat(145));
      for (const field of ["nickname", "bio", "avatar"]) {
        const issue = await savePatch(
          {
            ...profilePatch,
            [field]:
              field === "avatar"
                ? "data:image/jpeg;base64,xxxx"
                : "z".repeat(161),
          },
          400,
        );
        assert.deepEqual(issue, { error: 400, field });
      }
      assert.equal((await list(c, "profile")).bio, saved.bio);
      await savePatch(defaults);
    },
  );
  await t.test(
    "profile settings are authenticated, validated and survive partial updates",
    async () => {
      for (const route of [
        "profile",
        "profiles/" + a.data.id,
        "contacts",
        "directory",
      ])
        await api(route, "", null, 401);
      await api("profile", "", { nickname: "Other" }, 401);
      await api("contacts", "", { peer_id: a.data.id }, 401);
      await api("profiles/" + randomUUID(), a.cookie, null, 404);
      assert.deepEqual(await list(a, "profile"), {
        ...a.data,
        number,
        ...defaults,
      });
      for (const invalid of [
        {},
        { username: "other" },
        { nickname: "a".repeat(49) },
        { bio: "b".repeat(161) },
        { nickname: "a\u202eb" },
        { avatar: "data:image/svg+xml,<svg/>" },
        { avatar: "data:image/jpeg;base64,/9j/AAAA/9k=" },
        { visibility: "all" },
        { allow_messages: "friends" },
        { notify: true },
      ])
        await edit(invalid, 400);
      await edit(
        {
          avatar:
            "data:image/jpeg;base64," + Buffer.alloc(65537).toString("base64"),
        },
        413,
      );
      await edit({ ...shown, nickname: "  " + shown.nickname + "  " });
      await edit({ notify: "contacts", allow_messages: "contacts" });
      assert.deepEqual(await list(a, "profile"), {
        ...a.data,
        ...defaults,
        number,
        ...shown,
        notify: "contacts",
        allow_messages: "contacts",
      });
      assert.deepEqual(await one(b, a), {
        ...a.data,
        ...hidden,
        contact: false,
      });
      assert.deepEqual(await list(b, "directory"), [
        { ...a.data, ...hidden, contact: false, private_avatar: null },
      ]);
      assert.deepEqual(await list(c, "directory"), []);
    },
  );

  await t.test(
    "visibility and messaging permission follow the profile owner's contacts",
    async () => {
      await save(a, a, undefined, 400);
      const share = (enabled) =>
        api("profile/portraits", a.cookie, { viewer: b.data.id, enabled });
      await share(true);
      assert.equal((await one(b, a)).avatar, photo);
      assert.equal((await one(b, a)).bio, "");
      assert.equal((await one(c, a)).avatar, null);
      assert.equal((await list(b, "directory"))[0].avatar, photo);
      await edit({ visibility: "nobody" });
      assert.equal((await one(b, a)).avatar, null);
      await edit({ visibility: "contacts" });
      await share(false);
      assert.equal((await one(b, a)).avatar, null);
      await save(b, a);
      assert.deepEqual(await one(b, a), {
        ...a.data,
        ...hidden,
        contact: true,
      });
      assert.equal(await mayMessage(pool, b.data.id, a.data.id), false);
      assert.equal(await mayMessage(pool, a.data.id, b.data.id), true);
      await save(a, b);
      assert.deepEqual(await one(b, a), { ...a.data, ...shown, contact: true });
      assert.deepEqual(await one(c, a), {
        ...a.data,
        ...hidden,
        contact: false,
      });
      assert.equal(await mayMessage(pool, b.data.id, a.data.id), true);
      await edit({ visibility: "nobody" });
      assert.deepEqual(await one(b, a), {
        ...a.data,
        ...hidden,
        contact: true,
      });
      await edit({ public_nickname: true });
      assert.deepEqual(await one(c, a), {
        ...a.data,
        ...hidden,
        nickname: shown.nickname,
        contact: false,
      });
      await edit({ public_nickname: false });
      await edit({ visibility: "everyone" });
      assert.deepEqual(await one(c, a), {
        ...a.data,
        ...shown,
        contact: false,
      });
      await api("profile", b.cookie, {
        nickname: "Боб",
        visibility: "everyone",
      });
      await api(chat + "/safety", a.cookie, { block: true });
      assert.deepEqual(await one(a, b), {
        ...b.data,
        ...hidden,
        contact: true,
      });
      assert.deepEqual(await one(b, a), {
        ...a.data,
        ...hidden,
        contact: true,
      });
      assert.equal(await mayMessage(pool, b.data.id, a.data.id), false);
      assert.equal(await mayMessage(pool, a.data.id, b.data.id), false);
      await api(chat + "/safety", a.cookie, { block: false });
      await edit({ visibility: "contacts" });
      await remove(a, b);
      assert.deepEqual(await one(b, a), {
        ...a.data,
        ...hidden,
        contact: true,
      });
      assert.equal(await mayMessage(pool, b.data.id, a.data.id), false);
    },
  );

  await t.test(
    "saved messages sync by owner and cursor, reject substitution, retries and stale resurrection",
    async () => {
      const id = randomUUID(),
        armor = await packSaved(alice, id, "Секрет");
      const item = { id, armor };
      await api("saved", "", undefined, 401);
      await api("saved", b.cookie, item, 400);
      await api("saved", a.cookie, item);
      await api("saved", a.cookie, item);
      const rows = (await api("saved", a.cookie)).data;
      assert.equal(rows.length, 1);
      assert.equal(
        (await unpackSaved(alice, id, rows[0].armor)).body,
        "Секрет",
      );
      await assert.rejects(unpackSaved(alice, randomUUID(), armor));
      await assert.rejects(unpackSaved(bob, id, armor));
      assert.deepEqual((await api("saved", b.cookie)).data, []);
      const path = "saved?after=" + rows[0].cursor;
      await api("saved", b.cookie, { id, armor: null });
      assert.deepEqual((await api(path, a.cookie)).data, []);
      await api("saved", a.cookie, { id, armor: null });
      assert.equal((await api(path, a.cookie)).data[0].armor, null);
      await api("saved", a.cookie, item, 409);
      const file = await sealSavedFile(
        alice,
        randomUUID(),
        new File(["test"], "note.txt"),
      );
      await api("saved", a.cookie, file);
      const url = "saved/" + file.id + "/file";
      await api(url, b.cookie, undefined, 404);
      const { attachment } = await unpackSaved(alice, file.id, file.armor);
      const bytes = await decryptFile(
        alice,
        {},
        { sender_id: alice.id, attachment },
        (await api(url, a.cookie)).data.body,
      );
      assert.equal(new TextDecoder().decode(bytes), "test");
      await api("saved", a.cookie, { id: file.id, armor: null });
      await api(url, a.cookie, undefined, 404);
    },
  );
  await t.test(
    "assistant history is private, signed, versioned and removable",
    async () => {
      const route = "assistant/history",
        messages = [{ role: "user", content: "private test" }],
        armor = await packAI(alice, messages);
      assert.ok(!armor.includes("private test"));
      await api(route, b.cookie, { armor, revision: null }, 400);
      const { revision } = (
        await api(route, a.cookie, { armor, revision: null })
      ).data;
      assert.equal((await api(route, b.cookie)).data.armor, null);
      assert.deepEqual(
        await unpackAI(alice, (await api(route, a.cookie)).data.armor),
        messages,
      );
      await assert.rejects(unpackAI(bob, armor));
      await api(route, a.cookie, { armor, revision: null }, 409);
      await api(route, a.cookie, { armor: null, revision });
      assert.equal((await api(route, a.cookie)).data.armor, null);
    },
  );
  await t.test(
    "phone books are signed, scoped to one account and protect concurrent edits",
    async () => {
      const entries = [["+12025550129", "Другая запись"]];
      const route = "contacts/phone-book";
      const armor = await protectBook(alice, entries);
      assert.ok(!armor.includes("12025550129"));
      assert.deepEqual(await readBook(alice, armor), entries);
      await assert.rejects(readBook(bob, armor));
      await assert.rejects(
        readBook(alice, await protectPortrait(alice, b.data.id, photo)),
      );
      await api(route, b.cookie, { armor, revision: null }, 400);
      const { revision } = (
        await api(route, a.cookie, { armor, revision: null })
      ).data;
      assert.equal((await api(route, b.cookie)).data.armor, null);
      assert.equal((await api(route, a.cookie)).data.armor, armor);
      await api(route, a.cookie, { armor, revision: null }, 409);
      const updated = (await api(route, a.cookie, { armor, revision })).data;
      await api(route, a.cookie, { armor: null, revision }, 409);
      await api(route, a.cookie, { armor: null, revision: updated.revision });
      assert.equal((await api(route, a.cookie)).data.armor, null);
    },
  );
  await t.test(
    "private portraits are encrypted only to the viewer and scoped to their address book",
    async () => {
      const alias = await protectPortrait(alice, b.data.id, null, "Собеседник");
      assert.ok(!alias.includes("Собеседник"));
      assert.deepEqual(await readPortrait(alice, b.data.id, alias, true), {
        ownPhoto: null,
        alias: "Собеседник",
      });
      await assert.rejects(readPortrait(bob, a.data.id, alias, true));
      const portrait = await protectPortrait(alice, b.data.id, photo);
      const wrong = await protectPortrait(bob, a.data.id, photo);
      const shared = await seal(
        alice,
        { chat: chat.slice(8), peer: b.data.id, pub: bob.pub },
        randomUUID(),
        photo,
      );
      for (const invalid of [photo, wrong, shared, "x".repeat(130001)])
        await save(a, b, invalid, 400);
      await save(a, b, portrait);
      await save(a, b);
      const [entry] = await list(a);
      assert.equal(entry.private_avatar, portrait);
      assert.equal(
        await readPortrait(alice, b.data.id, entry.private_avatar),
        photo,
      );
      await assert.rejects(readPortrait(alice, c.data.id, portrait));
      await assert.rejects(readPortrait(bob, a.data.id, portrait));
      assert.deepEqual(await list(a, "directory"), [entry]);
      assert.equal((await list(b))[0].private_avatar, null);
      assert.equal((await list(b, "directory"))[0].private_avatar, null);
      assert.equal(Object.hasOwn(await one(a, b), "private_avatar"), false);
      assert.equal(Object.hasOwn(await one(c, b), "private_avatar"), false);
      await save(a, b, null);
      assert.equal((await list(a))[0].private_avatar, null);
      await remove(a, b);
      await remove(b, a);
      await edit(defaults);
      await api("profile", b.cookie, defaults);
    },
  );

  await t.test(
    "contact import accepts exact usernames, deduplicates and never imports numbers",
    async () => {
      const batch = async (usernames, status = 200) =>
        (await api("contacts/import", a.cookie, { usernames }, status)).data;
      await batch(["+79000000000", "@third3"], 400);
      assert.deepEqual(await batch(["third"]), { added: 0 });
      await batch(Array(31).fill("@third3"), 400);
      await api(
        "contacts/import",
        a.cookie,
        { usernames: ["third3"], phones: ["12345"] },
        400,
      );
      assert.deepEqual(await list(a), []);
      assert.deepEqual(
        await batch(["@THIRD3", "third3", "alpha1", "unknown42"]),
        { added: 1 },
      );
      assert.deepEqual(await batch(["third3"]), { added: 0 });
      assert.deepEqual(
        (await list(a, "directory")).map((p) => p.id),
        [b.data.id, c.data.id],
      );
      assert.deepEqual(await list(c, "directory"), []);
      await remove(a, c);
      assert.deepEqual(await list(a), []);
    },
  );

  await t.test(
    "permanent account numbers stay stable through confirmed unique username changes",
    async () => {
      assert.match(number, /^[1-9][0-9]*$/);
      assert.ok(BigInt((await list(b, "profile")).number) > BigInt(number));
      const rename = (username, status = 200, pass = password) =>
        api("profile/username", a.cookie, { username, password: pass }, status);
      await rename("admin", 400);
      await rename("anothername", 403, randomUUID());
      await rename(b.data.username, 409);
      await edit({ nickname: "Одинаковый" });
      await api("profile", b.cookie, { nickname: "Одинаковый" });
      await rename("Changed123");
      const profile = await list(a, "profile");
      assert.equal(profile.number, number);
      assert.equal(profile.username, "changed123");
      assert.equal(profile.nickname, "Одинаковый");
      await api("users/lookup", b.cookie, { username: a.data.username }, 404);
      for (const query of [{ number }, { username: "changed123" }]) {
        const result = (await api("users/lookup", b.cookie, query)).data;
        assert.equal(result.id, a.data.id);
        assert.equal(result.username, profile.username);
      }
      await rename(a.data.username);
      await edit(defaults);
      await api("profile", b.cookie, defaults);
    },
  );
}
