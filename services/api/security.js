import { handles } from "../../apps/client/catalog.js";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import argon from "argon2";
export const passwordOptions = {
  type: argon.argon2id,
  memoryCost: 65536,
  timeCost: 3,
  parallelism: 1,
};
export function check(value, statusCode = 400) {
  if (!value) throw Object.assign(Error("rejected"), { statusCode });
}
export function uuid(value) {
  check(
    typeof value === "string" &&
      /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value),
  );
  return value.toLowerCase();
}
function validName(value) {
  check(typeof value === "string" && /^[a-z][a-z0-9]{4,31}$/i.test(value));
  const name = value.toLowerCase();
  check(
    !name.startsWith("gyert") &&
      ![
        "www",
        "api",
        "web",
        "id",
        "ai",
        "auth",
        "admin",
        "support",
        "premium",
        "gems",
        "dev",
        "developers",
        "status",
        "assets",
        "owner",
        "system",
        "service",
        "administrator",
        "security",
        "settings",
        "official",
        "moderator",
        "login",
        "register",
        "gyrt",
        "render",
        "static",
        "messages",
        "chats",
        "helpdesk",
      ].includes(name),
  );
  return name;
}
export function username(value) {
  const name = validName(value);
  check(
    !handles.includes(name) &&
      ![
        "frequency",
        "wallet",
        "market",
        "auction",
        "gifts",
        "genesis",
        "verification",
        "payments",
        "exchange",
        "reports",
        "safety",
        "guard",
        "abuse",
        "appeal",
        "account",
        "assistant",
        "music",
        "business",
        "gyertbot",
        "translator",
        "translate",
        "updates",
        "channels",
        "notifications",
        "notification",
        "deleted",
      ].includes(name),
  );
  return name;
}
export const lookupName = (value) =>
  typeof value === "string" && /^(dev|nik)$/i.test(value)
    ? value.toLowerCase()
    : validName(value);
export function config(env) {
  const origin =
    env.APP_ORIGIN ||
    (env.RENDER_EXTERNAL_HOSTNAME && "https://" + env.RENDER_EXTERNAL_HOSTNAME);
  check(
    origin &&
      new URL(origin).origin === origin &&
      origin.startsWith("https://"),
  );
  const { SESSION_SECRET: secret, OWNER_SECRET: owner } = env;
  check(
    secret?.length >= 32 &&
      owner?.length >= 32 &&
      secret !== owner &&
      ["true", "false"].includes(env.INVITE_ONLY),
  );
  const digest = (kind, token) =>
    createHmac("sha256", secret)
      .update(kind + "|" + token)
      .digest("hex");
  const authorize = (value) =>
    timingSafeEqual(
      Buffer.from(digest("owner", value)),
      Buffer.from(digest("owner", "Bearer " + owner)),
    );
  return {
    founderEmail: env.GYERT_FOUNDER_EMAIL,
    nikEmail: env.GYERT_NIK_EMAIL,
    inviteOnly: env.INVITE_ONLY === "true",
    origin,
    host: new URL(origin).host,
    digest,
    authorize,
  };
}
export const random = () => randomBytes(32).toString("base64url");

// One small instance. Bound both cardinality and expensive concurrent hashes.
export function limits() {
  const hits = new Map();
  let reset = Date.now() + 60000;
  let hashing = 0;
  function limit(key, max) {
    if (Date.now() > reset) {
      hits.clear();
      reset = Date.now() + 60000;
    }
    const count = hits.get(key) ?? 0;
    check(count < max && (count || hits.size < 10000), 429);
    hits.set(key, count + 1);
  }
  async function passwordWork(fn) {
    check(hashing < 2, 429);
    hashing++;
    try {
      return await fn();
    } finally {
      hashing--;
    }
  }
  return { limit, passwordWork };
}
