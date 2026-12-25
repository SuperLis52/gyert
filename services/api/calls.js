import { check, uuid } from "./security.js";
import { validateCipher } from "./keys.js";
import { mayMessage } from "./profiles.js";

// One instance: transient routing only. Never persist SDP, candidates or media.
export function calls(app, { pool, events, limit }, secured) {
  const active = new Map();
  function end(c) {
    active.delete(c.from);
    active.delete(c.to);
    events.publish([c.from, c.to], {
      type: "call",
      id: c.id,
      action: "end",
      chat: c.chat,
    });
  }
  const sweep = setInterval(() => {
    const now = Date.now();
    for (const c of active.values()) if (now > Math.min(c.out, c.in)) end(c);
  }, 5000);
  sweep.unref();
  app.addHook("onClose", async () => {
    clearInterval(sweep);
    active.clear();
  });
  app.post("/api/v1/dialogs/:id/call", secured, async (r) => {
    const chat = uuid(r.params.id),
      user = r.user.id,
      session = r.user.session;
    const { action, body } = r.body ?? {};
    const id = uuid(r.body?.id);
    limit("call:" + user, 50);
    check(["offer", "answer", "end", "ping"].includes(action));
    if (action === "offer") limit("dial:" + user, 8);
    const {
      rows: [row],
    } = await pool.query(
      "SELECT peer_id FROM members WHERE user_id=$1 AND dialog_id=$2",
      [user, chat],
    );
    check(row, 404);
    const peer = row.peer_id;
    if (action === "offer" || action === "answer") await validateCipher(body);
    const c = active.get(user);
    if (action !== "offer") check(c && c.chat === chat && c.id === id, 404);
    if (action !== "end") {
      const allowed = await mayMessage(pool, c?.from ?? user, c?.to ?? peer);
      check(allowed, 403);
      check(active.get(user) === c, 409);
    }
    const event = {
      type: "call",
      chat,
      id,
      action,
      sender: user,
      username: r.user.username,
    };
    const until = Date.now() + 45000;
    if (action === "offer") {
      check(!c && !active.has(peer), 409);
      check(active.size < 300, 429);
      const call = {
        from: user,
        to: peer,
        caller: session,
        chat,
        id,
        out: until,
        in: until,
      };
      active.set(user, call);
      active.set(peer, call);
      events.publish([peer], { ...event, body });
    } else {
      check(
        c.from === user
          ? c.caller === session
          : !c.receiver || c.receiver === session,
        403,
      );
      if (action === "answer") {
        check(c.to === user && !c.receiver, 409);
        const device = uuid(r.body.device);
        c.receiver = session;
        c.in = c.out = until;
        events.publish([peer], { ...event, body });
        events.publish([user], { ...event, action: "taken", device });
      } else if (action === "end") end(c);
      else {
        check(c.receiver, 409);
        if (user === c.from) c.out = until;
        else c.in = until;
      }
    }
    return { ok: true };
  });
}
