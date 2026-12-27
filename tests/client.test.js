import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { setImmediate as tick } from "node:timers/promises";
import { JSDOM } from "jsdom";
import { merge, outbox } from "../apps/client/state.js";
import { bubble } from "../apps/client/ui.js";
import { t } from "../apps/client/ru.js";

test("06 lost acknowledgement preserves the retry identifier and text", async () => {
  const sent = [];
  const box = outbox(
    async (path, body) => {
      sent.push({ path, body });
      if (sent.length === 1) throw Error();
    },
    () => {},
    async () => "ciphertext",
  );
  box.add("room", "one\ntwo");
  await tick();
  assert.equal(box.list("room")[0].busy, false);
  box.resume();
  await tick();
  assert.deepEqual(sent[0], sent[1]);
  assert.equal(box.list().length, 0);
  box.stop();
});
test("10 reconcile overlapping history and live responses", () => {
  const rows = Array.from({ length: 120 }, (_, i) => ({ id: i, seq: i + 1 }));
  assert.deepEqual(merge(rows.slice(50), rows.slice(0, 90)), rows);
});
test("05 render messages as inert text", () => {
  const dom = new JSDOM();
  globalThis.document = dom.window.document;
  const body = "<img src=x onerror=alert(1)>\n💬";
  const node = bubble({ body, sender_id: "a", created_at: Date.now() }, "a");
  assert.equal(node.querySelector("img"), null);
  assert.equal(node.querySelector("span").textContent, body);
  assert.ok(node.textContent.includes(t.accepted));
  dom.window.close();
});
test("01/12 registration warnings, validation and theme in an isolated DOM", async () => {
  const dom = new JSDOM(await readFile("apps/client/index.html", "utf8"), {
    url: "https://alpha.invalid",
  });
  for (const key of ["window", "document", "location", "localStorage"])
    globalThis[key] = dom.window[key];
  globalThis.matchMedia = () => ({ matches: false });
  globalThis.fetch = async (path) => {
    assert.equal(path, "/api/v1/me");
    return new Response("{}", { status: 401 });
  };
  await import("../apps/client/app.js");
  await tick();
  const { document } = dom.window;
  assert.equal(document.querySelector("form button").textContent, t.login);
  document.querySelector(".tabs button:last-child").click();
  assert.equal(document.querySelector(".notice"), null);
  assert.equal(document.querySelectorAll("footer a").length, 3);
  assert.equal(document.querySelector("[type=checkbox]").required, true);
  const inputs = document.querySelectorAll("input");
  inputs[0].value = "bad_1";
  inputs[1].value = crypto.randomUUID();
  document.querySelector("[type=checkbox]").checked = true;
  assert.equal(document.querySelector("form").checkValidity(), false);
  document.querySelector("[type=email]").value = "fixture@example.invalid";
  assert.equal(document.querySelector("form").checkValidity(), false);
  document.querySelector("[autocomplete=one-time-code]").value = "123456";
  document.querySelector("form").requestSubmit();
  assert.equal(inputs[0].value, "bad_1");
  assert.ok(document.body.textContent.includes(t.badName));
  document.querySelector(".corner button").click();
  assert.equal(document.documentElement.dataset.theme, "dark");
  assert.deepEqual(Object.keys(dom.window.localStorage), ["theme"]);
  dom.window.close();
});
test("legal pages and footer show the approved brand owner", async () => {
  const { footer, showDocument } = await import("../apps/client/legal.js");
  for (const path of ["/privacy", "/terms", "/legal", "/about"]) {
    const dom = new JSDOM("<main></main>", {
      url: "https://alpha.invalid" + path,
    });
    globalThis.document = dom.window.document;
    const document = dom.window.document;
    globalThis.location = dom.window.location;
    assert.ok(showDocument(document.querySelector("main")));
    assert.match(footer().textContent, /Brand owner · Ellis A\. G\. Zamotti/);
    assert.equal(
      document.body.textContent.includes("Елисей Замотаев"),
      path === "/privacy",
    );
    if (path != "/legal" && path != "/about")
      assert.match(document.querySelector("article").textContent, /шифрован/);
    const node = footer();
    assert.ok(
      node.textContent.includes(
        "© " + new Date().getFullYear() + " Gyert Etc. All rights reserved.",
      ),
    );
    assert.deepEqual(
      [...node.querySelectorAll("a")].map((a) => a.pathname),
      ["/privacy", "/terms", "/about"],
    );
    dom.window.close();
  }
});
