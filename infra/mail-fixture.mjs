import process from "node:process";
import { writeFile } from "node:fs/promises";
if (
  process.env.APP_ORIGIN !== "https://localhost:9443" ||
  process.env.GYERT_RESEND_KEY !== "fixture"
)
  throw Error("CI only");
globalThis.fetch = async (url, options) => {
  const { to, text } = JSON.parse(options.body);
  const match = /^(test[a-f0-9]+)@example\.invalid$/.exec(to[0]);
  if (!match || url !== "https://api.resend.com/emails")
    throw Error("Unexpected request");
  await writeFile("/tmp/" + match[1], text.match(/\d{6}/)[0], { mode: 0o600 });
  return { ok: true };
};
