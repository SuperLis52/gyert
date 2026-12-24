import argon from "argon2";
import { transaction } from "./db.js";
import { check, random, username, uuid, passwordOptions } from "./security.js";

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
  { pool, settings, limit, passwordWork, events, dummy },
) {
  const { digest, authorize } = settings;
  const sessionKey = (r) => digest("session", r.cookies[cookie] ?? "");
  async function authenticate(r) {
    const { rows } = await pool.query(
      `SELECT s.id AS session, s.expires_at,u.id,u.username
   FROM sessions s JOIN users u ON s.user_id=u.id WHERE s.digest=$1 AND s.expires_at>now()`,
      [sessionKey(r)],
    );
    check(rows[0], 401);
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
  function credentials(r) {
    limit("auth:" + r.ip, 15);
    const name = username(r.body?.username);
    const password = r.body?.password;
    check(
      typeof password === "string" &&
        password.isWellFormed() &&
        password.length >= 12 &&
        password.length <= 128 &&
        !password.includes("\0"),
    );
    limit("name:" + name, 8);
    return { name, password };
  }
  async function issue(r, reply, work) {
    const token = random();
    const { user, old } = await transaction(pool, async (c) => {
      const user = await work(c);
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
  app.post("/api/v1/auth/register", async (r, reply) => {
    const { name, password } = credentials(r);
    if (!settings.inviteOnly) {
      check(r.body.acceptTerms === true);
      limit("signup:" + r.ip, 6);
      limit("signup-global", 60);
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
      await c.query("UPDATE invites SET used_by=$1 WHERE id=$2", [
        user.id,
        rows[0].id,
      ]);
      return user;
    });
  });
  app.post("/api/v1/auth/login", async (r, reply) => {
    const { name, password } = credentials(r);
    const { rows } = await pool.query(
      "SELECT id,username,password_hash FROM users JOIN identities ON user_id=id WHERE username=$1",
      [name],
    );
    const ok = await passwordWork(() =>
      argon.verify(rows[0]?.password_hash ?? dummy, password),
    );
    check(ok && rows.length, 401);
    return issue(r, reply, async () => ({ id: rows[0].id, username: name }));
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
    const result = await pool.query(
      "DELETE FROM sessions WHERE user_id=$1 AND id=$2 RETURNING id",
      [r.user.id, id],
    );
    check(result.rows.length, 404);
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
  app.post("/api/v1/account/delete", secured, async (r) => {
    const user = r.user.id;
    const { rows } = await pool.query(
      "SELECT password_hash FROM identities WHERE user_id=$1",
      [user],
    );
    check(
      typeof r.body?.password === "string" &&
        rows.length &&
        (await passwordWork(() =>
          argon.verify(rows[0].password_hash, r.body.password),
        )),
      403,
    );
    const sessions = await transaction(pool, async (c) => {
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
      return (
        await c.query("DELETE FROM sessions WHERE user_id=$1 RETURNING id", [
          user,
        ])
      ).rows;
    });
    for (const s of sessions) events.revoke(s.id);
    return { ok: true };
  });
  return secured;
}
