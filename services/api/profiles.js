import { mediaQuota } from "./attachments.js";
import { normalizePortrait } from "../../apps/client/portrait.js";
import argon from "argon2";
import { readKey, readMessage } from "openpgp";
import { check, lookupName, username, uuid } from "./security.js";
import { transaction } from "./db.js";

const fields = [
  "nickname",
  "bio",
  "avatar",
  "visibility",
  "allow_messages",
  "notify",
  "public_nickname",
];
const changed = { type: "profile.updated" };

const profileOptions = {
  visibility: ["everyone", "contacts", "nobody"],
  allow_messages: ["everyone", "contacts"],
  notify: ["all", "contacts", "none"],
};

function payload(body, allowed) {
  check(body && typeof body === "object" && !Array.isArray(body));
  const keys = Object.keys(body);
  check(keys.length && keys.every((k) => allowed.includes(k)));
  return body;
}

function cleanText(value, max, multiline = false) {
  check(typeof value === "string" && value.isWellFormed());
  const text = (
    multiline ? value.replace(/\r\n?/g, "\n").replaceAll("\t", " ") : value
  )
    .normalize("NFC")
    .trim();
  check(
    [...text].length <= max &&
      !/[\p{Cc}\p{Bidi_Control}]/u.test(
        multiline ? text.replaceAll("\n", "") : text,
      ),
  );
  return text;
}

export function avatar(value) {
  return value === null ? null : normalizePortrait(value);
}

function validatePatch(patch) {
  for (const key of Object.keys(patch)) {
    try {
      if (key === "nickname") patch[key] = cleanText(patch[key], 48);
      else if (key === "bio") patch[key] = cleanText(patch[key], 160, true);
      else if (key === "avatar") patch[key] = avatar(patch[key]);
      else if (key === "public_nickname")
        check(typeof patch[key] === "boolean");
      else check(profileOptions[key].includes(patch[key]));
    } catch (error) {
      if (error.statusCode === 400 || error.statusCode === 413)
        error.profileField = key;
      throw error;
    }
  }
}

async function privateEnvelope(pool, owner, value, max = 130000) {
  if (value === null || value === undefined) return;
  check(
    typeof value === "string" &&
      value.length >= 200 &&
      value.length <= max &&
      /^[\x20-\x7e\r\n]+$/.test(value),
  );
  check(
    value.startsWith("-----BEGIN PGP MESSAGE-----") &&
      value.trimEnd().endsWith("-----END PGP MESSAGE-----"),
  );
  const { rows } = await pool.query(
    "SELECT armor FROM public_keys WHERE user_id=$1",
    [owner],
  );
  check(rows.length, 409);
  try {
    const message = await readMessage({ armoredMessage: value });
    const ids = message.getEncryptionKeyIDs();
    check(
      ids.length === 1 &&
        message.packets.length === 2 &&
        message.packets[1].constructor.tag === 18,
    );
    const pub = await readKey({ armoredKey: rows[0].armor });
    const key = await pub.getEncryptionKey();
    check(key.getKeyID().equals(ids[0]));
  } catch {
    check(false);
  }
}

async function own(c, id) {
  const { rows } = await c.query(
    `
    SELECT u.id,u.username,n.number::text AS number,coalesce(p.nickname,'') nickname,coalesce(p.bio,'') bio,
      p.avatar,coalesce(p.public_nickname,false) public_nickname,coalesce(p.visibility,'contacts') visibility,
      coalesce(p.allow_messages,'everyone') allow_messages,coalesce(p.notify,'all') notify
    FROM users u JOIN identities i ON i.user_id=u.id
    JOIN account_numbers n ON n.user_id=u.id LEFT JOIN profiles p ON p.user_id=u.id WHERE u.id=$1`,
    [id],
  );
  check(rows.length, 401);
  return rows[0];
}

