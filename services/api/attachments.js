import { armor, enums, readKey, readMessage, unarmor } from "openpgp";
import { transaction } from "./db.js";
import { check, uuid } from "./security.js";
import { mayMessage } from "./profiles.js";

const MiB = 1024 * 1024;
export const MAX_FILE_BYTES = 5 * MiB;
const USER_BYTES = 25 * MiB;
function capacity(raw, fallback) {
  const size = Number(raw);
  return Number.isSafeInteger(size) && size >= 1 && size <= 102400
    ? size * MiB
    : fallback * MiB;
}
const TOTAL_BYTES = capacity(process.env.GYERT_MEDIA_MIB, 180);
const FEED_BYTES = Math.min(
  TOTAL_BYTES,
  capacity(process.env.GYERT_FEED_MIB, 60),
);
// Binary ciphertext includes the two public-key packets and a signature.
// Plaintext length and MIME must be checked separately after client decryption.
const MAX_PACKET = MAX_FILE_BYTES + 4096;
const MAX_REQUEST = Math.ceil(MAX_PACKET * 1.42) + 2048;
const age = "clock_timestamp() - interval '24 hours'";

function encode(data) {
  // Match OpenPGP.js v6's default armor for our v4 keys (including CRC24).
  return armor(
    enums.armor.message,
    data,
    undefined,
    undefined,
    undefined,
    true,
  );
}

async function unpack(input, keys) {
  check(
    typeof input === "string" &&
      input.startsWith("-----BEGIN PGP MESSAGE-----\n\n"),
  );
  check(input.length <= MAX_REQUEST, 413);
  let bytes;
  try {
    const { type, data } = await unarmor(input);
    check(type === enums.armor.message && data instanceof Uint8Array);
    bytes = data;
  } catch {
    check(false);
  }
  check(bytes.length <= MAX_PACKET, 413);
  try {
    // Reject unexpected wrappers, injected headers and trailing text. The
    // stored bytes must round-trip to exactly the upload that was signed for.
    check(encode(bytes) === input);
    const message = await readMessage({ binaryMessage: bytes });
    const tags = message.packets.map((packet) => packet.constructor.tag);
    check(
      tags.length === 3 && tags[0] === 1 && tags[1] === 1 && tags[2] === 18,
    );
    const recipients = message
      .getEncryptionKeyIDs()
      .map((key) => key.toHex())
      .sort();
    const expected = await Promise.all(
      keys.map(async (armoredKey) => {
        const key = await readKey({ armoredKey });
        return (await key.getEncryptionKey()).getKeyID().toHex();
      }),
    );
    expected.sort();
    check(
      recipients.length === 2 &&
        recipients[0] === expected[0] &&
        recipients[1] === expected[1],
    );
  } catch {
    check(false);
  }
  return Buffer.from(bytes);
}

export async function purgeExpiredAttachments(pool) {
  await pool.query(
    `DELETE FROM attachments WHERE message_id IS NULL AND created_at<=${age}`,
  );
}

// Called in the same transaction that inserts the message. No attachment can
// be published through a different sender, dialog or message identifier.
export async function linkAttachment(
  c,
  dialog,
  sender,
  nonce,
  attachmentId,
  messageId,
) {
  const { rows } = await c.query(
    `
    UPDATE attachments a SET message_id=m.id
    FROM messages m
    WHERE a.dialog_id=$1 AND a.sender_id=$2 AND a.client_message_id=$3
      AND a.id=$4 AND a.message_id IS NULL AND a.created_at>${age}
      AND m.id=$5 AND m.dialog_id=a.dialog_id AND m.sender_id=a.sender_id
      AND m.client_message_id=a.client_message_id
    RETURNING a.id`,
    [dialog, sender, nonce, uuid(attachmentId), messageId],
  );
  check(rows.length, 404);
}

async function permitted(c, dialog, sender, lock = false) {
  const { rows } = await c.query(
    `
    SELECT CASE WHEN lo=$2 THEN hi ELSE lo END AS peer FROM dialogs
    WHERE id=$1 AND $2 IN (lo,hi) ${lock ? "FOR UPDATE" : ""}
  `,
    [dialog, sender],
  );
  check(rows.length, 404);
  const peer = rows[0].peer;
  const blocked = await c.query(
    `SELECT 1 FROM blocks WHERE
    (actor=$1 AND peer=$2) OR (actor=$2 AND peer=$1)`,
    [sender, peer],
  );
  check(!blocked.rows.length && (await mayMessage(c, sender, peer)), 403);
  return peer;
}

