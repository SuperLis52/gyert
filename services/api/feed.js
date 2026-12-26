import { Worker } from "node:worker_threads";
import { check, uuid } from "./security.js";
import { transaction } from "./db.js";
import { MAX_FILE_BYTES, mediaQuota } from "./attachments.js";

const visible = `NOT EXISTS(SELECT 1 FROM blocks WHERE actor=$1 AND peer=p.author OR peer=$1 AND actor=p.author)
 AND NOT EXISTS(SELECT 1 FROM feed_flags f WHERE f.actor=$1 AND f.post=p.id AND f.kind='report')`;
const authorName = `CASE WHEN v.public_nickname OR v.visibility='everyone' OR u.id=$1 THEN v.nickname ELSE '' END AS nickname`;
function clean(value, required = false) {
  check(typeof value === "string" && value.isWellFormed());
  const body = value.normalize("NFC").trim();
  check(
    (!required || body.length > 0) &&
      [...body].length <= 500 &&
      !/[\p{Cc}\p{Bidi_Control}]/u.test(body.replaceAll("\n", "")),
  );
  return body;
}
async function normalize(encoded) {
  check(typeof encoded === "string" && encoded.length > 0);
  const bytes = Buffer.from(encoded, "base64");
  check(bytes.length <= MAX_FILE_BYTES, 413);
  check(bytes.toString("base64") === encoded);
  const result = await new Promise((resolve) => {
    const worker = new Worker(new URL("./feed-worker.js", import.meta.url), {
      workerData: bytes,
      resourceLimits: {
        maxOldGenerationSizeMb: 64,
        maxYoungGenerationSizeMb: 12,
      },
    });
    const timeout = setTimeout(() => worker.terminate(), 8000);
    worker.once("error", () => resolve(null));
    worker.once("exit", () => {
      clearTimeout(timeout);
      resolve(null);
    });
    worker.once("message", (m) => {
      resolve(m);
      worker.terminate();
    });
  });
  check(result?.media?.byteLength, 415);
  check(result.media.byteLength <= MAX_FILE_BYTES, 413);
  return { ...result, media: Buffer.from(result.media) };
}

