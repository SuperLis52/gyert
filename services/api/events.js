import { check, uuid } from "./security.js";

export function channel(pool) {
  const clients = new Map();
  const lastSeen = new Map();
  function detach(ws) {
    const u = clients.get(ws);
    clients.delete(ws);
    if (!u) return;
    lastSeen.set(u.session, {
      seen: Date.now(),
      until: +new Date(u.expires_at),
    });
  }
  function connected(session) {
    for (const [ws, user] of clients)
      if (user.session === session && ws.readyState === 1) return true;
    return false;
  }
  function presence(app, secured, { limit }) {
    // Older clients still use the session-era endpoint. Store the same account preference.
    app.get("/api/v1/presence", secured, async (r) => ({
      enabled: !(
        await pool.query(
          "SELECT 1 FROM privacy_exceptions WHERE owner=$1 AND peer=$1 AND hide_presence",
          [r.user.id],
        )
      ).rows.length,
    }));
    app.post("/api/v1/presence", secured, async (r) => {
      const enabled = r.body?.enabled;
      check(typeof enabled === "boolean");
      limit("presence-change:" + r.user.id, 20);
      await pool.query(
        "INSERT INTO privacy_exceptions(owner,peer,hide_presence) VALUES ($1,$1,$2) ON CONFLICT(owner,peer) DO UPDATE SET hide_presence=excluded.hide_presence",
        [r.user.id, !enabled],
      );
      return { enabled };
    });
    app.get("/api/v1/dialogs/:id/presence", secured, async (r) => {
      const dialog = uuid(r.params.id);
      const viewer = r.user;
      limit("presence-read:" + viewer.id, 60);
      const hidden = { status: "hidden" };

      // Only mutual contacts in this dialog, respecting blocks and revocation.
      const { rows } = await pool.query(
        `
        SELECT s.id FROM members m
         JOIN contacts a ON a.owner=m.user_id AND a.peer=m.peer_id
         JOIN contacts b ON b.owner=m.peer_id AND b.peer=m.user_id
         JOIN sessions s ON s.user_id=m.peer_id AND s.expires_at>now()
        WHERE m.user_id=$1 AND m.dialog_id=$2
          AND NOT EXISTS(SELECT 1 FROM privacy_exceptions x
            WHERE x.hide_presence AND x.owner IN (m.user_id,m.peer_id) AND x.peer IN (m.user_id,m.peer_id))
          AND NOT EXISTS(SELECT 1 FROM blocks WHERE
            (actor=m.user_id AND peer=m.peer_id) OR
            (actor=m.peer_id AND peer=m.user_id))
      `,
        [viewer.id, dialog],
      );

      let seen = 0;
      for (const row of rows) {
        const value = lastSeen.get(row.id);
        if (connected(row.id)) return { status: "online" };
        if (value?.seen) seen = Math.max(seen, value.seen);
      }
      return seen
        ? { status: "offline", last_seen: Math.floor(seen / 60000) * 60000 }
        : hidden;
    });
  }
  function close(ws, code) {
    detach(ws);
    ws.close(code);
    setTimeout(() => ws.terminate(), 1500).unref();
  }
  function send(ws, data) {
    if (ws.readyState !== 1) return;
    if (ws.bufferedAmount > 32768) return close(ws, 1013);
    ws.send(JSON.stringify(data));
  }
  let onRevoke;
  function revoke(id) {
    onRevoke?.(id);

    for (const [ws, user] of clients)
      if (user.session === id) {
        send(ws, { type: "session.revoked" });
        close(ws, 4001);
      }
    lastSeen.delete(id);
  }
  function publish(ids, event) {
    for (const [ws, user] of clients) {
      if (Date.now() >= +new Date(user.expires_at)) revoke(user.session);
      else if (ids.includes(user.id)) send(ws, event);
    }
  }
  const timer = setInterval(async () => {
    for (const [id, value] of lastSeen)
      if (value.until <= Date.now()) lastSeen.delete(id);
    if (!clients.size) return;
    const snapshot = new Map(clients);
    try {
      const { rows } = await pool.query(
        "SELECT id FROM sessions WHERE expires_at>now() AND id=ANY($1::uuid[])",
        [[...snapshot.values()].map((u) => u.session)],
      );
      const live = new Set(rows.map((r) => r.id));
      for (const [ws, user] of snapshot) {
        if (!clients.has(ws)) continue;
        if (!live.has(user.session)) {
          revoke(user.session);
          continue;
        }
        if (!user.active) {
          close(ws, 1001);
          continue;
        }
        user.active = false;
        ws.ping();
      }
    } catch {
      for (const ws of clients.keys()) close(ws, 1011);
    }
  }, 25000);
  timer.unref();
  function attach(app, secured) {
    app.get(
      "/api/v1/ws",
      {
        ...secured,
        websocket: true,
        preValidation: async (r) => {
          check(clients.size < 300, 429);
          check(r.headers.upgrade?.toLowerCase() === "websocket", 400);
        },
      },
      (ws, r) => {
        const user = { ...r.user, active: true };
        clients.set(ws, user);
        ws.on("pong", () => {
          user.active = true;
        });
        ws.on("message", () => close(ws, 1008));
        ws.on("error", () => detach(ws));
        ws.on("close", () => detach(ws));
      },
    );
  }
  function stop() {
    lastSeen.clear();
    clearInterval(timer);
    for (const ws of clients.keys()) close(ws, 1001);
  }
  return {
    onRevoke: (fn) => {
      onRevoke = fn;
    },
    publish,
    revoke,
    attach,
    stop,
    presence,
  };
}
