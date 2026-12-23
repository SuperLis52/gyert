import { check } from "./security.js";

export function channel(pool) {
  const clients = new Map();
  function close(ws, code) {
    clients.delete(ws);
    ws.close(code);
    setTimeout(() => ws.terminate(), 1500).unref();
  }
  function send(ws, data) {
    if (ws.readyState !== 1) return;
    if (ws.bufferedAmount > 32768) return close(ws, 1013);
    ws.send(JSON.stringify(data));
  }
  function revoke(id) {
    for (const [ws, user] of clients)
      if (user.session === id) {
        send(ws, { type: "session.revoked" });
        close(ws, 4001);
      }
  }
  function publish(ids, event) {
    for (const [ws, user] of clients) {
      if (Date.now() >= +new Date(user.expires_at)) revoke(user.session);
      else if (ids.includes(user.id)) send(ws, event);
    }
  }
  const timer = setInterval(async () => {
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
        ws.on("error", () => clients.delete(ws));
        ws.on("close", () => clients.delete(ws));
      },
    );
  }
  function stop() {
    clearInterval(timer);
    for (const ws of clients.keys()) close(ws, 1001);
  }
  return { publish, revoke, attach, stop };
}
