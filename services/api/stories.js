import { check, uuid } from "./security.js";
import { transaction } from "./db.js";
import { mediaQuota } from "./attachments.js";
import { avatar } from "./profiles.js";

// The publish-time allowlist can only shrink. Removing a contact or blocking
// either way also prevents downloading an item via an already known URL.
const mutual = `SELECT u.id,u.username FROM contacts a JOIN contacts b ON b.owner=a.peer AND b.peer=a.owner
 JOIN users u ON u.id=a.peer JOIN identities i ON i.user_id=u.id
 WHERE a.owner=$1 AND NOT EXISTS (SELECT FROM blocks WHERE actor=$1 AND peer=u.id OR actor=u.id AND peer=$1)`;
const direct = `SELECT u.id,u.username FROM members m JOIN users u ON u.id=m.peer_id JOIN identities i ON i.user_id=u.id
 WHERE m.user_id=$1 AND NOT EXISTS(SELECT FROM blocks WHERE actor=$1 AND peer=u.id OR actor=u.id AND peer=$1)
 AND EXISTS(SELECT FROM visible_messages WHERE dialog_id=m.dialog_id AND sender_id=m.user_id AND NOT deleted)
 AND EXISTS(SELECT FROM visible_messages WHERE dialog_id=m.dialog_id AND sender_id=m.peer_id AND NOT deleted)`;
const access = `FROM stories s LEFT JOIN story_audience v ON v.story=s.id AND v.viewer=$1
 WHERE s.expires_at>now() AND (s.author=$1 OR (v.viewer=$1 AND ((NOT v.direct AND s.author IN(SELECT id FROM (${mutual}) mutual)) OR (v.direct AND s.author IN(SELECT id FROM (${direct}) pair)))))`;
