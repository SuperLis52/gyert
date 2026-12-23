// No traces/screenshots, no printing form values or request details.
import { chromium, firefox, expect } from "@playwright/test";
import { randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { t } from "../apps/client/ru.js";

const origin = process.env.APP_ORIGIN;
const ci =
  process.env.GITHUB_ACTIONS === "true" && origin === "https://localhost:9443";
const options = { ignoreHTTPSErrors: ci, colorScheme: "light" };
const timeout = 15000;
const random = () => randomBytes(18).toString("hex");
const user = () => ({
  username: "test" + random().slice(0, 12),
  password: random(),
});
const [a, b] = [user(), user()];
let stage = "target";
let one, two;
const problems = [];
function observe(page) {
  page.on("pageerror", () => problems.push("client"));
  page.on("request", (req) => {
    if (new URL(req.url()).origin !== origin) problems.push("origin");
  });
  page.on("websocket", (ws) => {
    if (ws.url() !== origin.replace("https:", "wss:") + "/api/v1/ws")
      problems.push("socket");
  });
}
async function invite(context, index) {
  if (!ci) return process.env["QA_INVITE_" + index];
  const res = await context.request.post(origin + "/api/v1/owner/invites", {
    headers: {
      Origin: origin,
      Authorization: "Bearer " + process.env.OWNER_SECRET,
      "X-Gyert": "1",
    },
    data: {},
    maxRedirects: 0,
  });
  assert.equal(res.status(), 201);
  return (await res.json()).code;
}
async function register(page, profile, index) {
  observe(page);
  await page.goto(origin, { timeout: 90000 });
  await expect(page.locator(".tabs")).toBeVisible();
  await expect(page.locator(".bubble")).toHaveCount(0);
  await page.locator(".tabs button").last().click();
  await expect(page.locator(".notice")).toHaveText(t.notice);
  const inputs = page.locator("form input");
  await inputs.nth(0).fill(profile.username);
  await inputs.nth(1).fill(profile.password);
  await inputs.nth(2).fill(await invite(page.context(), index));
  await inputs.nth(3).check();
  const opened = page.waitForEvent("websocket", { timeout });
  await page.locator("form button").click();
  await opened;
  await expect(page.locator("aside h1")).toHaveText(t.chats, { timeout });
}
async function find(page, peer) {
  await page.locator(".search input").fill("@" + peer.username);
  await page.locator(".search input").press("Enter");
  await page.locator(".match button").click();
  await expect(page.locator(".panel .notice")).toHaveText(t.notice);
}
async function send(page, value) {
  const box = page.locator("textarea");
  await box.fill(value);
  await box.press("Enter");
  await expect(
    page.locator(".mine:not(.pending)").filter({ hasText: value }),
  ).toHaveCount(1, { timeout });
}
async function run() {
  assert.ok(ci || /^https:\/\/gyert[a-z0-9-]*\.onrender\.com$/.test(origin));
  if (!ci) assert.ok(process.env.QA_INVITE_A && process.env.QA_INVITE_B);
  one = await chromium.launch();
  two = await firefox.launch();
  const ca = await one.newContext(options),
    cb = await two.newContext(options);
  let left = await ca.newPage(),
    right = await cb.newPage();
  stage = "01,02";
  await Promise.all([register(left, a, "A"), register(right, b, "B")]);
  stage = "04";
  await Promise.all([find(left, b), find(right, a)]);
  stage = "05";
  const value = "💬 <b>safe</b>\nline two";
  await send(left, value);
  await expect(right.locator(".bubble span")).toHaveText(value, { timeout });
  assert.equal(await right.locator(".bubble b").count(), 0);
  await send(right, "reply");
  await expect(left.locator(".bubble").last()).toContainText("reply", {
    timeout,
  });
  stage = "06";
  await ca.setOffline(true);
  await left.locator("textarea").fill("reconnect");
  await left.locator("textarea").press("Enter");
  await expect(left.locator(".pending button")).toBeVisible();
  await ca.setOffline(false);
  await expect(
    right.locator(".bubble").filter({ hasText: "reconnect" }),
  ).toHaveCount(1, { timeout });
  stage = "07";
  await right.close();
  for (let n = 0; n < 3; n++) await send(left, "offline-" + n);
  let again = await cb.newPage();
  observe(again);
  await again.goto(origin);
  await expect(again.locator(".row b")).toHaveText("3", { timeout });
  await again.locator(".row").click();
  await expect(again.locator(".bubble")).toHaveCount(6, { timeout });
  await expect(again.locator(".row b")).toHaveCount(0, { timeout });
  stage = "12";
  await left.locator("textarea").fill("keyboard");
  await left.locator("textarea").press("Shift+Enter");
  await expect(left.locator("textarea")).toHaveValue("keyboard\n");
  await left.locator("textarea").fill("");
  for (const width of [1440, 768, 390, 360]) {
    await left.setViewportSize({ width, height: width < 500 ? 580 : 850 });
    for (const selector of ["textarea", ".composer button", ".panel .icon"]) {
      await expect(left.locator(selector)).toBeInViewport({ ratio: 0.99 });
    }
    assert.ok(
      await left.evaluate(
        () =>
          globalThis.document.documentElement.scrollWidth <=
          globalThis.innerWidth,
      ),
    );
  }
  await left.locator(".panel .icon").click();
  await expect(left.locator("aside")).toBeVisible();
  await left.locator(".self .icon").first().click();
  await expect(left.locator("html")).toHaveAttribute("data-theme", "dark");
  await left.locator(".row").click();
  await expect(left.locator("textarea")).toBeVisible();
  if (ci) {
    stage = "10";
    await Promise.all([left.close(), again.close()]);
    const [{ id }] = await (
      await ca.request.get(origin + "/api/v1/dialogs")
    ).json();
    for (let n = 7; n <= 120; n++) {
      const saved = await ca.request.post(
        origin + "/api/v1/dialogs/" + id + "/messages",
        {
          headers: { Origin: origin, "X-Gyert": "1" },
          data: {
            body: "history-" + n,
            client_message_id: crypto.randomUUID(),
            testOnly: true,
          },
        },
      );
      assert.equal(saved.status(), 200);
    }
    left = await ca.newPage();
    observe(left);
    await left.goto(origin);
    await left.locator(".row").click();
    await expect(left.locator(".bubble")).toHaveCount(40);
    for (const count of [80, 120]) {
      const button = left.locator(".older");
      await button.scrollIntoViewIfNeeded();
      const anchor = left.locator(".bubble").first();
      const previous = await anchor.boundingBox();
      await button.click();
      await expect(left.locator(".bubble")).toHaveCount(count);
      const current = await left.locator(".bubble").nth(40).boundingBox();
      assert.ok(Math.abs(current.y - previous.y) < 3);
    }
    again = await cb.newPage();
    observe(again);
    await again.goto(origin);
  }
  stage = "11";
  if (ci) {
    execFileSync("docker", ["restart", "gyert-ci"]);
    await expect
      .poll(
        async () => {
          try {
            return (await ca.request.get(origin + "/readyz")).status();
          } catch {
            return 0;
          }
        },
        { timeout: 30000 },
      )
      .toBe(200);
  }
  await left.reload();
  await left.locator(".row").click();
  await expect(left.locator(".bubble")).toHaveCount(ci ? 40 : 6, { timeout });
  stage = "09,13";
  await again.locator(".selfname").click();
  await again.locator("dialog .danger").click();
  await expect(again.locator(".tabs")).toBeVisible({ timeout });
  assert.equal(
    (await cb.request.get(origin + "/api/v1/dialogs")).status(),
    401,
  );
  assert.deepEqual(problems, []);
  console.log("Browser checks passed");
}
try {
  await run();
} catch (error) {
  console.error(
    "Browser check failed",
    stage,
    error.name,
    error.stack
      ?.split("\n")
      .find((s) => s.trim().startsWith("at ") && s.includes("acceptance.js"))
      ?.match(/:\d+:\d+/)?.[0],
  );
  process.exitCode = 1;
} finally {
  await one?.close();
  await two?.close();
}
