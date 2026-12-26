import { mediaRelay } from "./media-relay.js";
import { createHmac, randomUUID } from "node:crypto";
import { check, uuid } from "./security.js";
import { validateCipher } from "./keys.js";
import { mayMessage } from "./profiles.js";

// TURN REST (coturn use-auth-secret). The shared secret never leaves this process.
// Accept only TLS relay endpoints. Credentials are short-lived and pseudonymous.
export function relayFor(env, issueRequest = fetch) {
  const key = env.GYERT_CF_TURN_KEY_ID,
    token = env.GYERT_CF_TURN_TOKEN;
  if (key || token) {
    if (
      !/^[a-zA-Z0-9_-]{16,96}$/.test(key || "") ||
      !token ||
      env.GYERT_TURN_SECRET ||
      env.GYERT_TURN_URLS
    )
      throw Error("Invalid relay provider configuration");
    return async () => {
      const res = await issueRequest(
        "https://rtc.live.cloudflare.com/v1/turn/keys/" +
          key +
          "/credentials/generate-ice-servers",
        {
          method: "POST",
          headers: {
            Authorization: "Bearer " + token,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ ttl: 600 }),
          redirect: "error",
          signal: AbortSignal.timeout(3500),
        },
      );
      if (!res.ok) throw Error("TURN unavailable");
      const { iceServers } = await res.json();
      const grants = [iceServers]
        .flat()
        .filter((i) => i?.username && i.credential)
        .map((i) => ({
          ...i,
          urls: [i.urls]
            .flat()
            .filter(
              (url) =>
                typeof url === "string" &&
                /^turns:turn\.cloudflare\.com:(443|5349)(?:\?transport=tcp)?$/.test(
                  url,
                ),
            ),
        }));
      const grant = grants.find((i) => i.urls.length);
      if (!grant) throw Error("Missing TURN TLS");
      const urls = [
        ...new Set(
          grants
            .filter(
              (i) =>
                i.username === grant.username &&
                i.credential === grant.credential,
            )
            .flatMap((i) => i.urls),
        ),
      ];
      return { urls, username: grant.username, credential: grant.credential };
    };
  }
  const raw = env.GYERT_TURN_URLS,
    secret = env.GYERT_TURN_SECRET;
  if (!raw && !secret) return null;
  if (!raw || !secret || Buffer.byteLength(secret) < 32)
    throw Error("Invalid TURN configuration");
  const urls = raw.split(",").map((value) => value.trim());
  if (
    urls.length > 3 ||
    urls.some((url) => {
      const m =
        /^turns:([a-z0-9][a-z0-9.-]{0,251}[a-z0-9]):([1-9][0-9]{0,4})(?:\?transport=tcp)?$/i.exec(
          url,
        );
      return (
        !m ||
        Number(m[2]) > 65535 ||
        m[1]
          .split(".")
          .some(
            (part) =>
              !part ||
              part.length > 63 ||
              part.startsWith("-") ||
              part.endsWith("-"),
          )
      );
    })
  )
    throw Error("Invalid TURN configuration");
  return () => {
    const username = Math.floor(Date.now() / 1000) + 600 + ":" + randomUUID();
    const credential = createHmac("sha1", secret)
      .update(username)
      .digest("base64");
    return { urls, username, credential };
  };
}

// One instance. Keep the encrypted offer in RAM only until answer or expiry.
export function calls(
  app,
  { pool, events, limit },
  secured,
  env = process.env,
) {
  const relay = relayFor(env);
  const active = new Map();
  const closeMedia = mediaRelay(app, secured, { pool, events, limit }, active);
  function end(c) {
    closeMedia(c);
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
  app.get("/api/v1/calls/incoming", secured, async (r) => {
    const user = r.user.id;
    limit("call-incoming:" + user, 30);
    const c = active.get(user);
    if (c?.to !== user || !c.offer || c.in <= Date.now()) return {};
    const allowed = await mayMessage(pool, c.from, user);
    return allowed && active.get(user) === c && c.offer && c.in > Date.now()
      ? { offer: c.offer }
      : {};
  });
  // Recover a missed websocket answer only for the session that dialled.
  app.post("/api/v1/calls/answer", secured, async (r) => {
    const user = r.user.id;
    limit("answer:" + user, 36);
    const c = active.get(user);
    check(
      c?.from === user &&
        c.caller === r.user.session &&
        c.id === uuid(r.body?.id) &&
        Math.min(c.out, c.in) > Date.now(),
      404,
    );
    check(await mayMessage(pool, user, c.to), 403);
    check(active.get(user) === c, 404);
    return c.answer ? { answer: c.answer } : {};
  });
  app.post("/api/v1/dialogs/:id/ice", secured, async (r) => {
    const chat = uuid(r.params.id),
      user = r.user.id;
    limit("ice:" + user, 12);
    const {
      rows: [row],
    } = await pool.query(
      "SELECT peer_id FROM members WHERE user_id=$1 AND dialog_id=$2",
      [user, chat],
    );
    check(row, 404);
    const call = active.get(user);
    const answering =
      call?.to === user && call.chat === chat && call.id === r.body?.id;
    const peer = row.peer_id;
    check(
      await mayMessage(pool, answering ? peer : user, answering ? user : peer),
      403,
    );
    try {
      return { relay: relay ? await relay() : null };
    } catch {
      return { relay: null, unavailable: true };
    }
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
        offer: { ...event, body },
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
      events.publish([peer], call.offer);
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
        delete c.offer;
        c.in = c.out = until;
        c.answer = { ...event, body };
        events.publish([peer], c.answer);
        events.publish([user], { ...event, action: "taken", device });
      } else if (action === "end") end(c);
      else {
        check(c.receiver, 409);
        if (user === c.from) {
          c.out = until;
          delete c.answer;
        } else c.in = until;
      }
    }
    return { ok: true };
  });
}
