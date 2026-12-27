import test from "node:test";
import assert from "node:assert/strict";
import { emailCodes } from "../services/api/email.js";
test("registration email codes expire after use or five mistakes", async () => {
  let issue, code;
  const verify = emailCodes(
    {
      get() {},
      post(path, fn) {
        issue = fn;
      },
    },
    { GYERT_RESEND_KEY: "test", GYERT_MAIL_FROM: "test@example.invalid" },
    { limit() {}, settings: { digest: (key, value) => key + value } },
    async (url, opt) => {
      code = JSON.parse(opt.body).text.match(/\d{6}/)[0];
      return { ok: true };
    },
  );
  const email = "person@example.invalid";
  await issue({ body: { email } });
  assert.equal(verify({ email, code }), email);
  assert.throws(() => verify({ email, code }));
  await issue({ body: { email } });
  for (let n = 0; n < 5; n++)
    assert.throws(() => verify({ email, code: "000000" }));
  assert.throws(() => verify({ email, code }));
});
