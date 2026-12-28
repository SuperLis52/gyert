import { messageTTL } from "./expiry.js";
import { mayMessage } from "./profiles.js";
import { linkAttachment } from "./attachments.js";
import { validateCipher } from "./keys.js";
import { transaction } from "./db.js";
import { check, uuid, lookupName } from "./security.js";

function number(value, min = 0, max = 2147483647) {
  check(
    typeof value === "string" &&
      /^\d{1,10}$/.test(value) &&
      +value >= min &&
      +value <= max,
  );
  return +value;
}
async function member(c, id, user, lock = false) {
  const { rows } = await c.query(
    `SELECT last_seq,CASE WHEN lo=$2 THEN hi ELSE lo END AS peer FROM dialogs WHERE id=$1 AND $2 IN (lo,hi) ${lock ? "FOR UPDATE" : ""}`,
    [id, user],
  );
  check(rows.length, 404);
  return rows[0];
}
// A read cursor is always private to its owner unless both parties allow it.
const sharedReads = `NOT EXISTS (
  SELECT 1 FROM privacy_exceptions x WHERE x.hide_reads
  AND x.owner IN (mb.user_id,mb.peer_id) AND x.peer IN (mb.user_id,mb.peer_id)
) AND NOT EXISTS (SELECT 1 FROM blocks WHERE
    (actor=mb.user_id AND peer=mb.peer_id) OR (actor=mb.peer_id AND peer=mb.user_id))`;

