import { stories } from "./stories.js";
import { avatar } from "./profiles.js";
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

export function feed(app, { pool, limit, events }, secured, asset) {
  const root = "/api/v1/feed";
  const pending = new Set();
  const done = async (r) => {
    pending.delete(r);
  };
  app.get(
    root + "/publishers",
    secured,
    async (r) =>
      (
        await pool.query(
          "SELECT id,title FROM rooms WHERE owner_id=$1 AND kind='channel' ORDER BY title,id",
          [r.user.id],
        )
      ).rows,
  );
  const upload = {
    bodyLimit: Math.ceil((MAX_FILE_BYTES * 4) / 3) + 58000,
    onRequest: async (r, reply) => {
      await secured.preHandler(r, reply);
      limit(
        (r.url.split("?")[0] === "/api/v1/stories"
          ? "stories-publish:"
          : "publish:") + r.user.id,
        8,
      );
      check(pending.size < 2, 429);
      pending.add(r);
    },
    onResponse: done,
    onTimeout: done,
    onRequestAbort: done,
  };
  stories(app, { pool, events, limit }, secured, upload, normalize, clean);
  app.post(root, upload, async (r) => {
    const user = r.user.id,
      nonce = uuid(r.body?.nonce),
      caption = clean(r.body?.caption),
      cover = avatar(r.body.cover ?? null),
      channel = r.body.channel == null ? null : uuid(r.body.channel);
    check(!cover || cover.length <= 48000, 413);
    if (channel)
      check(
        (
          await pool.query(
            "SELECT FROM rooms WHERE id=$1 AND kind='channel' AND owner_id=$2",
            [channel, user],
          )
        ).rows.length,
        403,
      );
    const { media, mime, duration } = await normalize(r.body.media);
    return transaction(pool, async (c) => {
      if (channel)
        check(
          (
            await c.query(
              "SELECT FROM rooms WHERE id=$1 AND kind='channel' AND owner_id=$2 FOR SHARE",
              [channel, user],
            )
          ).rows.length,
          403,
        );
      await c.query("SELECT pg_advisory_xact_lock(734854)");
      const { rows } = await c.query(
        "SELECT id,channel FROM feed_posts WHERE author=$1 AND nonce=$2",
        [user, nonce],
      );
      if (rows.length) {
        check(rows[0].channel === channel, 409);
        return { id: rows[0].id };
      }
      await mediaQuota(c, user, media.length, true);
      return (
        await c.query(
          "INSERT INTO feed_posts(author,nonce,caption,media,mime,duration,channel,cover) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id",
          [user, nonce, caption, media, mime, duration, channel, cover],
        )
      ).rows[0];
    });
  });
  app.get(root, secured, async (r) => {
    const {
      before = "9223372036854775807",
      scope = "all",
      post,
      publisher,
    } = r.query;
    check(
      typeof before === "string" &&
        /^(?:-[12]|[1-9][0-9]{0,18})$/.test(before) &&
        BigInt(before) <= 9223372036854775807n,
    );
    check(["all", "mine", "saved", "personal", "following"].includes(scope));
    if (publisher !== undefined && publisher !== "studio") uuid(publisher);
    const { rows } = await pool.query(
      `SELECT p.id,p.seq::text AS cursor,p.caption,p.duration,p.created_at,
     CASE WHEN p.channel IS NULL THEN u.username END AS username,
     coalesce(ch.verified,false) AS verified, CASE WHEN p.channel IS NOT NULL THEN ch.title WHEN p.studio IS NOT NULL THEN 'Gyert'
       WHEN v.public_nickname OR v.visibility='everyone' OR u.id=$1 THEN v.nickname ELSE '' END AS nickname,
     CASE WHEN $5::text IS NOT NULL THEN p.cover END AS cover,p.studio,p.channel,coalesce(p.channel,p.author)::text AS publisher,
     CASE p.studio WHEN 1 THEN 'Орбита' WHEN 2 THEN 'Дюны' END AS title,
     coalesce(p.author=$1,false) AS mine,
     (SELECT count(*)::int FROM feed_flags x WHERE x.post=p.id AND kind='like') AS likes,
     EXISTS(SELECT 1 FROM feed_flags x WHERE x.post=p.id AND x.actor=$1 AND kind='like') AS liked,
     EXISTS(SELECT 1 FROM feed_flags x WHERE x.post=p.id AND x.actor=$1 AND kind='save') AS saved,
     (SELECT count(*)::int FROM feed_comments c WHERE c.post=p.id AND NOT EXISTS(SELECT 1 FROM blocks WHERE actor=$1 AND peer=c.author OR peer=$1 AND actor=c.author)) AS comments
     FROM feed_posts p LEFT JOIN rooms ch ON ch.id=p.channel LEFT JOIN users u ON u.id=p.author LEFT JOIN profiles v ON v.user_id=u.id
     WHERE ${visible} AND p.seq<$2 AND ($3::uuid IS NULL OR p.id=$3)
     AND ($5::text IS NULL OR coalesce(p.channel::text,p.author::text,'studio')=$5)
     AND ($4='all' OR ($4='following' AND (EXISTS(SELECT FROM room_members m WHERE m.user_id=$1 AND m.room_id=p.channel) OR (p.channel IS NULL AND EXISTS(SELECT FROM contacts co WHERE co.owner=$1 AND co.peer=p.author)))) OR
     ($4='personal' AND p.author IS DISTINCT FROM $1 AND (EXISTS(SELECT FROM room_members m WHERE m.user_id=$1 AND m.room_id=p.channel) OR EXISTS(SELECT FROM feed_flags ff JOIN feed_posts fp ON fp.id=ff.post WHERE ff.actor=$1 AND ff.kind IN ('like','save') AND fp.id<>p.id AND coalesce(fp.channel,fp.author)=coalesce(p.channel,p.author)) OR (SELECT count(*) FROM feed_flags pop WHERE pop.post=p.id AND pop.kind='like')>=2)) OR ($4='mine' AND p.author=$1) OR ($4='saved' AND EXISTS(SELECT 1 FROM feed_flags f WHERE f.post=p.id AND f.actor=$1 AND f.kind='save')))
     ORDER BY p.seq DESC LIMIT 13`,
      [
        r.user.id,
        before,
        post === undefined ? null : uuid(post),
        scope,
        publisher ?? null,
      ],
    );
    return {
      items: rows.slice(0, 12),
      next: rows.length > 12 ? rows[11].cursor : null,
    };
  });
  for (const n of [1, 2])
    app.get(root + "/studio/" + n, secured, async (r, reply) => {
      check(
        (
          await pool.query(
            `SELECT FROM feed_posts p WHERE p.studio=$2 AND ${visible}`,
            [r.user.id, n],
          )
        ).rows.length,
        404,
      );
      return asset("flow" + n + ".mp4", "video/mp4")(r, reply);
    });
  app.get(root + "/:id/video", secured, async (r, reply) => {
    limit("watch:" + r.user.id, 75);
    const { rows } = await pool.query(
      `SELECT p.media,p.mime,p.studio FROM feed_posts p WHERE p.id=$2 AND ${visible}`,
      [r.user.id, uuid(r.params.id)],
    );
    check(rows.length, 404);
    if (rows[0].studio)
      return asset("flow" + rows[0].studio + ".mp4", "video/mp4")(r, reply);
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
        `INSERT INTO feed_flags(actor,post,kind) SELECT $1,p.id,$3 FROM feed_posts p WHERE p.id=$2 AND ${visible} AND ($3<>'report' OR p.author IS DISTINCT FROM $1)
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
      `SELECT c.id,c.body,c.created_at,u.username,${authorName},(c.author=$1 OR coalesce(p.author=$1,false)) AS removable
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
