import { check, uuid } from "./security.js";
import { transaction } from "./db.js";

function clean(raw, max, min = 1) {
  check(typeof raw === "string" && raw.isWellFormed());
  const value = raw.normalize("NFC").trim();
  check(
    [...value].length >= min &&
      [...value].length <= max &&
      !/[\p{Cc}\p{Bidi_Control}]/u.test(
        min === 1 ? value.replaceAll("\n", "") : value,
      ),
  );
  return value;
}

// $1 is always the authenticated viewer. No direct-message keys or bodies
// ever pass through these routes. Do not expose the subscriber list.
const summary = `SELECT r.id,r.title,r.kind,r.owner_id=$1 AS mine,u.username,
 EXISTS(SELECT FROM room_members WHERE room_id=r.id AND user_id=$1) AS joined,
 (SELECT count(*)::int FROM room_members WHERE room_id=r.id) AS members
 FROM rooms r JOIN users u ON u.id=r.owner_id
 WHERE NOT EXISTS (SELECT FROM blocks WHERE
 (actor=$1 AND peer=r.owner_id) OR (actor=r.owner_id AND peer=$1))`;

async function room(db, r, lock = false) {
  const id = uuid(r.params.id);
  // A concurrent leave may commit while this writer waits. Fetch membership
  // in a fresh READ COMMITTED statement once the room lock is held.
  if (lock) await db.query("SELECT FROM rooms WHERE id=$1 FOR UPDATE", [id]);
  const result = await db.query(summary + " AND r.id=$2", [r.user.id, id]);
  check(result.rows.length, 404);
  return result.rows[0];
}

export function rooms(app, { pool, limit }, secured) {
  const path = "/api/v1/rooms";
  app.get(path, secured, async (r) => {
    limit("room-list:" + r.user.id, 60);
    const q = r.query.q ?? "";
    check(typeof q === "string" && q.length <= 128 && !q.includes("\0"));
    return (
      await pool.query(
        summary +
          " AND strpos(lower(r.title),lower($2))>0 ORDER BY joined DESC,r.updated_at DESC LIMIT 100",
        [r.user.id, q.trim()],
      )
    ).rows;
  });
  app.post(path, secured, async (r) => {
    const user = r.user.id;
    limit("room-create:" + user, 8);
    const { title, kind } = r.body ?? {};
    check(["group", "channel"].includes(kind));
    return transaction(pool, async (db) => {
      await db.query(
        "SELECT FROM identities WHERE user_id=$1 FOR NO KEY UPDATE",
        [user],
      );
      check(
        (await db.query("SELECT count(*) FROM rooms WHERE owner_id=$1", [user]))
          .rows[0].count < 10,
        429,
      );
      const { rows } = await db.query(
        "INSERT INTO rooms(owner_id,kind,title) VALUES ($1,$2,$3) RETURNING id",
        [user, kind, clean(title, 64, 2)],
      );
      await db.query("INSERT INTO room_members VALUES ($1,$2)", [
        rows[0].id,
        user,
      ]);
      return rows[0];
    });
  });
  app.get(path + "/:id", secured, async (r) => {
    limit("room-view:" + r.user.id, 90);
    const info = await room(pool, r);
    const { rows } = await pool.query(
      `SELECT p.id,p.seq,p.author=$1 AS mine,p.body,p.created_at,u.username
 FROM room_posts p JOIN users u ON u.id=p.author
 WHERE room_id=$2 AND p.seq<$3 AND NOT EXISTS(SELECT FROM blocks WHERE
 (actor=$1 AND peer=p.author) OR (actor=p.author AND peer=$1))
 AND NOT EXISTS(SELECT FROM room_reports WHERE post_id=p.id AND actor=$1)
 ORDER BY seq DESC LIMIT 51`,
      [r.user.id, info.id, cursor(r.query.before)],
    );
    return {
      ...info,
      more: rows.length > 50,
      posts: rows.slice(0, 50).reverse(),
    };
  });
  app.post(path + "/:id", secured, async (r) => {
    const user = r.user.id;
    limit("room-write:" + user, 40);
    const { action, nonce, body, id } = r.body ?? {};
    return transaction(pool, async (db) => {
      const info = await room(db, r, true);
      const args = [info.id, user];
      if (action === "join")
        await db.query(
          "INSERT INTO room_members VALUES ($1,$2) ON CONFLICT DO NOTHING",
          args,
        );
      else if (action === "leave") {
        check(!info.mine, 403);
        await db.query(
          "DELETE FROM room_members WHERE room_id=$1 AND user_id=$2",
          args,
        );
      } else if (action === "send") {
        check(info.mine || (info.joined && info.kind === "group"), 403);
        const values = [...args, uuid(nonce), clean(body, 2000)];
        const result = await db.query(
          `INSERT INTO room_posts(room_id,author,nonce,body) VALUES($1,$2,$3,$4)
 ON CONFLICT DO NOTHING RETURNING id`,
          values,
        );
        if (!result.rows.length) {
          const old = await db.query(
            "SELECT id FROM room_posts WHERE room_id=$1 AND author=$2 AND nonce=$3 AND body=$4",
            values,
          );
          check(old.rows.length, 409);
          return old.rows[0];
        }
        await db.query(
          "UPDATE rooms SET updated_at=clock_timestamp() WHERE id=$1",
          [info.id],
        );
        return result.rows[0];
      } else if (action === "remove") {
        const result = await db.query(
          "DELETE FROM room_posts WHERE room_id=$1 AND (author=$2 OR $4) AND id=$3 RETURNING id",
          [...args, uuid(id), info.mine],
        );
        check(result.rows.length, 404);
      } else if (action === "report") {
        await db.query(
          "INSERT INTO room_reports(post_id,actor) SELECT id,$2 FROM room_posts WHERE room_id=$1 AND author<>$2 AND id=$3 ON CONFLICT DO NOTHING",
          [...args, uuid(id)],
        );
      } else check(false);
      return { ok: true };
    });
  });
}

function cursor(value) {
  if (value === undefined) return "9223372036854775807";
  check(typeof value === "string" && /^[1-9][0-9]{0,17}$/.test(value));
  return value;
}
