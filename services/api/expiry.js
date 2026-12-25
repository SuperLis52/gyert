import { transaction } from "./db.js";
import { uuid, check } from "./security.js";

// Called while the dialog is locked, in the same transaction as the post.
export async function messageTTL(c, message, body, retry = false) {
  const ttl = body.ttl_seconds === undefined ? null : body.ttl_seconds;
  if (body.ttl_seconds !== undefined)
    check([60, 3600, 86400, 604800].includes(ttl));
  const edit = body.edit_of === undefined ? null : uuid(body.edit_of);
  check(!edit || (!ttl && !body.attachment_id));
  if (retry) {
    const {
      rows: [row],
    } = await c.query(
      "SELECT ttl_seconds,expires_at,edit_of,deleted_at FROM message_lifecycle WHERE message_id=$1",
      [message.id],
    );
    check(
      !row?.deleted_at &&
        (row?.ttl_seconds ?? null) === ttl &&
        (row?.edit_of ?? null) === edit,
      409,
    );
    if (row) message.expires_at = row.expires_at;
  } else if (ttl || edit) {
    if (edit) {
      const { rows } = await c.query(
        `
        SELECT id FROM visible_messages
        WHERE id=$1 AND sender_id=$2 AND dialog_id=$3 AND seq<$4
          AND NOT deleted AND edit_of IS NULL AND expires_at IS NULL
          AND created_at>clock_timestamp()-interval '1 hour' AND format='openpgp-v1'`,
        [edit, message.sender_id, message.dialog_id, message.seq],
      );
      check(rows.length, 404);
    }
    const {
      rows: [status],
    } = await c.query(
      `
       INSERT INTO message_lifecycle(message_id,ttl_seconds,expires_at,edit_of)
       VALUES($1,$2,clock_timestamp()+make_interval(secs=>$2::integer),$3)
       RETURNING expires_at`,
      [message.id, ttl, edit],
    );
    message.expires_at = status.expires_at;
  }
  message.edit_of = edit;
  message.deleted = false;
}

async function erase(c, ids) {
  if (!ids.length) return;
  await c.query(
    `INSERT INTO message_lifecycle(message_id,deleted_at)
      SELECT unnest($1::uuid[]),clock_timestamp()
      ON CONFLICT(message_id) DO UPDATE SET deleted_at=excluded.deleted_at
      WHERE message_lifecycle.deleted_at IS NULL`,
    [ids],
  );
  await c.query(
    "UPDATE messages SET body='Удалено',format='test-text-v1' WHERE id=ANY($1::uuid[])",
    [ids],
  );
  await c.query("DELETE FROM attachments WHERE message_id=ANY($1::uuid[])", [
    ids,
  ]);
}

function publish(events, rows) {
  for (const { lo, hi, id, dialog_id, seq } of rows)
    events?.publish([lo, hi], { type: "message.deleted", dialog_id, id, seq });
}

export async function purgeExpiredMessages(pool, events) {
  const rows = await transaction(pool, async (c) => {
    const { rows } = await c.query(`
      SELECT d.lo,d.hi,m.id,m.dialog_id,m.seq
      FROM message_lifecycle x JOIN messages m ON m.id=x.message_id
      JOIN dialogs d ON d.id=m.dialog_id
      WHERE x.deleted_at IS NULL AND x.expires_at<=statement_timestamp()
      ORDER BY x.expires_at LIMIT 200 FOR UPDATE OF m SKIP LOCKED`);
    await erase(
      c,
      rows.map((r) => r.id),
    );
    return rows;
  });
  publish(events, rows);
  return rows.length;
}

export function expiry(app, { pool, events, limit }, secured) {
  let pending;
  const timer = setInterval(() => {
    if (!pending)
      pending = purgeExpiredMessages(pool, events)
        .catch(() => console.error("message expiry cleanup failed"))
        .finally(() => {
          pending = null;
        });
  }, 10000);
  timer.unref();
  app.addHook("preClose", async () => {
    clearInterval(timer);
    await pending;
  });
  app.post(
    "/api/v1/dialogs/:id/messages/:message/delete",
    secured,
    async (r) => {
      const owner = r.user.id,
        dialog = uuid(r.params.id),
        id = uuid(r.params.message);
      limit("delete-message:" + owner, 90);
      const removed = await transaction(pool, async (c) => {
        const {
          rows: [members],
        } = await c.query(
          "SELECT lo,hi FROM dialogs WHERE id=$1 AND $2 IN (lo,hi) FOR UPDATE",
          [dialog, owner],
        );
        check(members, 404);
        // A linked edit is not an independent user-facing message.
        const {
          rows: [original],
        } = await c.query(
          `
        SELECT m.id FROM messages m LEFT JOIN message_lifecycle x ON x.message_id=m.id
        WHERE m.id=$1 AND m.dialog_id=$2 AND m.sender_id=$3 AND x.edit_of IS NULL FOR UPDATE OF m`,
          [id, dialog, owner],
        );
        check(original, 404);
        const { rows } = await c.query(
          `
        SELECT m.id,m.seq,m.dialog_id FROM messages m LEFT JOIN message_lifecycle x ON x.message_id=m.id
        WHERE m.dialog_id=$1 AND m.sender_id=$2 AND (m.id=$3 OR x.edit_of=$3)
        AND x.deleted_at IS NULL FOR UPDATE OF m`,
          [dialog, owner, id],
        );
        await erase(
          c,
          rows.map((m) => m.id),
        );
        return rows.map((m) => ({ ...members, ...m }));
      });
      publish(events, removed);
      return { ok: true };
    },
  );
}
