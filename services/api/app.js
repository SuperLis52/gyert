import { emailCodes } from "./email.js";
import { assistant } from "./assistant.js";
import { feed } from "./feed.js";
import { frequency } from "./frequency.js";
import { expiry } from "./expiry.js";
import { calls } from "./calls.js";
import { rooms } from "./rooms.js";
import { profiles } from "./profiles.js";
import { attachments } from "./attachments.js";
import { keys } from "./keys.js";
import Fastify from "fastify";
import cookie from "@fastify/cookie";
import websocket from "@fastify/websocket";
import { readFile } from "node:fs/promises";
import argon from "argon2";
import { auth } from "./auth.js";
import { dialogs } from "./dialogs.js";
import { channel } from "./events.js";
import {
  check,
  config,
  limits,
  random,
  uuid,
  lookupName,
  passwordOptions,
} from "./security.js";
import { ready } from "./db.js";

export async function createApp(pool, env, deliver) {
  const settings = config(env);
  // Private operator configuration. Never use a mutable public handle as a ban key.
  const suspended = new Set(
    (env.GYERT_SUSPENDED_IDS || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
      .map(uuid),
  );
  const app = Fastify({
    logger: false,
    trustProxy: 1,
    bodyLimit: 32768,
    requestTimeout: 15000,
  });
  await app.register(cookie);
  await app.register(websocket, {
    options: { maxPayload: 16384, perMessageDeflate: false },
  });
  if (suspended.size)
    app.addHook("onReady", async () => {
      await pool.query("DELETE FROM sessions WHERE user_id = ANY($1::uuid[])", [
        [...suspended],
      ]);
    });
  const events = channel(pool);
  const deps = {
    suspended,
    pool,
    settings,
    events,
    ...limits(),
    dummy: await argon.hash(random(), passwordOptions),
  };
  app.addHook("preClose", async () => events.stop());
  app.addHook("onRequest", async (r, reply) => {
    const sub = /^([a-z][a-z0-9]{0,31})\.gyert\.ru(?::443)?$/i.exec(
      r.headers.host,
    );
    if (
      sub &&
      ["https://gyert.onrender.com", "https://gyert.ru"].includes(
        settings.origin,
      )
    ) {
      check(
        ["GET", "HEAD"].includes(r.method) &&
          r.url.split("?")[0] === "/" &&
          !r.headers.upgrade,
        403,
      );
      const handle = sub[1].toLowerCase();
      check(
        ![
          "send",
          "rsend",
          "download",
          "frequency",
          "privacy",
          "legal",
          "terms",
          "about",
        ].includes(handle),
        404,
      );
      try {
        lookupName(handle);
      } catch {
        check(false, 404);
      }
      return reply
        .header("Cache-Control", "no-store")
        .header("Referrer-Policy", "no-referrer")
        .redirect("https://gyert.ru/" + handle);
    }
    const host =
      settings.origin === "https://gyert.onrender.com" &&
      r.headers.host === "gyert.ru"
        ? "gyert.ru"
        : settings.host;
    const origin = "https://" + host;
    reply.headers({
      "Cache-Control": "no-store",
      "Content-Security-Policy":
        "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; manifest-src 'self'; worker-src 'self'; media-src 'self' blob:; connect-src 'self' wss://" +
        host +
        "; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "Strict-Transport-Security": "max-age=31536000",
      "Permissions-Policy": "camera=(self), microphone=(self), geolocation=()",
    });
    if (["/healthz", "/readyz"].includes(r.url)) return;
    check(r.headers.host === host, 403);
    // Loading the client on a shared network must not consume the API budget.
    const assetRequest =
      ["GET", "HEAD"].includes(r.method) &&
      !r.headers.upgrade &&
      !r.url.startsWith("/api/") &&
      /\.(?:js|css|mjs|png|svg|webmanifest)$/.test(r.url.split("?")[0]);
    deps.limit((assetRequest ? "asset-ip:" : "ip:") + r.ip, 900);
    if (r.headers.origin !== undefined) check(r.headers.origin === origin, 403);
    if (r.headers.upgrade || !["GET", "HEAD"].includes(r.method)) {
      check(r.headers.origin === origin, 403);
      if (!r.headers.upgrade)
        check(
          r.headers["x-gyert"] === "1" &&
            r.headers["content-type"]?.split(";")[0] === "application/json",
          403,
        );
    }
  });
  app.setErrorHandler((err, r, reply) => {
    const status =
      err.statusCode >= 400 && err.statusCode < 500 ? err.statusCode : 500;
    if (status === 500)
      console.error("request failed", r.routeOptions.url, err.name);
    const body = { error: status };
    if (r.routeOptions.url === "/api/v1/profile" && err.profileField)
      body.field = err.profileField;
    reply.code(status).send(body);
  });
  app.setNotFoundHandler((_, reply) => reply.code(404).send({ error: 404 }));
  app.get("/healthz", async () => ({ ok: true }));
  app.get("/readyz", async (_, reply) => {
    const ok = await ready(pool).catch(() => false);
    return reply.code(ok ? 200 : 503).send({ ok });
  });
  const secured = auth(app, deps, emailCodes(app, env, deps, deliver));
  dialogs(app, deps, secured);
  assistant(app, deps, secured);
  keys(app, deps, secured);
  calls(app, deps, secured, env);
  rooms(app, deps, secured);
  profiles(app, deps, secured);
  attachments(app, deps, secured);
  feed(app, deps, secured, asset);
  events.attach(app, secured);
  events.presence(app, secured, deps);
  expiry(app, deps, secured);
  function asset(name, mime) {
    return async (_, reply) =>
      reply
        .type(mime)
        .send(
          await readFile(new URL("../../apps/client/" + name, import.meta.url)),
        );
  }
  frequency(app, deps, secured, asset, env.GYERT_TEST_MARKET === "1");
  const page = asset("index.html", "text/html; charset=utf-8");
  app.get("/", page);
  app.get("/collection/developer", (_, reply) => reply.redirect("/"));
  app.get("/id/:number", async (r, reply) => {
    check(/^[1-9][0-9]{0,17}$/.test(r.params.number), 404);
    return page(r, reply);
  });
  app.get(
    "/manifest.webmanifest",
    asset("manifest.webmanifest", "application/manifest+json"),
  );
  for (const size of [192, 512])
    app.get(
      "/gyert-" + size + ".png",
      asset("gyert-" + size + ".png", "image/png"),
    );
  app.get(
    "/qr.mjs",
    asset(
      "../../node_modules/qrcode-generator/dist/qrcode.mjs",
      "text/javascript",
    ),
  );
  app.get(
    "/openpgp.mjs",
    asset("../../node_modules/openpgp/dist/openpgp.min.mjs", "text/javascript"),
  );
  app.get(
    "/openpgp-license",
    asset("../../node_modules/openpgp/LICENSE", "text/plain"),
  );
  for (const path of ["/privacy", "/terms", "/legal", "/about"])
    app.get(path, page);
  for (const path of ["/:username", "/u/:username"])
    app.get(path, async (r, reply) => {
      check(/^(?:dev|nik|[a-z][a-z0-9]{4,31})$/i.test(r.params.username), 404);
      return page(r, reply);
    });
  for (const file of [
    "app.js",
    "feed.js",
    "stories.js",
    "stories.css",
    "feed.css",
    "calls.js",
    "bridge.js",
    "voice-worklet.js",
    "organizer.js",
    "organizer.css",
    "presence.js",
    "calls.css",
    "actions.js",
    "actions.css",
    "phone.js",
    "sw.js",
    "glass.css",
    "people.js",
    "phonebook.js",
    "rooms.js",
    "people.css",
    "rooms.css",
    "media.js",
    "portrait.js",
    "legal.js",
    "vault.js",
    "state.js",
    "transport.js",
    "ru.js",
    "ui.js",
    "style.css",
    "mark.svg",
    "drift.svg",
  ]) {
    app.get(
      "/" + file,
      asset(
        file,
        file.endsWith(".js")
          ? "text/javascript; charset=utf-8"
          : file.endsWith(".svg")
            ? "image/svg+xml"
            : "text/css",
      ),
    );
  }
  return app;
}