async function save(c, dialog, sender, nonce, bytes) {
  // Serialize quota checks across instances. All accounting includes pending
  // uploads, so posting files without publishing messages cannot bypass it.
  await permitted(c, dialog, sender, true);
  await c.query("SELECT pg_advisory_xact_lock(734854)");
  await purgeExpiredAttachments(c);
  const ids = [dialog, sender, nonce];
  const where = "dialog_id=$1 AND sender_id=$2 AND client_message_id=$3";
  const { rows } = await c.query(
    `SELECT id,bytes,ciphertext=$4 AS same FROM attachments WHERE ${where}`,
    [...ids, bytes],
  );
  if (rows.length) {
    const { id, bytes: size, same } = rows[0];
    check(same, 409);
    return { id, bytes: size };
  }
  check(
    !(await c.query(`SELECT 1 FROM messages WHERE ${where}`, ids)).rows.length,
    409,
  );
  await mediaQuota(c, sender, bytes.length);
  return (
    await c.query(
      `
    INSERT INTO attachments(dialog_id,sender_id,client_message_id,ciphertext)
    VALUES($1,$2,$3,$4) RETURNING id,bytes`,
      [...ids, bytes],
    )
  ).rows[0];
}

export function attachments(app, { pool, limit }, secured) {
  const root = "/api/v1/dialogs/:id/attachments";
  const active = new Set();
  const release = async (r) => {
    active.delete(r);
  };
  app.post(
    root,
    {
      bodyLimit: MAX_REQUEST,
      // Authenticate before buffering the large request. Never increase the
      // app-wide body limit for ordinary messages or account endpoints.
      onRequest: async (r, reply) => {
        await secured.preHandler(r, reply);
        limit("attach:" + r.user.id, 20);
        check(active.size < 2, 429);
        active.add(r);
      },
      onResponse: release,
      onTimeout: release,
      onRequestAbort: release,
    },
    async (r) => {
      const dialog = uuid(r.params.id),
        sender = r.user.id;
      const peer = await permitted(pool, dialog, sender);
      const nonce = uuid(r.body?.client_message_id);
      const keys = await pool.query(
        "SELECT armor FROM public_keys WHERE user_id IN ($1,$2)",
        [sender, peer],
      );
      check(keys.rows.length === 2, 409);
      const bytes = await unpack(
        r.body.body,
        keys.rows.map((key) => key.armor),
      );
      return transaction(pool, (c) => save(c, dialog, sender, nonce, bytes));
    },
  );

  app.get(root + "/:attachment", secured, async (r) => {
    limit("download:" + r.user.id, 120);
    const { rows } = await pool.query(
      `
      SELECT a.id,a.ciphertext FROM attachments a
      JOIN dialogs d ON d.id=a.dialog_id
      WHERE a.dialog_id=$1 AND a.id=$2 AND $3 IN (d.lo,d.hi)
        AND (a.message_id IS NULL OR EXISTS (SELECT FROM visible_messages x WHERE x.id=a.message_id AND NOT x.deleted)) AND (a.message_id IS NOT NULL OR (a.sender_id=$3 AND a.created_at>${age}))`,
      [uuid(r.params.id), uuid(r.params.attachment), r.user.id],
    );
    check(rows.length, 404);
    return { id: rows[0].id, body: encode(rows[0].ciphertext) };
  });
}

// All upload paths hold advisory lock 734854 through the insert.
export async function mediaQuota(c, owner, additional, feed = false) {
  const usage = await usageTotals(c, owner);
  check(
    Number(usage.personal) + additional <= USER_BYTES &&
      Number(usage.total) + additional <= TOTAL_BYTES &&
      (!feed || Number(usage.videos) + additional <= FEED_BYTES),
    413,
  );
}

async function usageTotals(c, owner) {
  const {
    rows: [usage],
  } = await c.query(
    `SELECT
  coalesce(sum(bytes) FILTER(WHERE sender_id=$1),0) AS personal,
  coalesce(sum(bytes),0) AS total,coalesce(sum(bytes) FILTER(WHERE is_feed),0) AS videos
  FROM (SELECT sender_id,bytes,false AS is_feed FROM attachments UNION ALL SELECT author,bytes,true FROM feed_posts UNION ALL SELECT author,bytes,true FROM stories UNION ALL SELECT owner,octet_length(media),false FROM saved_messages WHERE media IS NOT NULL) AS usage`,
    [owner],
  );

  return usage;
}
export async function capacityReport(pool) {
  const usage = await usageTotals(pool, null);
  const {
    rows: [accounts],
  } = await pool.query(`SELECT count(*)::int AS total,
 count(*) FILTER(WHERE u.username ~ '^test[0-9a-f]{12}$')::int AS synthetic_pattern,
 count(*) FILTER(WHERE u.username !~ '^test[0-9a-f]{12}$' AND v.user_id IS NOT NULL)::int AS verified_nonpattern
 FROM identities i JOIN users u ON u.id=i.user_id LEFT JOIN verified_email v ON v.user_id=u.id`);
  const mediaPercent = Math.ceil((Number(usage.total) * 100) / TOTAL_BYTES);
  const feedPercent = Math.ceil((Number(usage.videos) * 100) / FEED_BYTES);
  return {
    ...accounts,
    mediaPercent,
    feedPercent,
    nearLimit: Math.max(mediaPercent, feedPercent) >= 80,
  };
}
