import { check } from "./security.js";
export function assistant(app, { limit, settings }, secured) {
  app.post("/api/v1/assistant", secured, async (r) => {
    limit("assistant:" + r.user.id, 10);
    const { text, recent } = r.body ?? {};
    check(
      typeof text === "string" &&
        text.trim() &&
        text.length <= 3000 &&
        Array.isArray(recent) &&
        recent.length <= 8 &&
        recent.every(
          (x) =>
            ["user", "assistant"].includes(x?.role) &&
            typeof x.content === "string",
        ),
    );
    const body = new URLSearchParams({
      temporary: "true",
      text,
      recent: JSON.stringify(recent),
    });
    try {
      const res = await fetch("https://gyertai.onrender.com/api/chat_text", {
        method: "POST",
        headers: {
          cookie:
            "__Host-gyertai-guest=" +
            Buffer.from(settings.digest("gyertai", r.user.id), "hex").toString(
              "base64url",
            ),
        },
        body,
        redirect: "error",
        signal: AbortSignal.timeout(65000),
      });
      const data = await res.json();
      if (res.status === 429) check(false, 429);
      check(res.ok && typeof data.reply === "string" && data.reply.length, 502);
      return { reply: data.reply.slice(0, 16000) };
    } catch (e) {
      check(false, e.statusCode === 429 ? 429 : 502);
    }
  });
}
