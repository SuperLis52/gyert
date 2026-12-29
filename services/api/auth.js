import { publishKey, validatedBackup } from "./keys.js";
import { removeProfiles } from "./profiles.js";
import argon from "argon2";
import { transaction } from "./db.js";
import {
  check,
  random,
  lookupName,
  username,
  uuid,
  passwordOptions,
} from "./security.js";

const cookie = "__Host-gyert";
const cookieOpts = {
  path: "/",
  httpOnly: true,
  secure: true,
  sameSite: "strict",
};
const lifetime = 7 * 86400;
export function auth(
  app,
  { pool, settings, limit, passwordWork, events, dummy, suspended },
  confirmEmail,
) {
  const { digest, authorize } = settings;
  const sessionKey = (r) => digest("session", r.cookies[cookie] ?? "");
  async function authenticate(r) {
    const { rows } = await pool.query(
      `SELECT s.id AS session, s.expires_at,u.id,u.username
   FROM sessions s JOIN users u ON s.user_id=u.id WHERE s.digest=$1 AND s.expires_at>now()`,
      [sessionKey(r)],
    );
    check(rows[0] && !suspended.has(rows[0].id), 401);
    r.user = rows[0];
    if (r.headers["x-gyert-user"])
      check(r.headers["x-gyert-user"] === r.user.id, 401);
    limit("u" + r.user.id, 360);
  }
  const secured = { preHandler: authenticate };
  const owner = {
    preHandler: async (r) => {
      check(settings.inviteOnly, 404);
      limit("owner:" + r.ip, 12);
      check(authorize(r.headers.authorization), 403);
    },
  };
  app.post("/api/v1/owner/invites", owner, async (r, reply) => {
    const code = random();
    const { rows } = await pool.query(
      "INSERT INTO invites(digest,expires_at) VALUES($1,now()+interval '48 hours') RETURNING id,expires_at",
      [digest("invite", code)],
    );
    return reply.code(201).send({ ...rows[0], code });
  });
  app.post("/api/v1/owner/revoke", owner, async (r) => {
    const result = await pool.query(
      "UPDATE invites SET revoked_at=now() WHERE id=$1 AND used_at IS NULL AND revoked_at IS NULL AND expires_at>now() RETURNING id",
      [uuid(r.body?.id)],
    );
    check(result.rows.length, 404);
    return { revoked: true };
  });
  function validPassword(password) {
    return (
      typeof password === "string" &&
      password.isWellFormed() &&
      password.length >= 12 &&
      password.length <= 128 &&
      !password.includes("\0")
    );
  }
  function credentials(r, login = false) {
    limit("auth:" + r.ip, 15);
    const name = (login ? lookupName : username)(r.body?.username);
    const password = r.body?.password;
    check(validPassword(password));
    limit("name:" + name, 8);
    return { name, password };
  }
  async function issue(r, reply, work) {
    const token = random();
    const { user, old } = await transaction(pool, async (c) => {
      const user = await work(c);
      check(!suspended.has(user.id), 401);
      const { rows } = await c.query(
        "DELETE FROM sessions WHERE digest=$1 RETURNING id",
        [sessionKey(r)],
      );
      await c.query(
        "INSERT INTO sessions(user_id,digest,expires_at) VALUES ($1,$2,now()+interval '7 days')",
        [user.id, digest("session", token)],
      );
      return { user, old: rows[0] };
    });
    if (old) events.revoke(old.id);
    reply.setCookie(cookie, token, { ...cookieOpts, maxAge: lifetime });
    return user;
  }
  function checkSalt(salt) {
    check(typeof salt === "string" && /^[a-f0-9]{64}$/.test(salt));
  }
  async function registration(c, id, salt) {
    if (salt !== undefined) {
      checkSalt(salt);
      await c.query("INSERT INTO key_sync(user_id,salt) VALUES($1,$2)", [
        id,
        salt,
      ]);
    }
  }
  app.post("/api/v1/auth/method", async (r) => {
    limit("method:" + r.ip, 30);
    const name = lookupName(r.body?.username);
    const { rows } = await pool.query(
      "SELECT k.salt FROM users u JOIN identities i ON i.user_id=u.id LEFT JOIN key_sync k ON k.user_id=u.id WHERE u.username=$1",
      [name],
    );
    return { salt: rows.length ? rows[0].salt : digest("login-salt", name) };
  });
  app.post("/api/v1/auth/register", async (r, reply) => {
    const { name, password } = credentials(r);
    check(
      ![
        "privacy",
        "terms",
        "legal",
        "about",
        "readyz",
        "healthz",
        "helpdesk",
        "station",
        "music",
        "phone",
        "gifts",
        "account",
        "accounts",
        "billing",
        "signin",
        "signup",
        "contact",
        "payments",
      ].includes(name),
    );
    if (!settings.inviteOnly) {
      check(r.body.acceptTerms === true);
      limit("signup:" + r.ip, 6);
      limit("signup-global", 60);
      const email = confirmEmail(r.body);
      check(
        email !== settings.nikEmail && email !== settings.founderEmail,
        403,
      );
      const hash = await passwordWork(() =>
        argon.hash(password, passwordOptions),
      );
      return issue(r, reply, async (c) => {
        const { rows } = await c.query(
          "INSERT INTO users(username) VALUES ($1) ON CONFLICT DO NOTHING RETURNING id,username",
          [name],
        );
        check(rows.length, 409);
        await c.query("INSERT INTO identities VALUES($1,$2)", [
          rows[0].id,
          hash,
        ]);
        await registration(c, rows[0].id, r.body.salt);
        {
          const saved = await c.query(
            "INSERT INTO verified_email VALUES($1,$2) ON CONFLICT DO NOTHING",
            [rows[0].id, email],
          );
          check(saved.rowCount, 409);
        }
        return rows[0];
      });
    }
    const invite = r.body.invite;
    check(
      typeof invite === "string" &&
        /^[a-zA-Z0-9_-]{43}$/.test(invite) &&
        r.body.testOnly === true,
    );
    const key = digest("invite", invite);
    return issue(r, reply, async (c) => {
      const { rows } = await c.query(
        "UPDATE invites SET used_at=now() WHERE digest=$1 AND used_at IS NULL AND revoked_at IS NULL AND expires_at>now() RETURNING id",
        [key],
      );
      check(rows.length, 403);
      const hash = await passwordWork(() =>
        argon.hash(password, passwordOptions),
      );
      const result = await c.query(
        "INSERT INTO users(username) VALUES ($1) ON CONFLICT DO NOTHING RETURNING id,username",
        [name],
      );
      const user = result.rows[0];
      check(user, 409);
      await c.query("INSERT INTO identities VALUES($1,$2)", [user.id, hash]);
      await registration(c, user.id, r.body.salt);
      await c.query("UPDATE invites SET used_by=$1 WHERE id=$2", [
        user.id,
        rows[0].id,
      ]);
      return user;
    });
  });
  // Verify with Argon2 before leasing a transaction. Then lock the identity
  // before any session rows and recheck the credentials under that lock.
  async function lockIdentity(c, id) {
    const { rows } = await c.query(
      "SELECT password_hash FROM identities WHERE user_id=$1 FOR UPDATE",
      [id],
    );
    check(rows.length, 401);
    return rows[0].password_hash;
  }
  async function lockSession(c, r) {
    const hash = await lockIdentity(c, r.user.id);
    const { rows } = await c.query(
      "SELECT id FROM sessions WHERE user_id=$1 AND id=$2 AND digest=$3 AND expires_at>clock_timestamp() FOR UPDATE",
      [r.user.id, r.user.session, sessionKey(r)],
    );
    check(rows.length, 401);
    return hash;
  }
  app.post("/api/v1/auth/login", async (r, reply) => {
    const { name, password } = credentials(r, true);
    const { rows } = await pool.query(
      "SELECT id,username,password_hash FROM users JOIN identities ON user_id=id WHERE username=$1",
      [name],
    );
    const ok = await passwordWork(() =>
      argon.verify(rows[0]?.password_hash ?? dummy, password),
    );
    check(ok && rows.length, 401);
    return issue(r, reply, async (c) => {
      const { id, password_hash } = rows[0];
      check((await lockIdentity(c, id)) === password_hash, 401);
      check(
        (await c.query("SELECT username FROM users WHERE id=$1", [id])).rows[0]
          ?.username === name,
        401,
      );
      return { id, username: name };
    });
  });
  app.get("/api/v1/account/email", secured, async (r) => {
    const result = await pool.query(
      "SELECT address, true AS verified FROM verified_email WHERE user_id=$1 UNION ALL SELECT address,false AS verified FROM pending_email WHERE user_id=$1",
      [r.user.id],
    );
    return result.rows[0] ?? { verified: false };
  });
  app.post("/api/v1/account/email", secured, async (r) => {
    check(["dev", "nik"].includes(r.user.username), 403);
    const email = confirmEmail(r.body);
    check(
      email ===
        (r.user.username === "dev" ? settings.founderEmail : settings.nikEmail),
      403,
    );
    return transaction(pool, async (c) => {
      const saved = await c.query(
        "INSERT INTO verified_email VALUES($1,$2) ON CONFLICT(user_id) DO UPDATE SET address=excluded.address WHERE verified_email.address=excluded.address RETURNING user_id",
        [r.user.id, email],
      );
      check(saved.rows.length, 409);
      await c.query(
        "DELETE FROM pending_email WHERE user_id=$1 AND address=$2",
        [r.user.id, email],
      );
      return { ok: true };
    });
  });
  app.get("/api/v1/key/sync", secured, async (r) => {
    const { rows } = await pool.query(
      "SELECT salt,armor FROM key_sync WHERE user_id=$1",
      [r.user.id],
    );
    return rows[0] ?? { salt: null, armor: null };
  });
  app.post("/api/v1/key/sync", secured, async (r) => {
    const id = r.user.id;
    limit("enable-sync:" + id, 6);
    const { password, credential, salt, armor } = r.body ?? {};
    checkSalt(salt);
    check(validPassword(password) && validPassword(credential));
    const initial = r.body?.publicKey;
    const existing =
      initial === undefined ? await validatedBackup(pool, id, armor) : null;
    const { rows } = await pool.query(
      "SELECT i.password_hash,k.salt FROM identities i LEFT JOIN key_sync k ON k.user_id=i.user_id WHERE i.user_id=$1",
      [id],
    );
    const prior = rows[0];
    check(prior, 401);
    const replacement = await passwordWork(async () => {
      check(await argon.verify(prior.password_hash, password), 403);
      if (prior.salt) {
        check(prior.salt === salt && credential === password, 409);
        return null;
      }
      return argon.hash(credential, passwordOptions);
    });
    return transaction(pool, async (c) => {
      check((await lockSession(c, r)) === prior.password_hash, 409);
      if (initial !== undefined) await publishKey(c, id, initial);
      const encrypted = existing ?? (await validatedBackup(c, id, armor));
      if (replacement)
        await c.query(
          "UPDATE identities SET password_hash=$2 WHERE user_id=$1",
          [id, replacement],
        );
      const result = await c.query(
        "INSERT INTO key_sync(user_id,salt,armor) VALUES($1,$2,$3) ON CONFLICT(user_id) DO UPDATE SET armor=excluded.armor WHERE key_sync.armor IS NULL AND key_sync.salt=excluded.salt",
        [id, salt, encrypted],
      );
      check(result.rowCount, 409);
      return { ok: true };
    });
  });
  app.get("/api/v1/me", secured, async ({ user }) => ({
    id: user.id,
    username: user.username,
  }));
  app.get(
    "/api/v1/sessions",
    secured,
    async ({ user }) =>
      (
        await pool.query(
          "SELECT id,created_at,expires_at,id=$1 AS current FROM sessions WHERE user_id=$2 AND expires_at>now() ORDER BY created_at DESC",
          [user.session, user.id],
        )
      ).rows,
  );
  async function revoke(r, reply, id) {
    await transaction(pool, async (c) => {
      await lockSession(c, r);
      const result = await c.query(
        "DELETE FROM sessions WHERE user_id=$1 AND id=$2 RETURNING id",
        [r.user.id, id],
      );
      check(result.rows.length, 404);
    });
    events.revoke(id);
    if (id === r.user.session) reply.clearCookie(cookie, cookieOpts);
    return { revoked: true };
  }
  app.delete("/api/v1/sessions/:id", secured, async (r, reply) =>
    revoke(r, reply, uuid(r.params.id)),
  );
  app.post("/api/v1/auth/logout", secured, async (r, reply) =>
    revoke(r, reply, r.user.session),
  );
  async function confirmedMutation(r, action) {
    const user = r.user.id;
    limit("confirm:" + user, 8);
    limit("confirm-ip:" + r.ip, 15);
    const { password, newPassword } = r.body ?? {};
    check(validPassword(password), 403);
    if (action === "password")
      check(validPassword(newPassword) && newPassword !== password);
    const { rows } = await pool.query(
      "SELECT password_hash FROM identities WHERE user_id=$1",
      [user],
    );
    check(rows.length, 401);
    const hash = rows[0].password_hash;
    const replacement = await passwordWork(async () => {
      check(await argon.verify(hash, password), 403);
      if (action === "password")
        return argon.hash(newPassword, passwordOptions);
    });
    const sessions = await transaction(pool, async (c) => {
      check((await lockSession(c, r)) === hash, 403);
      if (action === "delete") await removeAccount(c, user);
      if (action === "password") {
        const existing = await c.query(
          "SELECT salt FROM key_sync WHERE user_id=$1",
          [user],
        );
        if (existing.rowCount || r.body.sync) {
          const { salt, armor } = r.body.sync ?? {};
          checkSalt(salt);
          const encrypted = await validatedBackup(c, user, armor);
          await c.query(
            "INSERT INTO key_sync VALUES($1,$2,$3) ON CONFLICT(user_id) DO UPDATE SET salt=excluded.salt,armor=excluded.armor",
            [user, salt, encrypted],
          );
        }
      }
      if (action === "password")
        await c.query(
          "UPDATE identities SET password_hash=$2 WHERE user_id=$1",
          [user, replacement],
        );
      return (
        await c.query(
          "DELETE FROM sessions WHERE user_id=$1 AND ($2::uuid IS NULL OR id<>$2) RETURNING id, expires_at>clock_timestamp() AS active",
          [user, action === "delete" ? null : r.user.session],
        )
      ).rows;
    });
    for (const s of sessions) events.revoke(s.id);
    if (action === "delete") return { ok: true };
    return { revoked: sessions.filter((s) => s.active).length };
  }
  app.post("/api/v1/account/delete", secured, (r) =>
    confirmedMutation(r, "delete"),
  );
  app.post("/api/v1/account/password", secured, (r) =>
    confirmedMutation(r, "password"),
  );
  app.post("/api/v1/sessions/revoke-others", secured, (r) =>
    confirmedMutation(r, "revoke"),
  );
  return secured;
}

export async function removeAccount(c, user) {
  await removeProfiles(c, user);
  await c.query("DELETE FROM identities WHERE user_id=$1", [user]);
  await c.query("DELETE FROM public_keys WHERE user_id=$1", [user]);
  await c.query(
    "DELETE FROM read_cursors WHERE dialog_id IN (SELECT dialog_id FROM members WHERE user_id=$1)",
    [user],
  );
  await c.query(
    "DELETE FROM messages WHERE dialog_id IN (SELECT dialog_id FROM members WHERE user_id=$1)",
    [user],
  );
  await c.query("DELETE FROM dialogs WHERE $1 IN(lo,hi)", [user]);
  await c.query(
    "UPDATE users SET username='gone'||substr(replace(id::text,'-',''),1,28) WHERE id=$1",
    [user],
  );
}
