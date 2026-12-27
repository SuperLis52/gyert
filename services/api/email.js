import { randomInt } from "node:crypto";
import { check } from "./security.js";
export function emailCodes(app, env, { limit, settings }, deliver = fetch) {
  const enabled = Boolean(
    env.GYERT_RESEND_KEY && env.GYERT_MAIL_FROM && !settings.inviteOnly,
  );
  const pending = new Map();
  function address(input) {
    check(
      typeof input === "string" &&
        input.length <= 254 &&
        /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(input),
    );
    return input.toLowerCase();
  }
  app.get("/api/v1/auth/options", async () => ({ email: enabled }));
  app.post("/api/v1/auth/code", async (r) => {
    check(enabled, 404);
    const email = address(r.body?.email);
    const now = Date.now();
    for (const [key, value] of pending)
      if (value.until <= now) pending.delete(key);
    limit("mail-ip:" + r.ip, 4);
    limit("mail-global", 8);
    check(
      pending.size < 300 &&
        (!pending.has(email) || pending.get(email).until - now <= 540000),
      429,
    );
    const code = String(randomInt(100000, 1000000));
    const entry = {
      sent: false,
      digest: settings.digest("email:" + email, code),
      until: now + 600000,
      left: 5,
    };
    pending.set(email, entry);
    try {
      const res = await deliver("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          Authorization: "Bearer " + env.GYERT_RESEND_KEY,
          "Content-Type": "application/json",
        },
        redirect: "error",
        signal: AbortSignal.timeout(9000),
        body: JSON.stringify({
          from: env.GYERT_MAIL_FROM,
          to: [email],
          subject: "Код регистрации Gyert",
          text:
            "Код подтверждения Gyert — " +
            code +
            ". Действует 10 минут. Никому его не сообщай.",
        }),
      });
      check(res.ok, 502);
      entry.sent = true;
    } catch {
      pending.delete(email);
      check(false, 502);
    }
    return { ok: true };
  });
  return (body) => {
    check(body?.email && body?.code, 403);
    check(enabled, 403);
    const email = address(body.email);
    const entry = pending.get(email);
    check(
      entry?.sent &&
        entry.until > Date.now() &&
        entry.left-- > 0 &&
        typeof body.code === "string" &&
        /^\d{6}$/.test(body.code) &&
        settings.digest("email:" + email, body.code) === entry.digest,
      403,
    );
    pending.delete(email);
    return email;
  };
}