// Only the profile owner's choice to add the viewer can grant contacts-only
// access. The viewer's own address book is used independently for local overrides.
async function directory(pool, viewer, scope, id) {
  const single = scope === "single";
  const where = single
    ? "u.id=$2"
    : scope === "contacts"
      ? "book.peer IS NOT NULL"
      : "(book.peer IS NOT NULL OR EXISTS (SELECT 1 FROM members WHERE user_id=$1 AND peer_id=u.id))";
  const { rows } = await pool.query(
    `
    SELECT u.id,u.username,coalesce(p.nickname,pub.nickname,'') nickname,coalesce(p.bio,'') bio,coalesce(p.avatar,shared.avatar) avatar,
        book.peer IS NOT NULL AS contact ${single ? "" : ",book.private_avatar"}
    FROM users u JOIN identities i ON i.user_id=u.id
    LEFT JOIN contacts book ON book.owner=$1 AND book.peer=u.id
    LEFT JOIN profiles p ON p.user_id=u.id
      AND (p.user_id=$1 OR p.visibility='everyone' OR
        (p.visibility='contacts' AND EXISTS (SELECT 1 FROM contacts WHERE owner=u.id AND peer=$1)))
      AND NOT EXISTS (SELECT 1 FROM blocks WHERE (actor=$1 AND peer=u.id) OR (actor=u.id AND peer=$1))
    LEFT JOIN profiles shared ON shared.user_id=u.id AND shared.visibility='contacts'
      AND EXISTS(SELECT 1 FROM portrait_access WHERE owner=u.id AND viewer=$1)
      AND NOT EXISTS(SELECT 1 FROM blocks WHERE actor=$1 AND peer=u.id OR actor=u.id AND peer=$1)
    LEFT JOIN profiles pub ON pub.user_id=u.id AND pub.public_nickname AND NOT EXISTS (SELECT 1 FROM blocks WHERE (actor=$1 AND peer=u.id) OR (actor=u.id AND peer=$1))
    WHERE ${where}
    ORDER BY u.username`,
    single ? [viewer, id] : [viewer],
  );
  return rows;
}

// Called inside the message transaction after the idempotency check.
export async function mayMessage(c, sender, peer) {
  const { rows } = await c.query(
    `
    SELECT 1 FROM identities i LEFT JOIN profiles p ON p.user_id=i.user_id
    WHERE i.user_id=$2 AND $1<>$2
      AND (coalesce(p.allow_messages,'everyone')='everyone' OR
        EXISTS (SELECT 1 FROM contacts WHERE owner=$2 AND peer=$1))
      AND NOT EXISTS (SELECT 1 FROM blocks WHERE (actor=$1 AND peer=$2) OR (actor=$2 AND peer=$1))`,
    [sender, peer],
  );
  return rows.length === 1;
}

export async function removeProfiles(c, user) {
  await c.query("DELETE FROM contacts WHERE owner=$1 OR peer=$1", [user]);
  await c.query("DELETE FROM profiles WHERE user_id=$1", [user]);
}

// Serialize patches and quota checks for one owner while allowing concurrent
// references from another account. Never recreate rows after account removal.
async function locked(pool, owner, fn) {
  return transaction(pool, async (c) => {
    const { rows } = await c.query(
      "SELECT user_id FROM identities WHERE user_id=$1 FOR NO KEY UPDATE",
      [owner],
    );
    check(rows.length, 401);
    return fn(c);
  });
}

