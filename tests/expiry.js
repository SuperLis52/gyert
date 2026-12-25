import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { seal, encryptFile } from "../apps/client/vault.js";
import { purgeExpiredMessages } from "../services/api/expiry.js";

export async function testExpiry({ t, api, pool, a, b, c, chat, alice, bob }) {
  const dialog = chat.slice(8),
    path = chat + "/messages",
    toBob = { chat: dialog, peer: b.data.id, pub: bob.pub };
  const post = async (extra = {}) => {
    const nonce = randomUUID();
    return {
      client_message_id: nonce,
      format: "openpgp-v1",
      body: await seal(alice, toBob, nonce, "private"),
      ...extra,
    };
  };
  const remove = (who, id, status = 200) =>
    api(path + "/" + id + "/delete", who.cookie, {}, status);
  const {
    rows: [before],
  } = await pool.query(
    "SELECT last_seq,updated_at::text AS stamp FROM dialogs WHERE id=$1",
    [dialog],
  );
  try {
    await t.test(
      "sender redaction erases linked edits and keeps stable history positions",
      async () => {
        const msg = await post();
        const original = (await api(path, a.cookie, msg)).data;
        const edit = await post({ edit_of: original.id });
        await api(path, b.cookie, edit, 404);
        const change = (await api(path, a.cookie, edit)).data;
        assert.equal(change.edit_of, original.id);
        await pool.query(
          "UPDATE messages SET created_at=now()-interval '61 minutes' WHERE id=$1",
          [original.id],
        );
        await api(path, a.cookie, await post({ edit_of: original.id }), 404);
        await api(path, a.cookie, await post({ edit_of: change.id }), 404);
        await remove(c, original.id, 404);
        await remove(b, original.id, 404);
        await remove(a, original.id);
        await remove(a, original.id);
        await api(path, a.cookie, msg, 409);
        await api(path, a.cookie, await post({ edit_of: original.id }), 404);
        const history = (await api(path, b.cookie)).data.slice(-2);
        assert.deepEqual(
          history.map((m) => m.seq),
          [original.seq, change.seq],
        );
        for (const row of history) {
          assert.equal(row.deleted, true);
          assert.equal(row.body, "Удалено");
        }
        const { rows } = await pool.query(
          "SELECT body FROM messages WHERE id=ANY($1::uuid[])",
          [[original.id, change.id]],
        );
        assert.deepEqual(rows, [{ body: "Удалено" }, { body: "Удалено" }]);
      },
    );
    await t.test(
      "expiry withholds both message and file immediately, then clears stored ciphertext",
      async () => {
        await api(path, a.cookie, await post({ ttl_seconds: 1 }), 400);
        const msg = await post({ ttl_seconds: 60 });
        const encrypted = await encryptFile(
          alice,
          toBob,
          new File(["private"], "a.txt"),
        );
        const uploads = chat + "/attachments";
        const file = (
          await api(uploads, a.cookie, {
            body: encrypted.body,
            client_message_id: msg.client_message_id,
          })
        ).data;
        msg.attachment_id = file.id;
        const saved = (await api(path, a.cookie, msg)).data;
        const again = (await api(path, a.cookie, msg)).data;
        assert.ok(saved.expires_at);
        assert.equal(again.expires_at, saved.expires_at);
        await api(path, a.cookie, { ...msg, ttl_seconds: 3600 }, 409);
        await api(path, a.cookie, await post({ edit_of: saved.id }), 404);
        await api(uploads + "/" + file.id, b.cookie);
        await pool.query(
          "UPDATE message_lifecycle SET expires_at=now()-interval '1 second' WHERE message_id=$1",
          [saved.id],
        );
        const row = (await api(path, b.cookie)).data.at(-1);
        assert.equal(row.deleted, true);
        assert.equal(row.body, "Удалено");
        await api(uploads + "/" + file.id, b.cookie, null, 404);
        await purgeExpiredMessages(pool);
        assert.equal(
          (
            await pool.query("SELECT body FROM messages WHERE id=$1", [
              saved.id,
            ])
          ).rows[0].body,
          "Удалено",
        );
        assert.equal(
          (
            await pool.query("SELECT id FROM attachments WHERE id=$1", [
              file.id,
            ])
          ).rows.length,
          0,
        );
      },
    );
  } finally {
    // Test-only isolated database, no existing messages or concurrent writers.
    await pool.query("DELETE FROM messages WHERE dialog_id=$1 AND seq>$2", [
      dialog,
      before.last_seq,
    ]);
    await pool.query(
      "UPDATE dialogs SET last_seq=$2,updated_at=$3 WHERE id=$1",
      [dialog, before.last_seq, before.stamp],
    );
  }
}
