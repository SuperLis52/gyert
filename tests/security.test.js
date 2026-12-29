import { test } from "node:test";
import assert from "node:assert/strict";
import {
  username,
  uuid,
  config,
  random,
  limits,
} from "../services/api/security.js";
test("canonical username and reserved names", () => {
  assert.equal(username("ALPha01"), "alpha01");
  for (const name of [
    "bad_1",
    "1test",
    "никто",
    "Admin",
    "GyertAI",
    "support",
    "аlpha",
    "x".repeat(33),
    [],
    null,
  ])
    assert.throws(() => username(name));
  assert.throws(() => uuid("1"));
});
test("fail closed and separate token purposes", () => {
  const env = {
    APP_ORIGIN: "https://test.invalid",
    SESSION_SECRET: random(),
    OWNER_SECRET: random(),
    INVITE_ONLY: "true",
  };
  const { digest, authorize } = config(env);
  assert.equal(authorize("Bearer " + env.OWNER_SECRET), true);
  assert.equal(authorize(""), false);
  assert.notEqual(digest("invite", "a"), digest("session", "a"));
  for (const patch of [
    { INVITE_ONLY: "unknown" },
    { APP_ORIGIN: "http://test.invalid" },
    { OWNER_SECRET: env.SESSION_SECRET },
  ])
    assert.throws(() => config({ ...env, ...patch }));
  const { limit } = limits();
  limit("x", 1);
  assert.throws(() => limit("x", 1));
});

test("13 allowlisted web assets contain no secret references or insecure transports", async () => {
  const { createApp } = await import("../services/api/app.js");
  const host = "alpha.invalid";
  const app = await createApp(
    {},
    {
      APP_ORIGIN: "https://" + host,
      SESSION_SECRET: random(),
      OWNER_SECRET: random(),
      INVITE_ONLY: "true",
    },
  );
  for (const url of [
    "/",
    "/vault.js",
    "/alpha1",
    "/style.css",
    "/app.js",
    "/media.js",
    "/people.js",
    "/presence.js",
    "/organizer.js",
    "/organizer.css",
    "/calls.js",
    "/actions.js",
    "/phone.js",
    "/sw.js",
    "/glass.css",
    "/manifest.webmanifest",
    "/rooms.js",
    "/rooms.css",
    "/people.css",
    "/state.js",
    "/ui.js",
    "/transport.js",
    "/ru.js",
    "/mark.svg",
  ]) {
    const res = await app.inject({ url, headers: { host } });
    assert.equal(res.statusCode, 200);
    assert.match(
      res.headers["content-security-policy"],
      /frame-ancestors 'none'/,
    );
    assert.doesNotMatch(
      res.body.replaceAll("http://www.w3.org/2000/svg", ""),
      /localhost|127\.0\.0\.1|http:\/\/|\bws:\/\/|DATABASE_URL|SESSION_SECRET|OWNER_SECRET|\.innerHTML/,
    );
  }
  const publicPage = await app.inject({ url: "/", headers: { host } });
  const adminPath = await app.inject({ url: "/admin", headers: { host } });
  assert.ok(
    adminPath.statusCode === 404 ||
      (adminPath.statusCode === 200 && adminPath.body === publicPage.body),
  );
  for (const url of [
    "/AGENTS.md",
    "/.env",
    "/.git/config",
    "/system/MASTER.md",
    "/services/api/app.js",
    "/api/v1/missing",
  ]) {
    assert.equal(
      (await app.inject({ url, headers: { host } })).statusCode,
      404,
    );
  }
  await app.close();
});

test("Aiven requires a CA and strict hostname verification", async () => {
  const { databaseOptions } = await import("../services/api/connection.js");
  const { rootCertificates } = await import("node:tls");
  const host = "gyert-test.aivencloud.com";
  const url = "postgres://" + host + ":12345/defaultdb?sslmode=require";
  assert.throws(() => databaseOptions(url, () => ""));
  const options = databaseOptions(url, (path) => {
    assert.equal(path, "/etc/secrets/ca.pem");
    return rootCertificates[0];
  });
  assert.equal(options.ssl.servername, host);
  assert.equal(options.ssl.rejectUnauthorized, true);
  assert.equal(new URL(options.connectionString).search, "");
});

test("existing service must not migrate the legacy database", async () => {
  const { serviceDatabase } = await import("../services/api/connection.js");
  const env = {
    RENDER_EXTERNAL_HOSTNAME: "gyert.onrender.com",
    DATABASE_URL: "postgres://legacy.invalid/db",
  };
  assert.throws(() => serviceDatabase(env));
  const dedicated = "postgres://alpha.invalid/db";
  assert.equal(
    serviceDatabase({ ...env, GYERT_DATABASE_URL: dedicated }).connectionString,
    dedicated,
  );
});

test("Render accepts a multiline CA without an external secret file", async () => {
  const { serviceDatabase } = await import("../services/api/connection.js");
  const { rootCertificates } = await import("node:tls");
  const env = {
    GYERT_DATABASE_URL: "postgres://unit.aivencloud.com/db?sslmode=require",
    GYERT_CA_PEM: rootCertificates[0],
  };
  const config = serviceDatabase(env);
  assert.equal(config.ssl.ca, env.GYERT_CA_PEM);
  assert.equal(config.ssl.rejectUnauthorized, true);
  assert.throws(() => serviceDatabase({ ...env, GYERT_CA_PEM: "invalid" }));
});

test("Frequency keeps reserved handles out of new registrations without locking out existing owners", async () => {
  const { username, lookupName } = await import("../services/api/security.js");
  const { catalog, handles, quote } = await import("../apps/client/catalog.js");
  assert.equal(catalog.length, 138);
  for (const name of handles) assert.throws(() => username(name));
  assert.equal(lookupName("RAZRAB"), "razrab");
  assert.equal(quote(4999), null);
  assert.deepEqual(quote(5000), { fee: 100, net: 2900 });
  assert.deepEqual(quote(10000), { fee: 200, net: 7800 });
});