export function profiles(app, { pool, events, limit, passwordWork }, secured) {
  const profile = "/api/v1/profile",
    contacts = "/api/v1/contacts";

  // Notify only viewers whose directory could have changed, including when
  // the old permission has just been withdrawn. Never broadcast profile data.
  async function notify(owner, { visibility = [], peers = [] } = {}) {
    const viewers = [owner];
    if (peers.length || visibility.some((v) => v !== "nobody")) {
      const { rows } = await pool.query(
        `
        SELECT v.id FROM (
          SELECT peer_id AS id FROM members WHERE user_id=$1
          UNION SELECT owner FROM contacts WHERE peer=$1
        ) v
        WHERE NOT EXISTS (SELECT 1 FROM blocks WHERE
          (actor=$1 AND peer=v.id) OR (actor=v.id AND peer=$1))
          AND ($2 OR ($3 AND (EXISTS (SELECT 1 FROM contacts WHERE owner=$1 AND peer=v.id) OR EXISTS(SELECT 1 FROM portrait_access WHERE owner=$1 AND viewer=v.id)))
            OR (v.id=ANY($4::uuid[]) AND
              coalesce((SELECT visibility FROM profiles WHERE user_id=$1),'contacts')='contacts'))`,
        [
          owner,
          visibility.includes("everyone"),
          visibility.includes("contacts"),
          peers,
        ],
      );
      viewers.push(...rows.map((row) => row.id));
    }
    events.publish(viewers, changed);
  }

  app.post(
    profile + "/username",
    { ...secured, bodyLimit: 1024 },
    async (r) => {
      const owner = r.user.id;
      check(!["dev", "nik"].includes(r.user.username), 403);
      limit("rename:" + owner, 6);
      limit("rename-ip:" + r.ip, 15);
      const body = payload(r.body, ["username", "password"]);
      const next = username(body.username);
      const { password } = body;
      check(
        typeof password === "string" &&
          password.isWellFormed() &&
          password.length >= 12 &&
          password.length <= 128 &&
          !password.includes("\0"),
        403,
      );
      const {
        rows: [account],
      } = await pool.query(
        "SELECT password_hash FROM identities WHERE user_id=$1",
        [owner],
      );
      check(account, 401);
      check(
        await passwordWork(() => argon.verify(account.password_hash, password)),
        403,
      );
      try {
        await transaction(pool, async (c) => {
          const {
            rows: [current],
          } = await c.query(
            "SELECT password_hash FROM identities WHERE user_id=$1 FOR UPDATE",
            [owner],
          );
          check(current?.password_hash === account.password_hash, 401);
          const live = await c.query(
            "SELECT 1 FROM sessions WHERE user_id=$1 AND id=$2 AND expires_at>clock_timestamp() FOR UPDATE",
            [owner, r.user.session],
          );
          check(live.rows.length, 401);
          const update = await c.query(
            "UPDATE users SET username=$1 WHERE id=$2 AND username=$3 RETURNING id",
            [next, owner, r.user.username],
          );
          check(update.rows.length, 409);
          if (next !== r.user.username)
            await c.query("DELETE FROM frequency_trials WHERE seller=$1", [
              owner,
            ]);
        });
      } catch (error) {
        if (error.code === "23505") check(false, 409);
        throw error;
      }
      await notify(owner, { visibility: ["everyone"] });
      return { username: next };
    },
  );
  app.get(profile, secured, (r) => own(pool, r.user.id));
  app.post(profile, { ...secured, bodyLimit: 96000 }, async (r) => {
    const owner = r.user.id;
    limit("profile:" + owner, 24);
    const patch = payload(r.body, fields);
    validatePatch(patch);
    const { mine, visibility } = await locked(pool, owner, async (c) => {
      const previous = await own(c, owner);
      const value = { ...previous, ...patch };
      await c.query(
        `
        INSERT INTO profiles(user_id,nickname,bio,avatar,visibility,allow_messages,notify,public_nickname)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
        ON CONFLICT(user_id) DO UPDATE SET nickname=excluded.nickname,bio=excluded.bio,
          avatar=excluded.avatar,visibility=excluded.visibility,
          allow_messages=excluded.allow_messages,notify=excluded.notify,public_nickname=excluded.public_nickname`,
        [owner, ...fields.map((key) => value[key])],
      );
      const changedProfile = [
        "nickname",
        "bio",
        "avatar",
        "visibility",
        "public_nickname",
      ].some((key) => previous[key] !== value[key]);
      return {
        mine: value,
        visibility: changedProfile
          ? [
              previous.visibility,
              value.visibility,
              ...(previous.public_nickname || value.public_nickname
                ? ["everyone"]
                : []),
            ]
          : [],
      };
    });
    await notify(owner, { visibility });
    return mine;
  });
  app.get("/api/v1/profiles/:id", secured, async (r) => {
    limit("profiles:" + r.user.id, 90);
    const [person] = await directory(
      pool,
      r.user.id,
      "single",
      uuid(r.params.id),
    );
    check(person, 404);
    return person;
  });
  app.get(profile + "/portraits", secured, async (r) => {
    const { rows } = await pool.query(
      "SELECT a.viewer,u.username FROM portrait_access a JOIN users u ON a.viewer=u.id WHERE a.owner=$1 ORDER BY u.username",
      [r.user.id],
    );
    return rows;
  });
  app.post(profile + "/portraits", secured, async (r) => {
    const owner = r.user.id;
    const viewer = uuid(r.body?.viewer);
    limit("portrait:" + owner, 30);
    check(owner !== viewer && typeof r.body.enabled === "boolean");
    await locked(pool, owner, async (c) => {
      if (!r.body.enabled) {
        await c.query(
          "DELETE FROM portrait_access WHERE owner=$1 AND viewer=$2",
          [owner, viewer],
        );
        return;
      }
      const added = await c.query(
        `INSERT INTO portrait_access(owner,viewer) SELECT $1,id FROM users WHERE id=$2
         AND EXISTS(SELECT FROM identities WHERE user_id=$2)
         AND NOT EXISTS(SELECT FROM blocks WHERE actor=$1 AND peer=$2 OR actor=$2 AND peer=$1)
         AND (SELECT count(*) FROM portrait_access WHERE owner=$1)<100
         ON CONFLICT DO NOTHING`,
        [owner, viewer],
      );
      check(added.rowCount, 409);
    });
    events.publish([owner, viewer], changed);
    return { ok: true };
  });
  app.get(contacts, secured, (r) => directory(pool, r.user.id, "contacts"));
  app.get("/api/v1/directory", secured, (r) =>
    directory(pool, r.user.id, "directory"),
  );

  app.post(contacts, { ...secured, bodyLimit: 140000 }, async (r) => {
    const owner = r.user.id;
    limit("contact:" + owner, 45);
    const body = payload(r.body, ["peer_id", "private_avatar"]);
    const peer = uuid(body.peer_id);
    check(peer !== owner);
    const value = body.private_avatar;
    await privateEnvelope(pool, owner, value);
    const added = await locked(pool, owner, async (c) => {
      const { rows } = await c.query(
        `
        SELECT EXISTS(SELECT 1 FROM contacts WHERE owner=$1 AND peer=$2) AS saved,
        EXISTS(SELECT 1 FROM blocks WHERE (actor=$1 AND peer=$2) OR (actor=$2 AND peer=$1)) AS blocked
        FROM identities WHERE user_id=$2 FOR KEY SHARE`,
        [owner, peer],
      );
      check(rows.length, 404);
      check(!rows[0].blocked || rows[0].saved, 403);
      if (value) {
        const {
          rows: [size],
        } = await c.query(
          "SELECT coalesce(sum(octet_length(private_avatar)),0) AS bytes FROM contacts WHERE owner=$1 AND peer<>$2",
          [owner, peer],
        );
        check(Number(size.bytes) + value.length <= 2 * 1024 * 1024, 413);
      }
      await c.query(
        `
        INSERT INTO contacts(owner,peer,private_avatar) VALUES($1,$2,$3)
        ON CONFLICT(owner,peer) DO UPDATE SET private_avatar=
          CASE WHEN $4 THEN excluded.private_avatar ELSE contacts.private_avatar END`,
        [owner, peer, value ?? null, value !== undefined],
      );
      return !rows[0].saved;
    });
    await notify(owner, { peers: added ? [peer] : [] });
    return { ok: true };
  });
  app.delete(contacts + "/:id", secured, async (r) => {
    const owner = r.user.id,
      peer = uuid(r.params.id);
    limit("contact:" + owner, 45);
    const { rows } = await locked(pool, owner, (c) =>
      c.query(
        "DELETE FROM contacts WHERE owner=$1 AND peer=$2 RETURNING peer",
        [owner, peer],
      ),
    );
    if (rows.length) await notify(owner, { peers: [peer] });
    return { ok: true };
  });

  const savedPath = "/api/v1/saved";
  app.get(savedPath, secured, async (r) => {
    const after = r.query.after ?? "0";
    check(typeof after === "string" && /^\d{1,18}$/.test(after));
    limit("saved-read:" + r.user.id, 100);
    return (
      await pool.query(
        "SELECT seq::text AS cursor,id,armor FROM saved_messages WHERE owner=$1 AND seq>$2 ORDER BY seq LIMIT 40",
        [r.user.id, after],
      )
    ).rows;
  });
  app.get(savedPath + "/:id/file", secured, async (r) => {
    limit("saved-file:" + r.user.id, 40);
    const { rows } = await pool.query(
      "SELECT media AS body FROM saved_messages WHERE owner=$1 AND id=$2 AND media IS NOT NULL",
      [r.user.id, uuid(r.params.id)],
    );
    check(rows.length, 404);
    return rows[0];
  });
  app.post(savedPath, { ...secured, bodyLimit: 7900000 }, async (r) => {
    const owner = r.user.id;
    limit("saved-write:" + owner, 60);
    const {
      id,
      armor,
      media = null,
    } = payload(r.body, ["id", "armor", "media"]);
    const key = uuid(id);
    return locked(pool, owner, async (c) => {
      if (armor === null) {
        await c.query(
          "UPDATE saved_messages SET armor=NULL,media=NULL,seq=DEFAULT WHERE owner=$1 AND id=$2 AND armor IS NOT NULL",
          [owner, key],
        );
        return { ok: true };
      }
      check(typeof armor === "string" && armor.length <= 30000);
      await privateEnvelope(c, owner, armor);
      if (media !== null) {
        limit("saved-upload:" + owner, 12);
        check(typeof media === "string");
        await privateEnvelope(c, owner, media, 7500000);
      }
      const old = await c.query(
        "SELECT armor,media FROM saved_messages WHERE owner=$1 AND id=$2",
        [owner, key],
      );
      if (old.rowCount) {
        check(old.rows[0].armor === armor && old.rows[0].media === media, 409);
        return { ok: true };
      }
      if (media) {
        await c.query("SELECT pg_advisory_xact_lock(734854)");
        await mediaQuota(c, owner, media.length);
      }
      const quota = await c.query(
        "SELECT count(*) AS total FROM saved_messages WHERE owner=$1 AND armor IS NOT NULL",
        [owner],
      );
      check(Number(quota.rows[0].total) < 2000, 413);
      await c.query(
        "INSERT INTO saved_messages(owner,id,armor,media) VALUES($1,$2,$3,$4)",
        [owner, key, armor, media],
      );
      return { ok: true };
    });
  });
  for (const [path, table] of [
    [contacts + "/phone-book", "phone_books"],
    ["/api/v1/assistant/history", "assistant_history"],
  ]) {
    app.get(path, secured, async (r) => {
      const { rows } = await pool.query(
        `SELECT revision,armor FROM ${table} WHERE owner=$1`,
        [r.user.id],
      );
      return rows[0] ?? { revision: null, armor: null };
    });
    app.post(path, { ...secured, bodyLimit: 140000 }, async (r) => {
      const owner = r.user.id;
      limit(path + ":" + owner, table === "phone_books" ? 12 : 24);
      const { revision, armor } = payload(r.body, ["revision", "armor"]);
      if (revision !== null) uuid(revision);
      check(typeof armor === "string" || (armor === null && revision !== null));
      return locked(pool, owner, async (c) => {
        await privateEnvelope(c, owner, armor);
        const { rows } =
          armor === null
            ? await c.query(
                `DELETE FROM ${table} WHERE owner=$1 AND revision=$2 RETURNING NULL AS revision`,
                [owner, revision],
              )
            : revision === null
              ? await c.query(
                  `INSERT INTO ${table}(owner,armor) VALUES($1,$2) ON CONFLICT DO NOTHING RETURNING revision`,
                  [owner, armor],
                )
              : await c.query(
                  `UPDATE ${table} SET armor=$3, revision=gen_random_uuid() WHERE owner=$1 AND revision=$2 RETURNING revision`,
                  [owner, revision, armor],
                );
        check(rows.length, 409);
        return rows[0];
      });
    });
  }
  app.post(contacts + "/import", secured, async (r) => {
    const owner = r.user.id;
    limit("import:" + owner, 6);
    const { usernames } = payload(r.body, ["usernames"]);
    check(
      Array.isArray(usernames) &&
        usernames.length > 0 &&
        usernames.length <= 30,
    );
    const names = [
      ...new Set(
        usernames.map((name) => {
          check(typeof name === "string");
          return lookupName(name.replace(/^@/, ""));
        }),
      ),
    ];
    const { rows } = await locked(pool, owner, (c) =>
      c.query(
        `
      INSERT INTO contacts(owner,peer)
      SELECT $1,u.id FROM users u JOIN identities i ON i.user_id=u.id
      WHERE u.username=ANY($2::text[]) AND u.id<>$1
        AND NOT EXISTS (SELECT 1 FROM blocks WHERE (actor=$1 AND peer=u.id) OR (actor=u.id AND peer=$1))
      ON CONFLICT(owner,peer) DO NOTHING RETURNING peer`,
        [owner, names],
      ),
    );
    if (rows.length)
      await notify(owner, { peers: rows.map((row) => row.peer) });
    return { added: rows.length };
  });
}
