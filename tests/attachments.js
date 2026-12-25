import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createMessage, encrypt, unarmor } from "openpgp";
import {
  encryptFile,
  decryptFile,
  fileLimit,
  openMessage,
  seal,
} from "../apps/client/vault.js";
import {
  MAX_FILE_BYTES,
  purgeExpiredAttachments,
} from "../services/api/attachments.js";

export async function testAttachments({
  t,
  api,
  pool,
  a,
  b,
  c,
  chat,
  alice,
  bob,
}) {
  const root = chat + "/attachments";
  const dialog = chat.slice(8);
  const toBob = { chat: dialog, peer: b.data.id, pub: bob.pub };
  const toAlice = { chat: dialog, peer: a.data.id, pub: alice.pub };
  const plain = Buffer.from("private data \u0000 café");
  const file = new File([plain], "private.txt");
  const encrypted = await encryptFile(alice, toBob, file);
  const upload = { client_message_id: randomUUID(), body: encrypted.body };
  await t.test(
    "files require membership, mutual permission, valid packets and both recipient keys",
    async () => {
      assert.equal(fileLimit, MAX_FILE_BYTES);
      await assert.rejects(encryptFile(alice, toBob, { size: fileLimit + 1 }), {
        status: 413,
      });
      await api(root, "", upload, 401);
      await api(root, c.cookie, upload, 404);
      await api(root, a.cookie, { ...upload, body: "not encrypted" }, 400);
      await api(
        root,
        a.cookie,
        { ...upload, body: encrypted.body + "extra" },
        400,
      );
      const wrong = await encrypt({
        message: await createMessage({ binary: plain }),
        encryptionKeys: [alice.pub],
        signingKeys: alice.secret,
      });
      await api(root, a.cookie, { ...upload, body: wrong }, 400);
      await api(
        root,
        a.cookie,
        { ...upload, body: "x".repeat(8 * 1024 * 1024) },
        413,
      );
      for (const pair of [
        [a.data.id, b.data.id],
        [b.data.id, a.data.id],
      ]) {
        await pool.query("INSERT INTO blocks VALUES ($1,$2)", pair);
        try {
          await api(root, a.cookie, upload, 403);
        } finally {
          await pool.query(
            "DELETE FROM blocks WHERE actor=$1 AND peer=$2",
            pair,
          );
        }
      }
    },
  );
  await t.test(
    "atomic file publication, idempotency, privacy, expiry and deletion",
    async () => {
      const [one, two] = await Promise.all([
        api(root, a.cookie, upload),
        api(root, a.cookie, upload),
      ]);
      const { id, bytes } = one.data;
      const url = root + "/" + id;
      assert.deepEqual(one.data, two.data);
      assert.equal(bytes, (await unarmor(encrypted.body)).data.length);
      assert.deepEqual((await api(url, a.cookie)).data, {
        id,
        body: encrypted.body,
      });
      await api(url, b.cookie, null, 404);
      await api(url, c.cookie, null, 404);
      await api(
        "dialogs/" + randomUUID() + "/attachments/" + id,
        a.cookie,
        null,
        404,
      );
      const changed = await encryptFile(alice, toBob, file);
      await api(root, a.cookie, { ...upload, body: changed.body }, 409);
      const metadata = {
        id,
        name: file.name,
        size: file.size,
        hash: encrypted.hash,
        shape: "original",
        thumb: null,
      };
      const message = {
        client_message_id: upload.client_message_id,
        format: "openpgp-v1",
        attachment_id: id,
        body: await seal(
          alice,
          toBob,
          upload.client_message_id,
          "",
          null,
          metadata,
        ),
      };
      const messages = chat + "/messages";
      await api(
        messages,
        a.cookie,
        { ...message, client_message_id: randomUUID() },
        404,
      );
      await api(messages, b.cookie, message, 404);
      await api(url, b.cookie, null, 404);
      const before = (
        await pool.query(
          "SELECT last_seq,updated_at::text AS stamp FROM dialogs WHERE id=$1",
          [dialog],
        )
      ).rows[0];
      const { data: saved } = await api(messages, a.cookie, message);
      try {
        assert.equal(saved.seq, before.last_seq + 1);
        assert.equal(
          (await api(messages, a.cookie, message)).data.id,
          saved.id,
        );
        await api(
          messages,
          a.cookie,
          { ...message, attachment_id: randomUUID() },
          409,
        );
        assert.deepEqual((await api(root, a.cookie, upload)).data, one.data);
        const pending = (
          await api(root, a.cookie, {
            ...upload,
            client_message_id: randomUUID(),
          })
        ).data;
        await pool.query(
          "UPDATE attachments SET created_at=now()-interval '25 hours' WHERE id IN ($1,$2)",
          [id, pending.id],
        );
        await api(root + "/" + pending.id, a.cookie, null, 404);
        await purgeExpiredAttachments(pool);
        assert.equal(
          (
            await pool.query("SELECT id FROM attachments WHERE id=$1", [
              pending.id,
            ])
          ).rows.length,
          0,
        );
        await api(url, c.cookie, null, 404);
        const { data: download } = await api(url, b.cookie);
        const opened = await openMessage(bob, toAlice, saved);
        assert.deepEqual(opened.attachment, metadata);
        const received = { ...saved, ...opened };
        assert.deepEqual(
          Buffer.from(await decryptFile(bob, toAlice, received, download.body)),
          plain,
        );
        const other = await encryptFile(
          alice,
          toBob,
          new File([Buffer.alloc(plain.length)], file.name),
        );
        await assert.rejects(decryptFile(bob, toAlice, received, other.body));
      } finally {
        // Only remove this synthetic message. Preserve the fixture's sequence for
        // the following websocket and pagination tests.
        await pool.query("DELETE FROM messages WHERE id=$1", [saved.id]);
        await pool.query(
          "UPDATE dialogs SET last_seq=$2,updated_at=$3 WHERE id=$1",
          [dialog, before.last_seq, before.stamp],
        );
      }
      await api(url, a.cookie, null, 404);
      await api(url, b.cookie, null, 404);
    },
  );
}
