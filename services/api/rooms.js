import { randomBytes, createHash } from "node:crypto";
const hashToken = (value) => createHash("sha256").update(value).digest("hex");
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
const summary = `SELECT r.id,r.title,r.verified,r.kind,r.updated_at,
 EXISTS(SELECT FROM room_members WHERE room_id=r.id AND user_id=$1 AND moderator) AS moderator,r.owner_id=$1 AS mine,u.username,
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
  app.get(path + "/joined", secured, async (r) => {
    limit("joined:" + r.user.id, 40);
    return (
      await pool.query(
        `SELECT t.*,p.body,p.seq,p.created_at,
     (SELECT count(*)::int FROM room_posts x WHERE x.room_id=t.id AND x.seq>m.last_seen AND (x.author<>$1 OR x.bot_name IS NOT NULL)
     AND NOT EXISTS(SELECT FROM blocks WHERE actor=$1 AND peer=x.author OR actor=x.author AND peer=$1)
     AND NOT EXISTS(SELECT FROM room_reports WHERE actor=$1 AND post_id=x.id)) unread
     FROM (${summary}) t JOIN room_members m ON m.room_id=t.id AND m.user_id=$1
     LEFT JOIN LATERAL (SELECT left(x.body,120) body,x.seq,x.created_at FROM room_posts x WHERE x.room_id=t.id
     AND NOT EXISTS(SELECT FROM blocks WHERE actor=$1 AND peer=x.author OR actor=x.author AND peer=$1)
     AND NOT EXISTS(SELECT FROM room_reports WHERE actor=$1 AND post_id=x.id)
     ORDER BY x.seq DESC LIMIT 1) p ON true ORDER BY t.updated_at DESC LIMIT 100`,
        [r.user.id],
      )
    ).rows;
  });
  app.post("/api/v1/bots/send", async (r) => {
    const token = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(
      r.headers.authorization || "",
    );
    check(token, 401);
    const nonce = uuid(r.body?.nonce),
      body = clean(r.body?.text, 2000);
    return transaction(pool, async (db) => {
      const bot = (
        await db.query(
          "SELECT b.id,b.name,b.room_id,r.owner_id FROM room_bots b JOIN rooms r ON r.id=b.room_id WHERE b.token_hash=$1 FOR UPDATE OF r,b",
          [hashToken(token[1])],
        )
      ).rows[0];
      check(bot, 401);
      limit("bot-send:" + bot.room_id, 20);
      const values = [bot.room_id, bot.owner_id, nonce, body, bot.name];
      const result = await db.query(
        "INSERT INTO room_posts(room_id,author,nonce,body,bot_name) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING RETURNING id",
        values,
      );
      if (!result.rowCount) {
        const old = await db.query(
          "SELECT id FROM room_posts WHERE room_id=$1 AND author=$2 AND nonce=$3 AND body=$4 AND bot_name=$5",
          values,
        );
        check(old.rowCount, 409);
        return old.rows[0];
      }
      await db.query(
        "UPDATE rooms SET updated_at=clock_timestamp() WHERE id=$1",
        [bot.room_id],
      );
      return result.rows[0];
    });
  });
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
      await db.query(
        "INSERT INTO room_members(room_id,user_id) VALUES ($1,$2)",
        [rows[0].id, user],
      );
      return rows[0];
    });
  });
  app.get(path + "/:id/bots", secured, async (r) => {
    limit("bot-view:" + r.user.id, 40);
    const info = await room(pool, r);
    check(info.joined, 403);
    return {
      ...info,
      bots: (
        await pool.query(
          "SELECT id,name,greeting,commands,revision FROM room_bots WHERE room_id=$1 ORDER BY name",
          [info.id],
        )
      ).rows,
    };
  });
  app.get(path + "/:id", secured, async (r) => {
    limit("room-view:" + r.user.id, 90);
    const info = await room(pool, r);
    const q = r.query.q ?? "";
    check(typeof q === "string" && q.length <= 128 && !q.includes("\0"));
    const { rows } = await pool.query(
      `SELECT p.id,p.seq,p.bot_name,p.author=$1 AS mine,p.body,p.created_at,u.username,
 EXISTS(SELECT FROM room_pins WHERE post=p.id) AS pinned,
 (SELECT json_agg(x) FROM (
   SELECT emoji,count(*)::int AS total,bool_or(actor=$1) AS mine FROM room_reactions
   WHERE post=p.id AND NOT EXISTS(SELECT FROM blocks b WHERE
   (b.actor=$1 AND b.peer=room_reactions.actor) OR (b.peer=$1 AND b.actor=room_reactions.actor))
   GROUP BY emoji ORDER BY emoji) x) reactions
 FROM room_posts p JOIN users u ON u.id=p.author
 WHERE room_id=$2 AND p.seq<$3 AND NOT EXISTS(SELECT FROM blocks WHERE
 (actor=$1 AND peer=p.author) OR (actor=p.author AND peer=$1))
 AND NOT EXISTS(SELECT FROM room_reports WHERE post_id=p.id AND actor=$1)
 AND strpos(lower(p.body),lower($4))>0 ORDER BY seq DESC LIMIT 51`,
      [r.user.id, info.id, cursor(r.query.before), q.trim()],
    );
    return {
      ...info,
      moderators: info.mine
        ? (
            await pool.query(
              "SELECT username FROM room_members JOIN users ON users.id=user_id WHERE room_id=$1 AND moderator ORDER BY username",
              [info.id],
            )
          ).rows
        : [],
      hasBots:
        info.joined &&
        (
          await pool.query("SELECT FROM room_bots WHERE room_id=$1 LIMIT 1", [
            info.id,
          ])
        ).rowCount > 0,
      pin: (
        await pool.query(
          `SELECT p.id,p.body FROM room_pins x JOIN room_posts p ON p.id=x.post
           WHERE x.room=$2 AND p.room_id=$2
           AND NOT EXISTS(SELECT FROM blocks WHERE actor=$1 AND peer=p.author OR actor=p.author AND peer=$1)
           AND NOT EXISTS(SELECT FROM room_reports WHERE post_id=p.id AND actor=$1)`,
          [r.user.id, info.id],
        )
      ).rows[0],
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
      if (action === "read") {
        const seq = cursor(r.body.seq ?? "0");
        await db.query(
          "UPDATE room_members SET last_seen=greatest(last_seen,$3::bigint) WHERE room_id=$1 AND user_id=$2 AND EXISTS(SELECT FROM room_posts WHERE room_id=$1 AND seq=$3)",
          [...args, seq],
        );
        return { ok: true };
      }
      if (action === "moderator") {
        check(info.mine, 403);
        check(
          typeof r.body.enabled === "boolean" &&
            typeof r.body.username === "string",
        );
        const result = await db.query(
          "UPDATE room_members SET moderator=$3 WHERE room_id=$1 AND user_id<>$2 AND user_id=(SELECT id FROM users WHERE username=$4) RETURNING user_id",
          [
            ...args,
            r.body.enabled,
            r.body.username.toLowerCase().trim().replace(/^@/, ""),
          ],
        );
        check(result.rowCount, 404);
        return { ok: true };
      }
      if (action === "token") {
        check(info.mine, 403);
        check(typeof r.body.enabled === "boolean");
        const token = r.body.enabled
          ? randomBytes(32).toString("base64url")
          : null;
        const result = await db.query(
          "UPDATE room_bots SET token_hash=$3 WHERE room_id=$1 AND id=$2",
          [info.id, uuid(id), token ? hashToken(token) : null],
        );
        check(result.rowCount, 404);
        return { token };
      }
      if (action === "bot" || action === "delete-bot") {
        check(info.mine, 403);
        const version = r.body.revision;
        if (id !== undefined)
          check(Number.isSafeInteger(version) && version > 0, 400);
        if (action === "delete-bot") {
          const result = await db.query(
            "DELETE FROM room_bots WHERE room_id=$1 AND id=$2 AND revision=$3",
            [info.id, uuid(id), version],
          );
          check(result.rowCount, 409);
          return { ok: true };
        }
        const name = clean(r.body.name, 32, 2);
        const greeting = clean(r.body.greeting, 400);
        const commands = r.body.commands;
        check(
          Array.isArray(commands) &&
            commands.length > 0 &&
            commands.length <= 12,
        );
        const used = new Set();
        const values = commands.map((item) => {
          const command = clean(item?.command, 24, 2).toLowerCase();
          check(
            /^\/[a-zа-яё][a-zа-яё0-9_]*$/u.test(command) && !used.has(command),
          );
          used.add(command);
          return { command, answer: clean(item.answer, 800) };
        });
        const params = [info.id, name, greeting, JSON.stringify(values)];
        const bots = (
          await db.query("SELECT id,name FROM room_bots WHERE room_id=$1", [
            info.id,
          ])
        ).rows;
        check(
          !bots.some(
            (x) => x.id !== id && x.name.toLowerCase() === name.toLowerCase(),
          ),
          409,
        );
        if (id === undefined) {
          check(bots.length < 5, 409);
          return (
            await db.query(
              "INSERT INTO room_bots(room_id,name,greeting,commands) VALUES($1,$2,$3,$4) RETURNING id",
              params,
            )
          ).rows[0];
        }
        const result = await db.query(
          "UPDATE room_bots SET name=$2,greeting=$3,commands=$4,revision=revision+1 WHERE room_id=$1 AND id=$5 AND revision=$6",
          [...params, uuid(id), version],
        );
        check(result.rowCount, 409);
        return { id };
      }
      if (action === "join")
        await db.query(
          "INSERT INTO room_members(room_id,user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING",
          args,
        );
      else if (action === "leave") {
        check(!info.mine, 403);
        await db.query(
          "DELETE FROM room_members WHERE room_id=$1 AND user_id=$2",
          args,
        );
      } else if (action === "send") {
        check(
          info.mine || info.moderator || (info.joined && info.kind === "group"),
          403,
        );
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
      } else if (action === "react" || action === "pin") {
        check(
          action === "pin" ? info.mine || info.moderator : info.joined,
          403,
        );
        const post = uuid(id);
        const allowed = await db.query(
          `SELECT FROM room_posts p WHERE room_id=$1 AND id=$3
           AND NOT EXISTS(SELECT FROM blocks WHERE actor=$2 AND peer=p.author OR actor=p.author AND peer=$2)
           AND NOT EXISTS(SELECT FROM room_reports WHERE post_id=p.id AND actor=$2)`,
          [...args, post],
        );
        check(allowed.rows.length, 404);
        if (action === "pin") {
          check(typeof r.body.enabled === "boolean");
          if (r.body.enabled)
            await db.query(
              "INSERT INTO room_pins VALUES($1,$2) ON CONFLICT(room) DO UPDATE SET post=excluded.post",
              [info.id, post],
            );
          else
            await db.query("DELETE FROM room_pins WHERE room=$1 AND post=$2", [
              info.id,
              post,
            ]);
        } else {
          const emoji = r.body.emoji;
          if (emoji === null)
            await db.query(
              "DELETE FROM room_reactions WHERE post=$1 AND actor=$2",
              [post, user],
            );
          else {
            check(["❤️", "👍", "🔥", "😂", "👏", "😮"].includes(emoji));
            await db.query(
              "INSERT INTO room_reactions VALUES($1,$2,$3) ON CONFLICT(post,actor) DO UPDATE SET emoji=excluded.emoji",
              [post, user, emoji],
            );
          }
        }
      } else if (action === "remove") {
        const result = await db.query(
          "DELETE FROM room_posts WHERE room_id=$1 AND (author=$2 OR $4) AND id=$3 RETURNING id",
          [...args, uuid(id), info.mine || info.moderator],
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