export function dialogs(app, { pool, events, limit }, secured) {
  app.post("/api/v1/bots/identity", secured, async (r) => {
    limit("lookup" + r.user.id, 30);
    const name = lookupName(r.body?.username);
    const { rows } = await pool.query(
      `SELECT n.number::text AS number,u.username FROM users u JOIN identities i ON i.user_id=u.id JOIN account_numbers n ON n.user_id=u.id WHERE u.username=$1 AND NOT EXISTS(SELECT FROM blocks WHERE actor=$2 AND peer=u.id OR actor=u.id AND peer=$2)`,
      [name, r.user.id],
    );
    check(rows.length, 404);
    return rows[0];
  });
  app.post("/api/v1/users/lookup", secured, async (r) => {
    limit("lookup" + r.user.id, 30);
    if (r.body?.number !== undefined) {
      check(
        typeof r.body.number === "string" &&
          /^[1-9][0-9]{0,17}$/.test(r.body.number),
      );
      const { rows } = await pool.query(
        "SELECT u.id,u.username FROM users u JOIN account_numbers n ON n.user_id=u.id JOIN identities i ON i.user_id=u.id WHERE (n.number=$1 OR EXISTS(SELECT 1 FROM account_number_aliases a WHERE a.user_id=u.id AND a.number=$1)) AND u.id<>$2",
        [r.body.number, r.user.id],
      );
      check(rows.length, 404);
      return rows[0];
    }
    const { rows } = await pool.query(
      "SELECT id,username FROM users WHERE username=$1 AND id<>$2 AND EXISTS(SELECT 1 FROM identities WHERE user_id=users.id)",
      [lookupName(r.body?.username), r.user.id],
    );
    check(rows.length, 404);
    return rows[0];
  });
  const root = "/api/v1/dialogs";
  app.post(root, secured, async (r) => {
    limit("open" + r.user.id, 30);
    const peer = uuid(r.body?.peer_id);
    check(peer !== r.user.id);
    const { rows } = await pool.query(
      `INSERT INTO dialogs(lo,hi) SELECT LEAST($1::uuid,id),GREATEST($1::uuid,id)
    FROM users WHERE id=$2 AND EXISTS(SELECT 1 FROM identities WHERE user_id=$2) ON CONFLICT (lo,hi) DO UPDATE SET lo=excluded.lo RETURNING id`,
      [r.user.id, peer],
    );
    check(rows.length, 404);
    return rows[0];
  });
  app.get(
    root,
    secured,
    async (r) =>
      (
        await pool.query(
          `
 SELECT d.id,u.username,d.updated_at,d.last_seq,u.id AS peer_id,(SELECT count(*)::int FROM visible_messages v WHERE v.dialog_id=d.id AND v.deleted) AS removed,
 CASE WHEN ${sharedReads} THEN coalesce((SELECT seq FROM read_cursors WHERE dialog_id=d.id AND user_id=u.id),0) ELSE NULL END AS peer_read, EXISTS(SELECT 1 FROM blocks WHERE actor=$1 AND peer=u.id) AS blocked,
 (SELECT count(*)::int FROM visible_messages n WHERE NOT n.deleted AND n.dialog_id=d.id AND n.seq>COALESCE(rc.seq,0) AND n.sender_id<>$1) AS unread
 FROM members mb JOIN dialogs d ON d.id=mb.dialog_id JOIN users u ON u.id=mb.peer_id

 LEFT JOIN read_cursors rc ON rc.dialog_id=d.id AND rc.user_id=mb.user_id
 WHERE mb.user_id=$1 ORDER BY d.updated_at DESC,d.id`,
          [r.user.id],
        )
      ).rows,
  );
  for (const path of ["/api/v1/privacy", root + "/:id/privacy"]) {
    async function target(r) {
      limit("privacy:" + r.user.id, 40);
      return r.params.id
        ? (await member(pool, uuid(r.params.id), r.user.id)).peer
        : r.user.id;
    }
    app.get(path, secured, async (r) => {
      const peer = await target(r);
      const { rows } = await pool.query(
        "SELECT hide_reads,hide_presence FROM privacy_exceptions WHERE owner=$1 AND peer=$2",
        [r.user.id, peer],
      );
      return rows[0] ?? { hide_reads: false, hide_presence: false };
    });
    app.post(path, secured, async (r) => {
      const user = r.user.id,
        peer = await target(r);
      const { field, hidden } = r.body ?? {};
      check(
        (field === "hide_reads" || field === "hide_presence") &&
          typeof hidden === "boolean",
      );
      const { rows } = await pool.query(
        `
       INSERT INTO privacy_exceptions(owner,peer,${field})
       SELECT $1,$2,$3 WHERE EXISTS(SELECT 1 FROM identities WHERE user_id=$2)
       ON CONFLICT(owner,peer) DO UPDATE SET ${field}=excluded.${field}
       RETURNING hide_reads,hide_presence`,
        [user, peer, hidden],
      );
      check(rows.length, 404);
      const viewers =
        peer !== user
          ? [user, peer]
          : [
              user,
              ...(
                await pool.query(
                  "SELECT peer_id FROM members WHERE user_id=$1",
                  [user],
                )
              ).rows.map((m) => m.peer_id),
            ];
      events.publish(viewers, { type: "privacy.updated" });
      return rows[0];
    });
  }
  app.get(root + "/:id/key", secured, async (r) => {
    const { peer } = await member(pool, uuid(r.params.id), r.user.id);
    return {
      peer,
      armor:
        (
          await pool.query("SELECT armor FROM public_keys WHERE user_id=$1", [
            peer,
          ])
        ).rows[0]?.armor ?? null,
    };
  });
  app.post(root + "/:id/safety", secured, async (r) => {
    const actor = r.user.id,
      { peer } = await member(pool, uuid(r.params.id), actor);
    const { block, reason } = r.body ?? {};
    check(typeof block === "boolean");
    if (reason) {
      check(["spam", "abuse", "fraud"].includes(reason));
      await pool.query(
        "INSERT INTO reports(actor,peer,reason) VALUES ($1,$2,$3) ON CONFLICT(actor,peer) DO UPDATE SET reason=excluded.reason,created_at=now()",
        [actor, peer, reason],
      );
    }
    await pool.query(
      block
        ? "INSERT INTO blocks VALUES ($1,$2) ON CONFLICT DO NOTHING"
        : "DELETE FROM blocks WHERE actor=$1 AND peer=$2",
      [actor, peer],
    );
    events.publish([actor, peer], { type: "profile.updated" });
    return { ok: true };
  });
  app.post(root + "/:id/typing", secured, async (r) => {
    const id = uuid(r.params.id),
      user = r.user.id;
    limit("typing:" + user, 40);
    const { peer } = await member(pool, id, user);
    if (
      (await mayMessage(pool, user, peer)) &&
      !(
        await pool.query(
          "SELECT FROM blocks WHERE (actor=$1 AND peer=$2) OR (actor=$2 AND peer=$1)",
          [user, peer],
        )
      ).rows.length
    )
      events.publish([peer], { type: "typing", dialog_id: id });
    return { ok: true };
  });
  app.get(root + "/:id/deleted", secured, async (r) => {
    const id = uuid(r.params.id);
    await member(pool, id, r.user.id);
    return (
      await pool.query(
        "SELECT id,edit_of FROM visible_messages WHERE dialog_id=$1 AND deleted AND seq>=$2",
        [id, number(r.query.from ?? "0")],
      )
    ).rows;
  });
  const path = root + "/:id/messages";
  app.get(path, secured, async (r) => {
    const id = uuid(r.params.id);
    const { after, before, limit: size = "40" } = r.query;
    check(after === undefined || before === undefined);
    const forward = after !== undefined;
    const cursor = number(forward ? after : (before ?? "2147483647"));
    const count = number(size, 1, 80);
    await member(pool, id, r.user.id);
    const { rows } = await pool.query(
      `SELECT * FROM visible_messages WHERE dialog_id=$1 AND seq ${forward ? ">" : "<"} $2 ORDER BY seq ${forward ? "ASC" : "DESC"} LIMIT $3`,
      [id, cursor, count],
    );
    return forward ? rows : rows.reverse();
  });
  app.post(path, secured, async (r) => {
    const id = uuid(r.params.id),
      sender = r.user.id;
    limit("send" + sender, 150);
    const nonce = uuid(r.body?.client_message_id);
    const attachmentId =
      r.body.attachment_id === undefined ? null : uuid(r.body.attachment_id);
    const body = await validateCipher(r.body.body);
    check(r.body.format === "openpgp-v1");
    const result = await transaction(pool, async (c) => {
      const { peer } = await member(c, id, sender, true);
      const { rows } = await c.query(
        "SELECT * FROM messages WHERE dialog_id=$1 AND sender_id=$2 AND client_message_id=$3",
        [id, sender, nonce],
      );
      if (rows.length) {
        await messageTTL(c, rows[0], r.body, true);
        check(rows[0].body === body, 409);
        const files = await c.query(
          "SELECT id FROM attachments WHERE message_id=$1",
          [rows[0].id],
        );
        check((files.rows[0]?.id ?? null) === attachmentId, 409);
        return { message: rows[0] };
      }
      check(
        !(
          await c.query(
            "SELECT 1 FROM blocks WHERE (actor=$1 AND peer=$2) OR (actor=$2 AND peer=$1)",
            [sender, peer],
          )
        ).rows.length,
        403,
      );
      check(await mayMessage(c, sender, peer), 403);
      const next = await c.query(
        "UPDATE dialogs SET last_seq=last_seq+1,updated_at=clock_timestamp() WHERE id=$1 RETURNING last_seq",
        [id],
      );
      const saved = await c.query(
        `INSERT INTO messages(dialog_id,sender_id,client_message_id,seq,format,body)
    VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
        [id, sender, nonce, next.rows[0].last_seq, "openpgp-v1", body],
      );
      await messageTTL(c, saved.rows[0], r.body);
      if (attachmentId)
        await linkAttachment(
          c,
          id,
          sender,
          nonce,
          attachmentId,
          saved.rows[0].id,
        );
      return { peer, message: saved.rows[0] };
    });
    if (result.peer)
      events.publish([sender, result.peer], {
        type: "message.created",
        dialog_id: id,
        seq: result.message.seq,
      });
    return result.message;
  });
  app.post(root + "/:id/read", secured, async (r) => {
    const id = uuid(r.params.id),
      user = r.user.id;
    const { last_seq, peer } = await member(pool, id, user);
    const seq = r.body?.seq;
    check(Number.isInteger(seq) && seq > 0 && seq <= last_seq);
    const { rows } = await pool.query(
      `INSERT INTO read_cursors VALUES ($1,$2,$3) ON CONFLICT (user_id,dialog_id)
   DO UPDATE SET seq=excluded.seq WHERE read_cursors.seq<excluded.seq RETURNING seq`,
      [user, id, seq],
    );
    if (rows.length) {
      const shared = await pool.query(
        `SELECT 1 FROM members mb WHERE mb.dialog_id=$1 AND mb.user_id=$2 AND ${sharedReads}`,
        [id, user],
      );
      events.publish(shared.rows.length ? [user, peer] : [user], {
        type: "receipt.updated",
        dialog_id: id,
      });
    }
    return { ok: true };
  });
}
