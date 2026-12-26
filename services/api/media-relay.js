import { check } from "./security.js";
import { mayMessage } from "./profiles.js";

// One instance, one socket per accepted device. No persistence or retries.
export function mediaRelay(app, secured, { pool, events, limit }, active) {
  const sockets = new Set();
  const pairs = new Set();
  let remaining = 1024 ** 3;
  function close(c) {
    if (!pairs.delete(c)) return;
    for (const socket of c.media.values()) socket.close(1000);
    c.media.clear();
  }
  function allowed(c, user) {
    return (
      c?.receiver &&
      (user.id === c.from ? c.caller : c.receiver) === user.session &&
      Date.now() < Math.min(c.out, c.in, +new Date(user.expires_at))
    );
  }
  app.get(
    "/api/v1/calls/media",
    {
      ...secured,
      websocket: true,
      preValidation: async (r) =>
        check(r.headers.upgrade?.toLowerCase() === "websocket", 400),
      preHandler: async (r, reply) => {
        await secured.preHandler(r, reply);
        const c = active.get(r.user.id);
        limit("media:" + r.user.id, 8);
        check(allowed(c, r.user), 403);
        check(await mayMessage(pool, c.from, c.to), 403);
        check(sockets.size < 16 && remaining > 0, 429);
        r.mediaCall = c;
      },
    },
    (ws, r) => {
      const c = r.mediaCall,
        user = r.user;
      const peer = user.id === c.from ? c.to : c.from;
      sockets.add(ws);
      const timer = setTimeout(() => ws.terminate(), 17000);
      timer.unref();
      ws.on("error", () => ws.terminate());
      ws.on("close", () => {
        clearTimeout(timer);
        sockets.delete(ws);
        if (c.media?.get(user.id) === ws) close(c);
      });
      let joined = false,
        frames = 0,
        bytes = 0,
        start = Date.now();
      ws.on("message", (data, binary) => {
        if (ws.readyState !== 1) return;
        if (active.get(user.id) !== c || !allowed(c, user))
          return ws.close(1008);
        if (!joined) {
          if (binary || data.toString() !== c.id || c.media?.has(user.id))
            return ws.close(1008);
          if (!pairs.has(c) && pairs.size >= 4) return ws.close(1013);
          joined = true;
          pairs.add(c);
          c.media ??= new Map();
          c.media.set(user.id, ws);
          if (c.media.size === 1) {
            events.publish([peer], {
              type: "call",
              action: "bridge",
              id: c.id,
              chat: c.chat,
            });
          } else {
            for (const socket of c.media.values())
              if (socket.readyState === 1) socket.send("ready");
          }
          return;
        }
        const dest = c.media.get(peer);
        if (!binary || data.length < 80 || dest?.readyState !== 1)
          return ws.close(1008);
        clearTimeout(timer);
        if (Date.now() - start >= 1000) {
          start = Date.now();
          frames = bytes = 0;
        }
        bytes += data.length;
        if (++frames > 54 || bytes > 130 * 1024) return ws.close(1008);
        if (data.length > remaining) return ws.close(1013);
        if (dest.bufferedAmount > 65536) return;
        remaining -= data.length;
        dest.send(data, { binary: true });
      });
    },
  );
  events.onRevoke((session) => {
    for (const c of pairs)
      if (c.caller === session || c.receiver === session) close(c);
  });
  app.addHook("preClose", async () => {
    for (const socket of sockets) socket.terminate();
  });
  return close;
}
