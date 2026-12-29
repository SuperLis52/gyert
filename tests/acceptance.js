import jsQR from "jsqr";
// No traces/screenshots, no printing form values or request details.
import { chromium, firefox, expect } from "@playwright/test";
import { randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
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
async function observe(page) {
  // Check URL at construction too, including sockets interrupted before handshake.
  await page.addInitScript(
    (expected) => {
      globalThis.WebSocket = new Proxy(globalThis.WebSocket, {
        construct(target, args) {
          if (
            ![expected, expected.slice(0, -2) + "calls/media"].includes(
              String(args[0]),
            )
          )
            throw Error("Unexpected WebSocket destination");
          return Reflect.construct(target, args);
        },
      });
    },
    origin.replace("https:", "wss:") + "/api/v1/ws",
  );
  page.on("pageerror", (error) => {
    const location = error.stack?.match(
      /(app|ui|vault|state|openpgp.min|transport)\.m?js:\d+:\d+/,
    )?.[0];
    problems.push("client " + stage + " " + error.name + " " + location);
    if (ci)
      console.log(
        "Browser exception",
        stage,
        error.name,
        location,
        error.message.replace(/[a-zA-Z0-9_-]{16,}/g, "...").slice(0, 120),
      );
  });
  page.on("request", (r) => {
    if (r.method() === "POST" && r.url().endsWith("/attachments")) {
      const upload = r.postDataJSON();
      if (
        Object.keys(upload).sort().join(",") !== "body,client_message_id" ||
        !upload.body.startsWith("-----BEGIN PGP MESSAGE-----") ||
        upload.body.includes("portrait.png")
      )
        problems.push("attachment plaintext");
    }
    if (r.method() === "POST" && r.url().endsWith("/messages")) {
      const payload = r.postDataJSON();
      if (
        Object.keys(payload)
          .filter((k) => !["ttl_seconds", "edit_of"].includes(k))
          .sort()
          .join(",") !==
          (payload.attachment_id
            ? "attachment_id,body,client_message_id,format"
            : "body,client_message_id,format") ||
        payload.format !== "openpgp-v1" ||
        !payload.body.startsWith("-----BEGIN PGP MESSAGE-----") ||
        payload.body.includes("<b>safe</b>")
      )
        problems.push("plaintext");
    }
  });
  page.on("request", (req) => {
    if (new URL(req.url()).origin !== origin) problems.push("origin");
  });
  page.on("websocket", (ws) => {
    const expected = origin.replace("https:", "wss:") + "/api/v1/ws";
    if (![expected, expected.slice(0, -2) + "calls/media"].includes(ws.url())) {
      const url = new URL(ws.url(), origin);
      if (ci)
        console.log(
          "socket mismatch",
          stage,
          url.protocol,
          url.hostname,
          url.port,
          url.pathname.slice(0, 40),
        );
      problems.push("socket");
    }
  });
}
async function register(page, profile) {
  await observe(page);
  await page.goto(origin, { timeout: 90000 });
  await expect(page.locator(".tabs")).toBeVisible();
  await expect(page.locator(".bubble")).toHaveCount(0);
  await page.locator(".tabs button").last().click();
  await expect(page.locator("footer a")).toHaveCount(3);
  const inputs = page.locator("form input");
  await inputs.nth(0).fill(profile.username);
  await inputs.nth(1).fill(profile.password);

  if (!ci) throw Error("Registration requires isolated CI mailbox");
  await page
    .locator("input[type=email]")
    .fill(profile.username + "@example.invalid");
  await page.getByText("Получить код", { exact: true }).click();
  await expect(page.getByText(/Проверь почту/)).toBeVisible();
  const code = execFileSync(
    "docker",
    ["exec", "gyert-ci", "cat", "/tmp/" + profile.username],
    { encoding: "utf8" },
  );
  await page.locator("input[autocomplete=one-time-code]").fill(code);
  await page.locator("input[type=checkbox]").check();
  const opened = page.waitForEvent("websocket", { timeout });
  await page.locator("form button[type=submit]").click();
  const socket = await opened;
  assert.ok(socket.url() === origin.replace("https:", "wss:") + "/api/v1/ws");
  await expect(page.locator("aside h1")).toHaveText(t.chats, { timeout });
}
async function find(page, peer) {
  await page.locator(".search input").fill("@" + peer.username);
  await page.locator(".search input").press("Enter");
  await page.locator(".match button").click();
  await expect(page.locator(".composer button[type=submit]")).toBeEnabled({
    timeout,
  });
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

  one = await chromium.launch({
    args: ci
      ? [
          "--use-fake-device-for-media-stream",
          "--use-fake-ui-for-media-stream",
          "--disable-features=WebRtcHideLocalIpsWithMdns",
        ]
      : [],
  });
  const profile = !ci && process.env.GYERT_FIREFOX_PROFILE;
  two = profile
    ? await firefox.launchPersistentContext(profile, options)
    : await firefox.launch();
  const ca = await one.newContext(options),
    cb = profile ? two : await two.newContext(options);
  let left = await ca.newPage(),
    right = await cb.newPage();
  stage = "01,02";
  await Promise.all([register(left, a, "A"), register(right, b, "B")]);
  if (ci) {
    stage = "video-feed";
    const l = left,
      r = right;
    await l.locator(".dock-feed").click();
    await expect(l.locator(".reel-art")).toHaveCount(2, { timeout });
    const art = l.locator(".reel.current");
    await art.locator(".reel-play").dblclick();
    await expect(art.locator(".flag-like small")).toHaveText("1");
    await art.locator(".reel-play").dblclick();
    await expect(art.locator(".flag-like")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await art.locator(".flag-save").click();
    await expect(art.locator(".flag-save")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await art.locator(".reel-by").click();
    await expect(l.locator(".publisher-tile")).toHaveCount(2);
    await l.keyboard.press("Escape");
    await l.locator(".reel-add").click();
    await l
      .locator("dialog input[type=file]")
      .setInputFiles("tests/fixtures/short.webm");
    await l.locator("dialog textarea").fill("Лента <b>проверка</b>");
    const published = l.waitForResponse(
      (res) =>
        res.url() === origin + "/api/v1/feed" &&
        res.request().method() === "POST",
      { timeout },
    );
    await l.locator(".publish").click();
    assert.equal((await published).status(), 200);
    await expect(l.locator(".reel:not(.reel-art)")).toHaveCount(1, { timeout });
    await expect(l.locator(".current .reel-caption")).toHaveText(
      "Лента <b>проверка</b>",
      { timeout },
    );
    await expect(l.locator(".current .reel-caption b")).toHaveCount(0);
    await r.locator(".dock-feed").click();
    await r.waitForFunction(
      () =>
        globalThis.document.querySelector(".reel.current video")?.currentTime >
        0,
      null,
      { timeout: 15000 },
    );
    await r.locator(".current .flag-like").click();
    await expect(r.locator(".current .flag-like small")).toHaveText("1");
    await r.locator(".current .flag-save").click();
    await expect(r.locator(".current .flag-save")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await r.locator(".reel-saved").click();
    await expect(r.locator(".reel-by strong")).toHaveText("@" + a.username);
    await r.locator(".reel-by").click();
    await expect(r.locator(".publisher-header strong")).toHaveText(
      "@" + a.username,
    );
    await expect(r.locator(".publisher-tile")).toHaveCount(1);
    await r.keyboard.press("Escape");
    await r.locator(".reel-discuss").click();
    await r.locator(".reel-form input").fill("Привет");
    await r.locator(".reel-form button").click();
    await expect(r.locator(".reel-comment p")).toHaveText("Привет");
    await r.keyboard.press("Escape");
    await r.locator(".dock-chats").click();
    await expect(r.locator(".reels")).toHaveCount(0);
    await l.locator(".current .reel-more").click();
    await l.locator(".reel-confirm").click();
    await expect(l.locator(".reel:not(.reel-art)")).toHaveCount(0, { timeout });
    await expect(l.locator(".reel-art")).toHaveCount(2, { timeout });
    await l.locator(".dock-chats").click();
    await expect(l.locator(".search")).toBeVisible();
    stage = "phone-book";
    const openBook = async () => {
      await l.locator(".selfname").click();
      await l.locator(".edit-contacts").click();
      await l.locator(".phone-book").click();
    };
    await openBook();
    await l.locator(".phone-tools input[type=file]").setInputFiles({
      name: "contacts.vcf",
      mimeType: "text/vcard",
      buffer: Buffer.from(
        "BEGIN:VCARD\r\nVERSION:3.0\r\nFN:Саша\r\nTEL;TYPE=CELL:+12025550129\r\nEND:VCARD\r\n",
      ),
    });
    await l.locator(".phone-entries input[type=checkbox]").first().check();
    const savedBook = l.waitForRequest(
      (req) =>
        req.url().endsWith("/contacts/phone-book") && req.method() === "POST",
    );
    await l.locator(".save-phones").click();
    const encryptedBook = (await savedBook).postDataJSON().armor;
    assert.ok(
      encryptedBook.startsWith("-----BEGIN PGP MESSAGE-----") &&
        !encryptedBook.includes("12025550129") &&
        !encryptedBook.includes("Саша"),
    );
    await expect(l.locator(".phone-list strong")).toHaveText("Саша");
    await l.keyboard.press("Escape");
    await openBook();
    await expect(l.locator(".phone-list a")).toHaveText("+12025550129");
    await l.keyboard.press("Escape");
    stage = "channel-video";
    const channelId = await l.evaluate(async () => {
      const { api } = await import("/transport.js");
      return (await api("rooms", { kind: "channel", title: "Город" })).id;
    });
    await l.locator(".dock-feed").click();
    await l.locator(".reel-add").click();
    await l.locator(".publish-as").selectOption(channelId);
    await l
      .locator("dialog input[type=file]")
      .setInputFiles("tests/fixtures/short.webm");
    await l.locator(".publish").click();
    await expect(l.locator(".current .reel-by strong")).toHaveText("Город", {
      timeout,
    });
    await l.locator(".current .reel-by").click();
    await expect(l.locator(".publisher-tile")).toHaveCount(1);
    await l.locator(".visit-channel").click();
    await expect(l.locator(".rooms .room-feed")).toBeAttached();
    await l.keyboard.press("Escape");
    await l.locator(".dock-chats").click();
    await expect(l.locator(".search")).toBeVisible();
    stage = "frequency";
    const first = await ca.newPage(),
      second = await cb.newPage();
    await first.goto(origin + "/frequency#names");
    await expect(first.locator(".tile")).toHaveCount(11);
    await first.locator(".tile").first().click();
    await expect(first.locator("#name")).toHaveText("@e");
    await expect(first.locator("#chain")).toContainText("SHA-256");
    await first.locator("#close").click();
    await first.locator('[href="#auctions"]').click();
    await expect(first.locator("#net")).toHaveText("$29.00");
    await first.locator("#start").click();
    await expect(first.locator("#lots strong")).toContainText(a.username);
    await second.goto(origin + "/frequency#auctions");
    await second.locator("#lots button").click();
    await expect(second.locator("#lots")).toContainText("Ваша ставка лидирует");
    await first.locator("#refresh").click();
    await expect(first.locator("#lots")).toContainText("$52.50");
    await first.locator("#lots button").click();
    await expect(first.locator("#lots strong")).toHaveCount(0);
    await first.goto(origin + "/frequency/testnet");
    await expect(first.locator("#info")).toContainText("только аккаунту @dev");
    await expect(first.locator("#connect")).toBeHidden();
    assert.equal(
      await first.evaluate(() => globalThis.TonConnectSDK.CHAIN.TESTNET),
      "-3",
    );
    await first.close();
    await second.close();
  }
  stage = "04";
  await Promise.all([find(left, b), find(right, a)]);
  stage = "05";
  const value = "💬 <b>safe</b>\nline two";
  await send(left, value);
  await expect(right.locator(".bubble span")).toHaveText(value, { timeout });
  assert.equal(await right.locator(".bubble b").count(), 0);
  stage = "reply";
  const firstBubble = right.locator(".bubble").first();
  for (const [type, clientX] of [
    ["pointerdown", 160],
    ["pointermove", 99],
    ["pointerup", 99],
  ]) {
    await firstBubble.dispatchEvent(type, {
      pointerType: "touch",
      isPrimary: true,
      pointerId: 51,
      clientX,
      clientY: 122,
    });
    if (type === "pointermove")
      await firstBubble
        .locator("span")
        .first()
        .dispatchEvent("lostpointercapture", { bubbles: true, pointerId: 51 });
  }
  await expect(right.locator(".reply-prompt")).toContainText("<b>safe</b>");
  await right.locator(".reply-prompt button").click();
  await right.locator(".reply").click();
  await expect(right.locator(".reply-prompt")).toContainText("<b>safe</b>");
  await right.getByRole("button", { name: t.cancelReply }).click();
  await expect(right.locator(".reply-prompt")).toBeHidden();
  await right.locator(".reply").click();
  await send(right, "reply");
  await expect(left.locator(".bubble").last()).toContainText("reply", {
    timeout,
  });
  await expect(left.locator("button.quoted")).toHaveText(
    "💬 <b>safe</b> line two",
  );
  await left.locator("button.quoted").click();
  await expect(left.locator(".bubble").first()).toBeFocused();
  await left.locator(".search-chat").click();
  const search = left.locator(".chat-search input");
  await search.fill("REPLY");
  await expect(left.locator(".hit")).toHaveCount(1);
  await expect(left.locator(".hit span")).toHaveText("reply");
  await search.fill("no matches");
  await expect(left.locator(".chat-search [role=status]")).toHaveText("0");
  await search.press("Escape");
  await expect(left.locator(".chat-search")).toBeHidden();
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
  await expect(right.locator(".row b")).toHaveCount(0, { timeout });
  await right.waitForTimeout(1000);
  await right.close();
  for (let n = 0; n < 3; n++) await send(left, "offline-" + n);
  let again = await cb.newPage();
  await observe(again);
  await again.goto(origin);
  await expect(again.locator(".row b")).toHaveText("3", { timeout });
  await expect(again.locator(".row .snippet")).toContainText("offline-2", {
    timeout,
  });
  await again.locator(".org-unread").click();
  await expect(again.locator(".row b")).toHaveText("3");
  await again.locator(".search input").fill("nobody_over_here");
  await expect(again.locator(".row")).toHaveCount(0);
  await again.locator(".search input").fill(a.username);
  await expect(again.locator(".row")).toHaveCount(1);
  await again.locator(".dock-chats").click();
  await again.locator(".row").click();
  await expect(again.locator(".bubble")).toHaveCount(6, { timeout });
  await expect(again.locator("button.quoted")).toHaveText(
    "💬 <b>safe</b> line two",
  );
  await expect(again.locator(".row b")).toHaveCount(0, { timeout });
  stage = "12";
  await left.locator("textarea").fill("keyboard");
  await left.locator("textarea").press("Shift+Enter");
  await expect(left.locator("textarea")).toHaveValue("keyboard\n");
  await left.locator("textarea").fill("");
  for (const width of [1440, 768, 390, 360]) {
    await left.setViewportSize({ width, height: width < 500 ? 580 : 850 });
    for (const selector of [
      "textarea",
      ".composer button[type=submit]",
      ".panel .icon",
    ]) {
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
  await expect(left.locator(".dock-contacts")).toHaveCount(0);
  await left.locator(".selfname").click();
  await left.locator(".edit-contacts").click();
  await expect(left.locator(".contact-search")).toBeVisible();
  await left.keyboard.press("Escape");
  await left.locator(".dock-chats").click();
  await left.locator("aside > .top .icon").first().click();
  await expect(left.locator("html")).toHaveAttribute("data-theme", "dark");
  await left.locator(".row").click();
  await expect(left.locator("textarea")).toBeVisible();
  if (ci) {
    stage = "10";
    await again.close();
    const [{ id }] = await (
      await ca.request.get(origin + "/api/v1/dialogs")
    ).json();
    const encrypted = await left.evaluate(async (id) => {
      const { identity, contact, seal } = await import("/vault.js");
      const { api } = await import("/transport.js");
      const me = await identity((await api("me")).id, api);
      const peer = await contact(me, id, api);
      const items = [];
      for (let n = 7; n <= 120; n++) {
        const nonce = crypto.randomUUID();
        items.push({
          body: await seal(
            me,
            peer,
            nonce,
            "history-" + n,
            n === 120
              ? { sender: me.id, nonce: items[0].client_message_id }
              : undefined,
          ),
          client_message_id: nonce,
          format: "openpgp-v1",
        });
      }
      return items;
    }, id);
    await left.close();
    for (const data of encrypted) {
      const saved = await ca.request.post(
        origin + "/api/v1/dialogs/" + id + "/messages",
        {
          headers: { Origin: origin, "X-Gyert": "1" },
          data,
        },
      );
      assert.equal(saved.status(), 200);
    }
    left = await ca.newPage();
    await observe(left);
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
    stage = "reply-pagination";
    await left.reload();
    await left.locator(".row").click();
    await left.locator(".fetch-original").click();
    await expect(left.locator(".bubble")).toHaveCount(120, { timeout });
    await expect(left.locator(".bubble").nth(6)).toBeFocused();
    await expect(
      left.locator(".bubble").last().locator("button.quoted"),
    ).toHaveText("history-7");
    await left.reload();
    await left.locator(".row").click();
    await expect(left.locator(".bubble")).toHaveCount(40, { timeout });
    await left.locator(".search-chat").click();
    await left.locator(".chat-search input").fill("history-73");
    await expect(left.locator(".chat-search [role=status]")).toHaveText("0");
    await left.locator(".search-limits button").click();
    await expect(left.locator(".hit span")).toHaveText("history-73", {
      timeout,
    });
    await left.locator(".search-limits button").click();
    await expect(left.locator(".search-scope")).toHaveText(t.whole, {
      timeout,
    });
    await left.locator(".chat-search input").press("Escape");
    again = await cb.newPage();
    await observe(again);
    const connected = again.waitForEvent("websocket", { timeout });
    await again.goto(origin);
    await connected;
    await expect(again.locator(".row")).toBeVisible();
    await expect(again.locator("aside [role=status]")).toHaveText("", {
      timeout,
    });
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
    await expect(again.locator("aside [role=status]")).toHaveText("", {
      timeout,
    });
    await expect(left.locator("aside [role=status]")).toHaveText("", {
      timeout,
    });
  }
  await left.reload();
  await left.locator(".row").click();
  await expect(left.locator(".bubble")).toHaveCount(ci ? 40 : 6, { timeout });
  stage = "profile-security";
  // A phone shows the conversation and the chat list on separate screens.
  // Keep the 360px viewport in both CI and the published-site scenario.
  await left.setViewportSize({ width: 360, height: 580 });
  await left.locator(".panel .icon").click();
  await left.locator(".selfname").click();
  if (ci) {
    await expect(left.locator(".fi-preview strong")).toHaveText("Gyert Fi");
    await expect(left.locator(".fi-preview span")).toHaveText("Скоро");
    stage = "profile-qr";
    await left.locator(".qr-open").click();
    await expect(left.locator(".qr-card canvas")).toBeVisible({ timeout });
    const pixels = await left.locator(".qr-card canvas").evaluate((canvas) => {
      const ctx = canvas.getContext("2d");
      const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      return { size: canvas.width, bytes: Array.from(data) };
    });
    const rgba = new Uint8ClampedArray(pixels.bytes);
    const mid = 2 * pixels.size * (pixels.size + 1);
    assert.ok(rgba[mid + 2] > rgba[mid] + 25);
    assert.equal(
      jsQR(rgba, pixels.size, pixels.size)?.data,
      "https://gyert.ru/" + a.username,
    );
    await expect(left.locator(".qr-screen small")).toContainText(
      "https://gyert.ru/",
    );
    await left.keyboard.press("Escape");
    await left.locator(".appearance>summary").click();
    await left.locator(".wall-night").click();
    await left.locator(".palette-jade").click();
    await expect(left.locator("html")).toHaveAttribute("data-palette", "jade");
    await left.locator(".wall-default").click();
    await left.locator(".palette-blue").click();
    await left.locator(".appearance>summary").click();
    await left.locator(".settings-search").fill("Папки");
    await expect(left.locator(".edit-profile")).toBeHidden();
    await left.locator(".settings-search").fill("dev");
    await expect(left.locator(".edit-profile")).toBeVisible();
    await left.getByText("Совпадений нет · Очистить поиск").click();
    await expect(left.locator(".settings-search")).toHaveValue("");
  }
  stage = "profile-photo";
  const picture = {
    name: "portrait.png",
    mimeType: "image/png",
    buffer: Buffer.from(
      await left.evaluate(() => {
        const c = globalThis.document.createElement("canvas");
        c.width = 64;
        c.height = 64;
        const ctx = c.getContext("2d");
        ctx.fillStyle = "#6156ea";
        ctx.fillRect(0, 0, 64, 64);
        return c.toDataURL().split(",")[1];
      }),
      "base64",
    ),
  };
  await left.locator(".edit-profile").click();
  await left.locator("input[name=nickname]").fill("Север");
  const bioBox = left.locator("textarea[name=bio]");
  await bioBox.fill("Я".repeat(161));
  await left.locator(".save-profile").click();
  await expect(left.locator(".people-error")).toContainText("160");
  await expect(bioBox).toHaveValue("Я".repeat(161));
  const about = "Синхронизация\n\nВторая строка 💬";
  await bioBox.fill(about);
  await left.locator("input[name=public_nickname]").check();
  await left.locator(".photo-input").setInputFiles(picture);
  await expect(left.locator(".portrait-preview img")).toBeVisible();
  await left.locator(".save-profile").click();
  await expect(left.locator(".profile-heading")).toContainText("Север", {
    timeout,
  });
  await expect(left.locator(".profile-heading img")).toBeVisible();
  await left.locator(".open-photo").click();
  const viewer = left.locator(".photo-viewer");
  await expect(viewer.locator("img")).toBeVisible();
  await viewer.locator("img").click();
  await expect(viewer.locator(".zoomed")).toBeVisible();
  await left.keyboard.press("Escape");
  await expect(viewer).toHaveCount(0);
  await expect(left.locator(".profile-heading p")).toHaveText(about);
  await left.keyboard.press("Escape");
  await left.locator(".row").click();
  await left.locator(".person-title").click();
  await left.locator(".private-photo").click();
  await left.locator("input[name=alias]").fill("Собеседник");
  await left.locator(".photo-input").setInputFiles(picture);
  await expect(left.locator(".portrait-preview img")).toBeVisible();
  await left.locator(".save-profile").click();
  await expect(left.locator(".remove-contact")).toBeVisible({ timeout });
  await left.locator(".verify-key").click();
  await expect(left.locator(".fingerprint")).toHaveCount(2);
  await left.keyboard.press("Escape");
  await left.locator(".panel .icon").click();
  await left.locator(".selfname").click();
  await expect(again.locator(".row")).toContainText("Север", { timeout });
  stage = "pair-device";
  await left.locator(".backup-group>summary").click();
  const backupPass = random();
  await left
    .getByLabel("Отдельный пароль копии", { exact: false })
    .fill(backupPass);
  const downloading = left.waitForEvent("download", { timeout });
  await left.getByRole("button", { name: "Скачать защищённую копию" }).click();
  const file = await downloading;
  assert.equal(file.suggestedFilename(), "gyert-key.asc");
  const encrypted = await readFile(await file.path());
  await file.delete();
  const second = await one.newContext(options);
  const paired = await second.newPage();
  await observe(paired);
  await paired.goto(ci ? origin + "/" + b.username : origin);
  const fields = paired.locator(".card form input");
  await fields.nth(0).fill(a.username);
  await fields.nth(1).fill(a.password);
  await paired.locator(".card form button").click();
  if (ci) {
    stage = "profile-link-after-login";
    await expect(paired.locator("dialog[open] .private-photo")).toBeVisible({
      timeout,
    });
    await paired.keyboard.press("Escape");
    stage = "saved-device";
    await paired.locator(".saved-contact").click();
    await paired.locator(".org-note").fill("Тест синхронизации");
    await paired.locator(".org-note-add").click();
    await expect(paired.locator(".saved-bubble p")).toHaveText(
      "Тест синхронизации",
      { timeout },
    );
    await paired.goBack();
  }
  stage = "automatic-recovery";
  await paired.locator(".row").click();
  await expect(paired.locator(".bubble")).toHaveCount(ci ? 40 : 6, { timeout });
  await expect(paired.locator(".bubble span").last()).toHaveText(
    ci ? "history-120" : "offline-2",
  );
  await expect(paired.locator(".person-title img.avatar")).toBeVisible({
    timeout,
  });
  await expect(paired.locator(".person-title")).toContainText("Собеседник", {
    timeout,
  });
  await expect(paired.locator(".selfname")).toContainText("Север", { timeout });
  await send(paired, "second-device");
  await expect(left.locator(".row")).toBeVisible();
  await left.keyboard.press("Escape");
  await left.locator(".row").click();
  await expect(left.locator(".bubble span").last()).toHaveText(
    "second-device",
    { timeout },
  );
  await left.locator(".panel .icon").click();
  await left.locator(".selfname").click();
  await expect(left.locator("dialog .session")).toHaveCount(2, { timeout });
  stage = "profile-security";
  await left.locator(".account-group:has(.security-panel)>summary").click();
  const security = left.locator(".security-panel").last();
  await security.locator("summary").click();
  const passwords = security.locator("input");
  await passwords.nth(0).fill(a.password);
  const updated = random();
  await passwords.nth(1).fill(updated);
  await passwords.nth(2).fill(random());
  await security.locator("button").click();
  await expect(security.locator("[role=status]")).toHaveText(t.mismatch);
  await passwords.nth(2).fill(updated);
  await security.locator("button").click();
  await expect(security.locator("[role=status]")).toContainText(t.changed, {
    timeout,
  });
  await expect(paired.locator(".tabs")).toBeVisible({ timeout });
  await second.close();
  await expect(passwords.first()).toHaveValue("");
  await expect(left.locator("dialog .session")).toHaveCount(1);
  if (ci) {
    stage = "automatic-recovery-after-rotation";
    async function freshLogin(manual) {
      const context = await one.newContext(options);
      const page = await context.newPage();
      await observe(page);
      if (manual)
        await page.route("**/api/v1/key/sync", (route) =>
          route.fulfill({ json: { salt: null, armor: null } }),
        );
      await page.goto(origin);
      const fields = page.locator(".card form input");
      await fields.nth(0).fill(a.username);
      await fields.nth(1).fill(updated);
      await page.locator(".card form button").click();
      return page;
    }
    const rotated = await freshLogin(false);
    await rotated.locator(".row").click();
    await expect(rotated.locator(".bubble span").last()).toHaveText(
      "second-device",
      { timeout },
    );
    await rotated.context().close();
    const offline = await freshLogin(true);
    if (ci) {
      stage = "skip-key";
      await offline.locator(".skip-restore").click();
      await offline.reload();
      await offline.locator(".limited-rooms").click();
      await expect(offline.locator(".rooms")).toBeVisible({ timeout });
      await offline.keyboard.press("Escape");
      await offline.locator(".limited-feed").click();
      await expect(offline.locator(".reels")).toBeVisible({ timeout });
      await offline.locator(".limited-dock .dock-chats").click();
      await offline.locator(".limited-restore").click();
      stage = "pair-device";
    }
    await offline.locator('input[type="file"]').setInputFiles({
      name: "gyert-key.asc",
      mimeType: "application/octet-stream",
      buffer: encrypted,
    });
    const restore = offline.getByRole("button", { name: "Восстановить" });
    await offline.locator('input[type="password"]').fill(random());
    await restore.click();
    await expect(offline.locator(".card > .error")).toContainText(
      "Проверьте файл",
      { timeout },
    );
    await expect(offline.locator(".row")).toHaveCount(0);
    await offline.locator('input[type="password"]').fill(backupPass);
    await restore.click();

    await offline.locator(".row").click();
    await expect(offline.locator(".bubble span").last()).toHaveText(
      "second-device",
      { timeout },
    );
    await offline.context().close();
  }

  await left.keyboard.press("Escape");
  await left.reload();
  await left.locator(".row").click();
  await expect(left.locator(".bubble")).toHaveCount(ci ? 40 : 7, { timeout });
  await expect(left.locator(".bubble span").last()).toHaveText("second-device");
  stage = "photo-delivery";
  await left.locator(".pick-file").setInputFiles(picture);
  await left.locator("dialog .primary").click();
  await left.locator(".composer button[type=submit]").click();
  if (!(await again.locator(".person-title").isVisible()))
    await again.locator(".row").click();
  await expect(again.locator(".file-card img")).toBeVisible({ timeout });
  if (ci) {
    await again.locator(".person-title").click();
    await again.locator(".materials summary").click();
    await again.locator(".material-entry").first().click();
  } else await again.locator(".file-card").click();
  await expect(again.locator(".full-photo")).toBeVisible({ timeout });
  const download = again.waitForEvent("download", { timeout });
  await again.locator(".save-file").click();
  assert.ok(
    (await readFile(await (await download).path())).equals(picture.buffer),
  );
  await again.keyboard.press("Escape");
  if (!(await again.locator(".selfname").isVisible()))
    await again.locator(".panel .icon").click();
  if (ci) {
    stage = "video-shapes";
    const clip = await left.evaluate(async () => {
      const canvas = globalThis.document.createElement("canvas");
      canvas.width = 96;
      canvas.height = 64;
      const ctx = canvas.getContext("2d");
      const stream = canvas.captureStream(12);
      const recorder = new globalThis.MediaRecorder(stream, {
        mimeType: "video/webm;codecs=vp8",
      });
      const chunks = [];
      const done = new Promise((resolve) => {
        recorder.onstop = resolve;
      });
      recorder.ondataavailable = (event) => chunks.push(event.data);
      recorder.start();
      for (const color of ["#e6deff", "#151379", "#6249c2"]) {
        ctx.fillStyle = color;
        ctx.fillRect(0, 0, 96, 64);
        await new Promise((resolve) => setTimeout(resolve, 130));
      }
      recorder.stop();
      await done;
      stream.getTracks().forEach((track) => track.stop());
      return [...new Uint8Array(await new Blob(chunks).arrayBuffer())];
    });
    await left.locator(".pick-file").setInputFiles({
      name: "shape.webm",
      mimeType: "video/webm",
      buffer: Buffer.from(clip),
    });
    for (const shape of [
      "oval",
      "rounded",
      "square",
      "rectangle",
      "original",
      "circle",
    ]) {
      await left.locator('.shapes input[value="' + shape + '"]').check();
      await expect(
        left.locator(".media-frame." + shape + " video"),
      ).toBeVisible();
    }
    await left.locator("dialog .primary").click();
    await left.locator(".composer button[type=submit]").click();
    if (!(await again.locator(".person-title").isVisible()))
      await again.locator(".row").click();
    await again.locator(".file-card").filter({ hasText: "shape.webm" }).click();
    await expect(again.locator(".media-frame.circle video")).toBeVisible({
      timeout,
    });
    await expect
      .poll(
        () => again.locator(".media-frame video").evaluate((v) => v.videoWidth),
        { timeout },
      )
      .toBe(96);
    await again.keyboard.press("Escape");
    stage = "strict-send";
    await left.locator(".panel .icon").click();
    await left.locator(".selfname").click();
    await left.locator(".edit-privacy").click();
    await left.locator(".strict-mode").check();
    await left.locator(".save-profile").click();
    await expect(left.locator(".edit-profile")).toBeVisible();
    await left.keyboard.press("Escape");
    await left.locator(".row").click();
    await expect(left.locator(".panel>.error")).toContainText("сверь ключи", {
      timeout,
    });
    await expect(left.locator(".composer button[type=submit]")).toBeDisabled();
    await left.locator(".person-title").click();
    await left.locator(".verify-key").click();
    await left.locator(".trust-peer").click();
    await expect(left.locator(".composer button[type=submit]")).toBeEnabled({
      timeout,
    });
    await left.keyboard.press("Escape");
    await left.locator(".panel .icon").click();
    for (const kind of ["группу", "канал"]) {
      stage = "public-" + kind;
      await left.locator(".community").click();
      await left.getByRole("button", { name: "Создать " + kind }).click();
      await left.locator(".rooms input").fill("Тест " + random().slice(0, 8));
      await left.locator(".rooms .primary").click();
      await left.locator(".rooms textarea").fill("Привет");
      await left.locator(".rooms .primary").click();
      await expect(left.locator(".room-post p")).toHaveText("Привет", {
        timeout,
      });
      await expect(
        left.locator(".panel .room-thread .room-feed"),
      ).toBeVisible();
      await left.locator(".channel-menu").click();
      await left.getByRole("button", { name: "Боты", exact: true }).click();
      await left.getByText("Создать бота", { exact: true }).click();
      await left.getByLabel("Имя бота", { exact: true }).fill("Тест");
      await left.getByLabel("Приветствие", { exact: true }).fill("Привет");
      await left.getByLabel("Команда", { exact: true }).fill("/help");
      await left.getByLabel("Ответ бота", { exact: true }).fill("Подсказка");
      await left.getByText("Сохранить бота", { exact: true }).click();
      await left.locator(".bot-card").click();
      await left.locator(".bot-keys button").click();
      await expect(left.locator(".bot-log")).toContainText("Подсказка");
      await left.goBack();
    }
    await expect(
      left.locator(".room-contact[data-dialog]").first(),
    ).toBeVisible({
      timeout,
    });
    await left.locator(".id-bot").click();
    await left.locator(".id-form input").fill("@" + a.username);
    await left.locator(".id-form button").click();
    await expect(left.locator(".id-turn .id-reply")).toContainText("ID ");
    await left.goBack();
    await left.locator(".room-contact[data-dialog]").first().click();
    await left.locator(".channel-menu").click();
    await expect(
      left.getByRole("button", { name: "Администраторы", exact: true }),
    ).toBeVisible({ timeout });
    await left.goBack();
    await expect(left.locator(".gifts-launch")).toHaveCount(0);
    await left.locator(".org-saved").click();
    await expect(left.locator(".org-note")).toBeVisible({ timeout });
    await expect(left.locator(".saved-bubble p").last()).toHaveText(
      "Тест синхронизации",
      { timeout },
    );
    stage = "saved-file";
    await left.locator(".saved-options input[type=file]").setInputFiles({
      name: "memo.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("memo"),
    });
    await left.locator(".saved-media .file-card").click({ timeout });
    await expect(left.locator(".save-file")).toBeVisible({ timeout });
    await left.keyboard.press("Escape");
    await left.locator(".org-note").fill("Сохранено в Gyert");
    await left.locator(".org-note-add").click();
    await expect(left.locator(".saved-bubble p").last()).toHaveText(
      "Сохранено в Gyert",
      { timeout },
    );
    await left.goBack();
    await left.locator(".saved-contact").click();
    await expect(left.locator(".saved-bubble p").last()).toHaveText(
      "Сохранено в Gyert",
      { timeout },
    );
    await left.goBack();
    await left.keyboard.press("Escape");
  }
  stage = "09,13";
  if (ci) {
    stage = "rtc";
    const x = await one.newContext(options),
      y = await one.newContext(options);
    const p = await x.newPage(),
      q = await y.newPage(),
      u = user(),
      v = user();
    // Lose the answer on the signalling socket. HTTPS recovery must connect both calls.
    await p.addInitScript(() => {
      const original = Object.getOwnPropertyDescriptor(
        globalThis.WebSocket.prototype,
        "onmessage",
      );
      Object.defineProperty(globalThis.WebSocket.prototype, "onmessage", {
        ...original,
        set(handler) {
          original.set.call(this, function (e) {
            if (
              this.url.endsWith("/ws") &&
              JSON.parse(e.data).action === "answer"
            ) {
              globalThis.droppedAnswer = true;
              return;
            }
            handler.call(this, e);
          });
        },
      });
    });
    await Promise.all([register(p, u), register(q, v)]);
    await Promise.all([find(p, v), find(q, u)]);
    for (const kind of ["video", "audio"]) {
      stage = "call-" + kind;
      await p.locator(".call-" + kind).click();
      await p.locator(".call-start").click();
      await q.locator(".call-accept").click({ timeout: 20000 });
      await expect(p.locator(".call-connected")).toBeAttached({
        timeout: 20000,
      });
      await expect(q.locator(".call-connected")).toBeAttached({
        timeout: 20000,
      });
      if (kind === "video") {
        await expect
          .poll(
            () => q.locator(".call-remote").evaluate((el) => el.videoWidth),
            { timeout },
          )
          .toBeGreaterThan(0);
        await p.locator(".call-camera").click();
      }
      assert.ok(await p.evaluate(() => globalThis.droppedAnswer));
      await p.locator(".call-mute").click();
      await p.locator(".call-end").click();
      await expect(q.locator(".call-sheet")).toHaveCount(0, { timeout });
    }
    stage = "no-ice-bridge";
    for (const page of [p, q])
      await page.evaluate(() => {
        globalThis.RTCPeerConnection = new Proxy(globalThis.RTCPeerConnection, {
          construct(target, [config]) {
            return new target({
              ...config,
              iceServers: [],
              iceTransportPolicy: "relay",
            });
          },
        });
      });
    await p.locator(".call-video").click();
    await p.locator(".call-start").click();
    await q.locator(".call-accept").click({ timeout: 20000 });
    for (const page of [p, q]) {
      await expect(page.locator(".call-connected")).toBeAttached({
        timeout: 26000,
      });
      await expect(page.locator(".call-detail")).toContainText("Через Gyert");
      await expect(
        page.locator(".call-bridge-video[data-frame=true]"),
      ).toBeVisible({ timeout: 8000 });
      await page.locator(".call-mute").click();
      await expect(page.locator(".call-mute")).toHaveAttribute(
        "aria-pressed",
        "false",
      );
    }
    await q.locator(".call-end").click();
    await expect(p.locator(".call-sheet")).toHaveCount(0, { timeout });
    stage = "recent-calls-privacy";
    await p.locator(".person-title").click();
    await p.locator(".recent-calls summary").click();
    await expect(p.locator(".recent-call")).toHaveCount(3);
    await p.locator(".hide_reads").check();
    await expect(p.locator(".privacy-state")).toContainText("Сохранено");
    await p.keyboard.press("Escape");
    await p.locator(".person-title").click();
    await expect(p.locator(".hide_reads")).toBeChecked();
    await p.locator(".hide_reads").uncheck();
    await expect(p.locator(".privacy-state")).toContainText("Сохранено");
    await p.keyboard.press("Escape");
    stage = "stories";
    for (const page of [p, q]) {
      await page.locator(".person-title").click();
      await page.locator(".add-contact").click();
      await expect(page.locator(".remove-contact")).toBeVisible({ timeout });
      await page.keyboard.press("Escape");
      await page.locator(".panel .icon").click();
    }
    await p.locator(".story-add").click();
    await p.locator(".story-sheet textarea").fill("Свет в окне 🌙");
    await p.locator(".story-pick select").click();
    await p.locator(".choice-item").first().click();
    await expect(p.locator(".story-pick select")).toHaveValue("6");
    await p
      .locator(".story-sheet input[type=file]")
      .setInputFiles("apps/client/gyert-192.png");
    await expect(p.locator(".story-preview img")).toBeVisible();
    await p.locator(".story-recipients input").check();
    await p.locator(".story-submit").click();
    await q.locator(".story-entry").click({ timeout });
    await expect(q.locator(".story-moment p")).toHaveText("Свет в окне 🌙");
    await expect(q.locator(".story-moment img")).toBeVisible();
    await q.locator(".story-like").click();
    await expect(q.locator(".story-like")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await q.keyboard.press("Escape");
    await p.locator(".story-entry").click();
    await expect(p.locator(".story-sheet")).toContainText("Нравится 1");
    p.once("dialog", (d) => d.accept());
    await p.locator(".story-delete").click();
    await expect(p.locator(".story-entry")).toHaveCount(0);
    await expect(q.locator(".story-entry")).toHaveCount(0);
    await Promise.all([find(p, v), find(q, u)]);
    stage = "message-edits";
    await send(p, "before");
    await p.locator(".msg-menu").click();
    await p.locator(".msg-edit").click();
    await p.locator(".msg-edit-value").fill("after");
    await p.locator(".msg-edit-save").click();
    await expect(q.locator(".bubble")).toContainText("after", { timeout });
    stage = "erase";
    await p.locator(".msg-menu").click();
    await p.locator(".msg-hide").click();
    await p.locator(".msg-hide-confirm").click();
    await expect(q.locator(".bubble")).toHaveCount(1, { timeout });
    await expect(q.locator(".bubble")).toContainText("Удалено", { timeout });
    stage = "voice-note";
    await p.locator(".voice").click();
    await expect(p.locator("dialog strong")).toContainText("1 с", { timeout });
    await p.locator(".pause-record").click();
    await expect(p.locator("dialog strong")).toContainText("Пауза");
    await p.locator(".pause-record").click();
    await expect(p.locator("dialog strong")).toContainText("Запись");
    await p.getByRole("button", { name: "Прослушать", exact: true }).click();
    await expect(p.locator("dialog audio")).toBeVisible({ timeout });
    await p.locator("dialog .primary").click();
    await p.locator(".composer button[type=submit]").click();
    await q.locator(".file-card").click({ timeout });
    await expect(q.locator("dialog audio")).toBeVisible({ timeout });
    await q.keyboard.press("Escape");
    stage = "circle-camera";
    await p.locator(".composer textarea").fill("draft");
    await p.locator(".video-note").click();
    await p
      .getByRole("button", { name: "Отправить кружок", exact: true })
      .click({ timeout });
    await expect(p.locator(".composer textarea")).toHaveValue("draft");
    await q.locator(".clip-play").click({ timeout });
    await expect
      .poll(() => q.locator("gyert-clip video").evaluate((v) => v.videoWidth), {
        timeout,
      })
      .toBeGreaterThan(0);
    await x.close();
    await y.close();
  }
  stage = "logout";
  await again.locator(".selfname").click();
  await expect(again.locator("dialog .session").first()).toBeAttached({
    timeout,
  });
  await again.locator("dialog .secondary.danger").click();
  await expect(again.locator(".tabs")).toBeVisible({ timeout });
  assert.equal(
    await again.evaluate(async () => (await fetch("/api/v1/dialogs")).status),
    401,
  );
  if (problems.length) console.log("Checks", problems.slice(0, 6));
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