export function stories(
  app,
  { pool, events, limit },
  secured,
  upload,
  normalize,
  clean,
) {
  const root = "/api/v1/stories";
  const purge = () => pool.query("DELETE FROM stories WHERE expires_at<=now()");
  const timer = setInterval(() => purge().catch(() => {}), 60000);
  timer.unref();
  app.addHook("onClose", async () => clearInterval(timer));
  app.get(root + "/audience", secured, async (r) => {
    limit("story-contacts:" + r.user.id, 20);
    return (
      await pool.query(
        `SELECT id,username,bool_and(d) AS direct FROM (SELECT *,false d FROM (${mutual}) m UNION ALL SELECT *,true d FROM (${direct}) pair) choices GROUP BY id,username ORDER BY direct,username LIMIT 500`,
        [r.user.id],
      )
    ).rows;
  });
  app.post(root, upload, async (r) => {
    const owner = r.user.id,
      body = r.body ?? {},
      nonce = uuid(body.nonce);
    const { hours, audience } = body;
    check(
      [6, 12, 24, 48].includes(hours) &&
        Array.isArray(audience) &&
        audience.length > 0 &&
        audience.length <= 100,
    );
    const viewers = [...new Set(audience.map((id) => uuid(id)))];
    const caption = clean(body.caption);
    check(!(body.photo != null && body.video != null));
    let media = null,
      mime = null;
    if (body.photo != null) {
      media = Buffer.from(avatar(body.photo).split(",")[1], "base64");
      mime = "image/jpeg";
    } else if (body.video != null)
      ({ media, mime } = await normalize(body.video));
    check(media || caption);
    const result = await transaction(pool, async (c) => {
      await c.query("SELECT pg_advisory_xact_lock(734854)");
      const eligible = await c.query(mutual + " AND u.id=ANY($2::uuid[])", [
        owner,
        viewers,
      ]);
      const extra = viewers.filter(
        (id) => !eligible.rows.some((row) => row.id === id),
      );
      if (extra.length) {
        check(
          Array.isArray(body.direct) &&
            extra.every((id) => body.direct.includes(id)),
          403,
        );
        check(
          (await c.query(direct + " AND u.id=ANY($2::uuid[])", [owner, extra]))
            .rows.length === extra.length,
          403,
        );
      }
      await c.query("DELETE FROM stories WHERE expires_at<=now()");
      const existing = await c.query(
        "SELECT id,nonce FROM stories WHERE author=$1",
        [owner],
      );
      const duplicate = existing.rows.find((row) => row.nonce === nonce);
      if (duplicate) return { id: duplicate.id, created: false };
      check(existing.rows.length < 3, 409);
      await mediaQuota(c, owner, media?.length || 0, true);
      const {
        rows: [row],
      } = await c.query(
        "INSERT INTO stories(author,nonce,caption,media,mime,expires_at) VALUES($1,$2,$3,$4,$5,now()+$6*interval '1 hour') RETURNING id",
        [owner, nonce, caption, media, mime, hours],
      );
      await c.query(
        "INSERT INTO story_audience(story,viewer,direct) SELECT $1,id,id=ANY($3::uuid[]) FROM unnest($2::uuid[]) AS v(id)",
        [row.id, viewers, extra],
      );
      return { ...row, created: true };
    });
    if (result.created)
      events.publish([owner, ...viewers], { type: "stories.updated" });
    return { id: result.id };
  });
  app.get(root, secured, async (r) => {
    limit("stories:" + r.user.id, 45);
    return (
      await pool.query(
        `SELECT s.id,s.author,(SELECT username FROM users WHERE id=s.author) username, s.expires_at, v.seen ${access}
    ORDER BY (s.author=$1) DESC,s.created_at DESC LIMIT 150`,
        [r.user.id],
      )
    ).rows;
  });
  app.get(root + "/:id", secured, async (r) => {
    const user = r.user.id,
      id = uuid(r.params.id);
    limit("story:" + user, 65);
    const {
      rows: [item],
    } = await pool.query(
      `SELECT s.author,s.caption,s.mime,s.expires_at,v.liked,v.reaction,
    CASE WHEN s.author=$1 THEN (SELECT json_object_agg(reaction,total) FROM (SELECT reaction,count(*) AS total FROM story_audience WHERE story=s.id AND reaction IS NOT NULL GROUP BY reaction) x) END AS reactions,
    CASE WHEN s.author=$1 THEN (SELECT count(*)::int FROM story_audience WHERE story=s.id AND seen) END views,
    CASE WHEN s.author=$1 THEN (SELECT count(*)::int FROM story_audience WHERE story=s.id AND liked) END likes
     ${access} AND s.id=$2`,
      [user, id],
    );
    check(item, 404);
    return item;
  });
  app.get(root + "/:id/media", secured, async (r, reply) => {
    limit("story-file:" + r.user.id, 45);
    const {
      rows: [row],
    } = await pool.query(
      `SELECT s.media,s.mime ${access} AND s.id=$2 AND s.media IS NOT NULL`,
      [r.user.id, uuid(r.params.id)],
    );
    check(row, 404);
    return reply
      .header("Cross-Origin-Resource-Policy", "same-origin")
      .header("Content-Security-Policy", "default-src 'none'; sandbox")
      .type(row.mime)
      .send(Buffer.from(row.media));
  });
  app.post(root + "/:id", secured, async (r) => {
    limit("story-mark:" + r.user.id, 75);
    const liked = r.body?.liked,
      reaction = r.body?.reaction;
    check(
      reaction === undefined ||
        [null, "🔥", "😂", "👏", "😮", "🥰"].includes(reaction),
    );
    check(liked === undefined || typeof liked === "boolean");
    const result = await pool.query(
      `UPDATE story_audience SET seen=true,liked=coalesce($3,liked),reaction=CASE WHEN $4 THEN $5 ELSE reaction END
    WHERE viewer=$1 AND story=$2 AND EXISTS(SELECT 1 ${access} AND s.id=$2) RETURNING liked,reaction`,
      [
        r.user.id,
        uuid(r.params.id),
        liked ?? null,
        reaction !== undefined,
        reaction ?? null,
      ],
    );
    check(result.rows.length, 404);
    return result.rows[0];
  });
  app.delete(root + "/:id", secured, async (r) => {
    const owner = r.user.id,
      id = uuid(r.params.id);
    const result = await pool.query(
      `DELETE FROM stories WHERE id=$1 AND author=$2 RETURNING id,
    ARRAY(SELECT viewer FROM story_audience WHERE story=$1) viewers`,
      [id, owner],
    );
    check(result.rows.length, 404);
    events.publish([owner, ...result.rows[0].viewers], {
      type: "stories.updated",
    });
    return { ok: true };
  });
}