export function feed(app, { pool, limit }, secured) {
  const root = "/api/v1/feed";
  const pending = new Set();
  const done = async (r) => {
    pending.delete(r);
  };
  app.post(
    root,
    {
      bodyLimit: Math.ceil((MAX_FILE_BYTES * 4) / 3) + 8192,
      onRequest: async (r, reply) => {
        await secured.preHandler(r, reply);
        limit("publish:" + r.user.id, 8);
        check(pending.size < 2, 429);
        pending.add(r);
      },
      onResponse: done,
      onTimeout: done,
      onRequestAbort: done,
    },
    async (r) => {
      const user = r.user.id,
        nonce = uuid(r.body?.nonce),
        caption = clean(r.body?.caption);
      const { media, mime, duration } = await normalize(r.body.media);
      return transaction(pool, async (c) => {
        await c.query("SELECT pg_advisory_xact_lock(734854)");
        const { rows } = await c.query(
          "SELECT id FROM feed_posts WHERE author=$1 AND nonce=$2",
          [user, nonce],
        );
        if (rows.length) return rows[0];
        await mediaQuota(c, user, media.length, true);
        return (
          await c.query(
            "INSERT INTO feed_posts(author,nonce,caption,media,mime,duration) VALUES($1,$2,$3,$4,$5,$6) RETURNING id",
            [user, nonce, caption, media, mime, duration],
          )
        ).rows[0];
      });
    },
  );
  app.get(root, secured, async (r) => {
    const { before = "9223372036854775807", scope = "all", post } = r.query;
    check(
      typeof before === "string" &&
        /^[1-9][0-9]{0,18}$/.test(before) &&
        BigInt(before) <= 9223372036854775807n,
    );
    check(["all", "mine", "saved"].includes(scope));
    const { rows } = await pool.query(
      `SELECT p.id,p.seq::text AS cursor,p.caption,p.duration,p.created_at,u.username,${authorName},p.author=$1 AS mine,
     (SELECT count(*)::int FROM feed_flags x WHERE x.post=p.id AND kind='like') AS likes,
     EXISTS(SELECT 1 FROM feed_flags x WHERE x.post=p.id AND x.actor=$1 AND kind='like') AS liked,
     EXISTS(SELECT 1 FROM feed_flags x WHERE x.post=p.id AND x.actor=$1 AND kind='save') AS saved,
     (SELECT count(*)::int FROM feed_comments c WHERE c.post=p.id AND NOT EXISTS(SELECT 1 FROM blocks WHERE actor=$1 AND peer=c.author OR peer=$1 AND actor=c.author)) AS comments
     FROM feed_posts p JOIN users u ON u.id=p.author LEFT JOIN profiles v ON v.user_id=u.id
     WHERE ${visible} AND p.seq<$2 AND ($3::uuid IS NULL OR p.id=$3)
     AND ($4='all' OR ($4='mine' AND p.author=$1) OR ($4='saved' AND EXISTS(SELECT 1 FROM feed_flags f WHERE f.post=p.id AND f.actor=$1 AND f.kind='save')))
     ORDER BY p.seq DESC LIMIT 13`,
      [r.user.id, before, post === undefined ? null : uuid(post), scope],
    );
    return {
      items: rows.slice(0, 12),
      next: rows.length > 12 ? rows[11].cursor : null,
    };
  });
  app.get(root + "/:id/video", secured, async (r, reply) => {
    limit("watch:" + r.user.id, 75);
    const { rows } = await pool.query(
      `SELECT p.media,p.mime FROM feed_posts p WHERE p.id=$2 AND ${visible}`,
      [r.user.id, uuid(r.params.id)],
    );
    check(rows.length, 404);
    return reply
      .header("Cross-Origin-Resource-Policy", "same-origin")
      .header("Content-Security-Policy", "default-src 'none'; sandbox")
      .type(rows[0].mime)
      .send(Buffer.from(rows[0].media));
  });
  app.delete(root + "/:id", secured, async (r) => {
    const result = await pool.query(
      "DELETE FROM feed_posts WHERE author=$1 AND id=$2 RETURNING id",
      [r.user.id, uuid(r.params.id)],
    );
    check(result.rows.length, 404);
    return { ok: true };
  });
  app.post(root + "/:id/flag", secured, async (r) => {
    const { kind, on } = r.body ?? {};
    check(
      ["like", "save", "report"].includes(kind) &&
        typeof on === "boolean" &&
        (kind !== "report" || on),
    );
    const args = [r.user.id, uuid(r.params.id), kind];
    if (on) {
      const result = await pool.query(
        `INSERT INTO feed_flags(actor,post,kind) SELECT $1,p.id,$3 FROM feed_posts p WHERE p.id=$2 AND ${visible} AND ($3<>'report' OR p.author<>$1)
       ON CONFLICT(post,actor,kind) DO UPDATE SET kind=excluded.kind RETURNING post`,
        args,
      );
      check(result.rows.length, 404);
    } else
      await pool.query(
        "DELETE FROM feed_flags WHERE actor=$1 AND post=$2 AND kind=$3",
        args,
      );
    return { ok: true };
  });
  app.get(root + "/:id/comments", secured, async (r) => {
    const { rows } = await pool.query(
      `SELECT c.id,c.body,c.created_at,u.username,${authorName},(c.author=$1 OR p.author=$1) AS removable
   FROM feed_comments c JOIN feed_posts p ON p.id=c.post JOIN users u ON u.id=c.author LEFT JOIN profiles v ON v.user_id=u.id
   WHERE p.id=$2 AND ${visible} AND NOT EXISTS(SELECT 1 FROM blocks WHERE actor=$1 AND peer=c.author OR peer=$1 AND actor=c.author)
   ORDER BY c.created_at DESC LIMIT 100`,
      [r.user.id, uuid(r.params.id)],
    );
    return rows;
  });
  app.post(root + "/:id/comments", secured, async (r) => {
    limit("comment:" + r.user.id, 20);
    const post = uuid(r.params.id),
      user = r.user.id,
      nonce = uuid(r.body?.nonce),
      body = clean(r.body?.body, true);
    return transaction(pool, async (c) => {
      check(
        (
          await c.query(
            `SELECT 1 FROM feed_posts p WHERE p.id=$2 AND ${visible} FOR UPDATE`,
            [user, post],
          )
        ).rows.length,
        404,
      );
      const existing = await c.query(
        "SELECT id,post,body FROM feed_comments WHERE author=$1 AND nonce=$2",
        [user, nonce],
      );
      if (existing.rows.length) {
        const old = existing.rows[0];
        check(old.post === post && old.body === body, 409);
        return { id: old.id };
      }
      const { rows } = await c.query(
        "INSERT INTO feed_comments(author,post,nonce,body) SELECT $1,$2,$3,$4 WHERE (SELECT count(*) FROM feed_comments WHERE post=$2)<100 RETURNING id",
        [user, post, nonce, body],
      );
      check(rows.length, 409);
      return rows[0];
    });
  });
  app.delete(root + "/:id/comments/:comment", secured, async (r) => {
    const { rows } = await pool.query(
      "DELETE FROM feed_comments c USING feed_posts p WHERE p.id=c.post AND c.post=$2 AND c.id=$3 AND (p.author=$1 OR c.author=$1) RETURNING c.id",
      [r.user.id, uuid(r.params.id), uuid(r.params.comment)],
    );
    check(rows.length, 404);
    return { ok: true };
  });
}
