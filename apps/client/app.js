import { assistantChat } from "./ui.js";
import { createStories } from "./stories.js";
import { createFeed } from "./feed.js";
import { organizer } from "./organizer.js";
import { createPresence, privacyControls } from "./presence.js";
import { createCalls } from "./calls.js";
import { chatActions } from "./actions.js";
import { installPanel, circleButton, voiceButton } from "./phone.js";
import { createPeople } from "./people.js";
import { rooms, channelTitle } from "./rooms.js";
import { attachPicker, uploadFile, fileCard } from "./media.js";
import {
  sealSavedFile,
  packSaved,
  unpackSaved,
  verifiedContact,
  requireTrust,
  verifyContact,
  identity,
  deriveSync,
  syncSalt,
  syncEnvelope,
  backup,
  restore,
  forget,
  contact,
  seal,
  openMessage,
} from "./vault.js";
import { footer, showDocument } from "./legal.js";
import { t, errorText } from "./ru.js";
import { api, listen } from "./transport.js";
import { outbox, merge } from "./state.js";
import {
  el,
  div,
  button,
  text,
  icon,
  mark,
  field,
  theme,
  date,
  clock,
  bubble,
  copy,
  symbol,
  emojiInput,
} from "./ui.js";

const root = document.querySelector("#root");
let mode = matchMedia("(prefers-color-scheme: dark)").matches
  ? "dark"
  : "light";
try {
  document.documentElement.dataset.wall =
    localStorage.getItem("gyert-wall") || "default";
  document.documentElement.dataset.palette =
    localStorage.getItem("gyert-palette") || "blue";
  document.documentElement.dataset.chatSize =
    localStorage.getItem("gyert-chat-size") || "16";
  mode = localStorage.getItem("theme") || mode;
} catch {
  /* use system theme */
}
document.documentElement.dataset.theme = mode;
root.removeAttribute("aria-busy");
const alert = () => el("div", { role: "alert", className: "error" });

const submit = (label) =>
  el("button", { type: "submit", className: "primary" }, label);
const username = () =>
  field(t.name, {
    autocomplete: "username",
    placeholder: "@username",
    maxLength: 33,
    spellcheck: false,
    autocapitalize: "none",
  });
const clean = (input) => input.value.trim().replace(/^@/, "");
const brand = () => div("brand", mark(), text("strong", t.title));
function card(...children) {
  root.className = "auth";
  root.replaceChildren(
    div("corner", theme()),
    div("card", brand(), ...children),
    footer(),
  );
}
function mailFields(link) {
  const email = el("input", {
    type: "email",
    required: true,
    ariaLabel: "Электронная почта",
    autocomplete: "email",
    placeholder: "Электронная почта",
  });
  const code = el("input", {
    inputMode: "numeric",
    required: true,
    pattern: "[0-9]{6}",
    ariaLabel: "Код из письма",
    autocomplete: "one-time-code",
    placeholder: "Код из письма",
    maxLength: 6,
  });
  const err = el("small", { role: "status" });
  const getCode = button(
    "Получить код",
    async () => {
      if (!email.reportValidity()) return;
      getCode.disabled = true;
      try {
        await api("auth/code", { email: email.value });
        err.textContent = "Проверь почту. Код действует 10 минут.";
      } catch {
        err.textContent =
          "Не удалось отправить код. Проверь адрес и попробуй через минуту.";
      } finally {
        getCode.disabled = false;
      }
    },
    "secondary",
  );

  if (link)
    link("account/email")
      .then((state) => {
        if (state.verified)
          node.replaceChildren(
            text("strong", "Почта подтверждена"),
            text("small", state.address),
          );
        else if (state.address) {
          email.value = state.address;
          email.readOnly = true;
        }
      })
      .catch(() => {
        err.textContent = "Не удалось проверить статус почты.";
      });
  email.oninput = () => {
    code.value = "";
    err.textContent = "";
  };
  const node = div(
    "mail-fields",
    el("label", {}, "Электронная почта", email),
    getCode,
    el("label", {}, "Код из письма", code),
    err,
  );
  if (link)
    node.append(
      button(
        "Подтвердить почту",
        async (e) => {
          if (!email.reportValidity() || !code.reportValidity()) return;
          const b = e.currentTarget;
          b.disabled = true;
          try {
            await link("account/email", {
              email: email.value,
              code: code.value,
            });
            node.replaceChildren(text("strong", "Почта подтверждена"));
          } catch {
            err.textContent = "Проверь адрес и код из письма.";
            b.disabled = false;
          }
        },
        "primary",
      ),
    );
  return { node, email, code };
}
function auth(register = false, kept = "", reason = "") {
  const name = username();
  name.input.value = kept;
  const pass = field(
    t.password,
    {
      type: "password",
      minLength: 12,
      maxLength: 128,
      autocomplete: register ? "new-password" : "current-password",
    },
    register ? t.passHint : null,
  );
  const mail = register ? mailFields() : null;
  const agree = el("input", { type: "checkbox", required: true });
  const err = alert();
  err.textContent = reason;
  const send = submit(register ? t.register : t.login);
  const form = el(
    "form",
    {},
    name.node,
    register ? text("small", t.nameHint, "hint") : null,
    pass.node,
    mail?.node,

    register
      ? text(
          "small",
          "На новых устройствах ключ переписки восстановится по паролю аккаунта. Используй уникальный пароль.",
        )
      : null,
    register ? el("label", { className: "consent" }, agree, t.consent) : null,
    err,
    send,
  );
  const tabs = div(
    "tabs",
    ...[t.login, t.register].map((label, i) => {
      const btn = button(
        label,
        () => auth(!!i, name.input.value),
        register === !!i ? "selected" : "",
      );
      btn.setAttribute("aria-pressed", String(register === !!i));
      return btn;
    }),
  );
  card(tabs, form);
  form.onsubmit = async (e) => {
    e.preventDefault();
    const value = clean(name.input);
    err.textContent = name.err.textContent = pass.err.textContent = "";
    if (
      !(!register && /^nik$/i.test(value)) &&
      !(!register && /^dev$/i.test(value)) &&
      !/^[a-z][a-z0-9]{4,31}$/i.test(value)
    ) {
      name.err.textContent = t.badName;
      return;
    }
    send.disabled = true;
    for (const tab of tabs.children) tab.disabled = true;
    try {
      const password = pass.input.value;
      const salt = register
        ? syncSalt()
        : (await api("auth/method", { username: value })).salt;
      const keys = salt === null ? null : await deriveSync(password, salt);
      const user = await api("auth/" + (register ? "register" : "login"), {
        username: value,
        password: keys ? keys.credential : password,
        ...(register ? { salt } : {}),
        ...(register ? { acceptTerms: agree.checked } : {}),
        ...(register ? { email: mail.email.value, code: mail.code.value } : {}),
      });
      pass.input.value = "";
      chat(user, { password, keys, salt });
    } catch (e) {
      if (register && e.status === 409) {
        err.textContent =
          "Имя или почта уже заняты. Проверь данные и запроси новый код.";
        return;
      }
      if (register && e.status === 403) {
        err.textContent = "Проверь код или запроси новый.";
        return;
      }
      const target =
        { 400: name.err, 409: name.err, 401: pass.err, 403: err }[e.status] ??
        err;
      target.textContent = e.status === 400 ? t.badName : errorText(e);
    } finally {
      send.disabled = false;
      for (const tab of tabs.children) tab.disabled = false;
    }
  };
}
function publicMode(user, request, preference) {
  const dialog = el("dialog");
  const home = button("Назад", () => history.back(), "dock-chats");
  const show = button("Лента", () => feed.open(), "dock-feed");
  const dock = div("dock limited-dock", show, home);
  const side = el("aside", {}, dock);
  const shell = div("shell", side, dialog);
  const feed = createFeed({
    root: shell,
    side,
    dock,
    dialog,
    request,
    people: () => ({
      mine: () => user,
      identity: (p) =>
        div(
          "profile-heading",
          text("strong", p.nickname || "@" + p.username),
          text("small", "@" + p.username),
          text("p", p.bio || ""),
        ),
    }),
  });
  const back = () => {
    feed.close();
    shell.hidden = true;
  };
  window.addEventListener("popstate", back);
  const problem = alert();
  function openFeed() {
    shell.hidden = false;
    feed.open();
  }
  function openRooms() {
    rooms({ dialog: roomDialog, request });
  }
  const roomDialog = el("dialog");
  card(
    text("h2", "@" + user.username),
    text(
      "p",
      "Личные чаты и звонки закрыты на этом устройстве. Для доступа к ним восстанови ключ. Пропуск не меняет ключ и не удаляет сообщения.",
    ),
    button("Лента", openFeed, "primary limited-feed"),
    button("Группы и каналы", openRooms, "secondary limited-rooms"),
    button(
      "Восстановить ключ",
      () => {
        try {
          localStorage.removeItem(preference);
        } catch {
          /* Storage disabled */
        }
        location.reload();
      },
      "secondary limited-restore",
    ),
    problem,
    button(t.logout, async () => {
      try {
        await request("auth/logout", {});
        location.reload();
      } catch (e) {
        problem.textContent = errorText(e);
      }
    }),
  );
  shell.hidden = true;
  root.append(roomDialog, shell);
}
async function enableSync(me, request, password, state, first = false) {
  const salt = state.salt ?? syncSalt();
  const keys = await deriveSync(password, salt);
  const armor = await syncEnvelope(me, keys.wrap);
  await request("key/sync", {
    password: state.salt ? keys.credential : password,
    ...(first ? { publicKey: me.pub.armor() } : {}),
    credential: keys.credential,
    salt,
    armor,
  });
}
async function chat(user, login) {
  const preference = "gyert-skip-key:" + user.id;
  const request = (path, body) => api(path, body, { user: user.id });
  card(text("p", "Открываем ключи…"));
  let me;
  let sync;
  let published = false;
  try {
    try {
      sync = await request("key/sync");
      me = await identity(user.id, request, async (fresh) => {
        if (!login || sync.salt !== login.salt || sync.armor)
          throw Error("relogin");
        await enableSync(fresh, request, login.password, sync, true);
        published = true;
      });
    } catch (e) {
      if (
        e.message !== "restore" ||
        !sync?.armor ||
        !login?.keys ||
        login.salt !== sync.salt
      )
        throw e;
      try {
        await restore(user.id, request, sync.armor, login.keys.wrap);
        me = await identity(user.id, request);
      } catch {
        throw e;
      }
    }
    if (
      !published &&
      login &&
      sync &&
      !sync.armor &&
      sync.salt === login.salt
    ) {
      try {
        await enableSync(me, request, login.password, sync);
      } catch {
        me.syncFailed = true;
      }
    }
    try {
      localStorage.removeItem(preference);
    } catch {
      /* Storage disabled */
    }
  } catch (e) {
    if (e.message !== "restore") {
      const reason =
        e.message === "relogin"
          ? "Чтобы создать зашифрованную копию ключа, войди ещё раз с паролем аккаунта."
          : e.message === "mismatch" || e.status === 409
            ? "Ключ на устройстве отличается от серверного. Открой сайт в другом профиле браузера и войди с паролем."
            : e.name === "SecurityError" || e.name === "QuotaExceededError"
              ? "Браузер не разрешил сохранить ключ. Проверь доступ к данным сайта и свободное место."
              : e.status === 400
                ? "Сервер отклонил ключ. Проверь дату и время устройства и повтори вход."
                : "Не удалось открыть ключ. Проверь соединение и повтори вход. Данные не удалены.";
      card(
        text("h2", "Вход в @" + user.username),
        text("p", reason),
        button(
          "Войти по паролю аккаунта",
          () => auth(false, user.username),
          "primary",
        ),
        button(t.logout, async () => {
          await request("auth/logout", {});
          location.reload();
        }),
      );
      return;
    }
    if (e.message === "restore") {
      let skip = false;
      try {
        skip = localStorage.getItem(preference) === "1";
      } catch {
        /* Storage disabled */
      }
      if (skip) return publicMode(user, request, preference);
    }
    const saved =
      e.message === "restore"
        ? await request("key/backup").catch(() => null)
        : null;
    const file = el("input", { type: "file", accept: ".asc,.txt" });
    const pass = field("Пароль резервной копии", {
      type: "password",
      autocomplete: "off",
    });
    const err = alert();
    card(
      text("h2", "Ключ переписки"),
      sync?.armor && e.message === "restore"
        ? button(
            "Войти по паролю аккаунта",
            () => auth(false, user.username),
            "primary",
          )
        : null,
      text(
        "p",
        saved?.armor
          ? "Защищённая копия загружена. Введи её пароль или выбери другой файл."
          : sync?.armor && e.message === "restore"
            ? "Для автоматического восстановления повтори вход с паролем аккаунта."
            : e.message === "restore"
              ? "Для этого адреса в браузере нет ключа. На устройстве и сайте, где чаты открываются, выбери «Профиль → Резервная копия ключа → Сохранить в Gyert». Затем нажми «Повторить»."
              : "Ключ недоступен. Проверьте соединение и доступ браузера к хранилищу. Ключи не заменены.",
      ),
      e.message === "restore"
        ? div(
            "skip-key",
            button(
              "Пропустить",
              () => {
                try {
                  localStorage.setItem(preference, "1");
                } catch {
                  /* Storage disabled */
                }
                pass.input.value = "";
                publicMode(user, request, preference);
              },
              "secondary skip-restore",
            ),
            text(
              "small",
              "Открыть ленту, группы и каналы. Ключ можно восстановить позже.",
            ),
          )
        : null,
      file,
      pass.node,
      err,
      button(
        "Восстановить",
        async () => {
          try {
            if (file.files[0]?.size > 20000) throw Error();
            await restore(
              user.id,
              request,
              file.files[0] ? await file.files[0].text() : saved?.armor,
              pass.input.value,
            );
            location.reload();
          } catch {
            err.textContent = "Проверьте файл, аккаунт и пароль копии.";
          }
        },
        "primary",
      ),
      button("Повторить", () => location.reload()),
      button(t.logout, async () => {
        await request("auth/logout", {});
        location.reload();
      }),
    );
    return;
  }
  messenger(user, me);
  if (me.syncFailed)
    root
      .querySelector("aside")
      .prepend(
        text(
          "small",
          "Автокопия не создана. Проверь «Профиль → Резервная копия ключа» перед сменой устройства.",
          "error",
        ),
      );
}
function messenger(user, me) {
  root.className = "shell";
  const list = div("list"),
    network = el("small", { role: "status" }),
    err = alert(),
    search = el("input", {
      type: "search",
      placeholder: t.search,
      autocomplete: "off",
      maxLength: 90,
      spellcheck: false,
      autocapitalize: "none",
      required: true,
    });
  search.setAttribute("aria-label", t.search);
  const find = icon("search", null, "icon", t.find);
  find.type = "submit";
  const searchBox = el("form", { className: "search" }, search, find);
  const found = div("found");
  const tab = (glyph, label, fn, cls) => {
    const b = icon(glyph, fn, "dock-tab " + cls, label);
    b.append(text("span", label));
    return b;
  };
  const chatsTab = tab(
    "chats",
    "Чаты",
    () => {
      if (feed.showing()) {
        history.back();
        return;
      }
      if (panel.querySelector(".ai-log,.saved-log,.room-thread,.id-history")) {
        history.back();
        return;
      }
      search.value = "";
      searchId++;
      found.replaceChildren();
      list.scrollTop = 0;
      org.reset();
    },
    "dock-chats",
  );
  chatsTab.setAttribute("aria-current", "page");
  const dock = el(
    "nav",
    { className: "self dock", ariaLabel: "Разделы Gyert" },
    tab("feed", "Лента", () => feed.open(), "dock-feed"),
    chatsTab,
    tab("ai", "GyertAI", () => openAssistant(), "dock-ai"),
    tab("profile", "Профиль", profile, "selfname"),
  );
  const side = el(
    "aside",
    {},
    div(
      "top",
      mark(),
      text("h1", t.chats),
      theme(),
      icon(
        "community",
        () => {
          rooms({ dialog, user, request, navigate: openRoom });
          dialog.addEventListener("close", reloadJoined, { once: true });
        },
        "community",
        "Группы и каналы",
      ),
      icon("newChat", () => {
        search.focus();
        search.select();
      }),
    ),
    searchBox,
    found,
    network,
    err,
    list,
    dock,
  );
  const panel = el("section", { className: "panel" });
  const dialog = el("dialog");
  root.replaceChildren(side, panel, dialog);
  const feed = createFeed({
    root,
    side,
    dock,
    dialog,
    request,
    people: () => people,
    navigate: openRoom,
  });
  let active = null,
    chats = [],
    closed = false,
    stop = () => {},
    busy = false,
    again = false,
    savedScroll = 0,
    searchId = 0;
  const previews = new Map(),
    typingChats = new Map();
  let previewing = false,
    reloadPreviews = false;
  const preference = "hide-previews:" + user.id;
  let hidePreview = false;
  try {
    hidePreview = localStorage.getItem(preference) === "1";
  } catch {
    hidePreview = true;
  }
  const drafts = new Map(),
    replies = new Map();
  const presence = createPresence({ user, request });
  const wallKey = "gyert-wall-photo-" + user.id;
  function wallForChat(id) {
    try {
      return localStorage.getItem(wallKey + "-" + id) || "";
    } catch {
      return "";
    }
  }
  function paintPanel() {
    panel.dataset.wall =
      (active && wallForChat(active.id)) ||
      document.documentElement.dataset.wall ||
      "default";
    panel.querySelector(".personal-wall")?.remove();
    if (panel.dataset.wall !== "photo") return;
    try {
      const src = localStorage.getItem(wallKey);
      if (src?.startsWith("data:image/jpeg;base64,"))
        panel.append(el("img", { src, alt: "", className: "personal-wall" }));
    } catch {
      /* storage unavailable */
    }
  }
  let joinedRooms = [];
  function allRows() {
    return [...chats, ...joinedRooms].sort(
      (a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at),
    );
  }
  async function reloadJoined() {
    if (closed || document.hidden) return;
    try {
      const rows = await request("rooms/joined");
      if (!closed && JSON.stringify(rows) !== JSON.stringify(joinedRooms)) {
        joinedRooms = rows;
        drawList();
      }
    } catch {
      /* Keep the last list while offline. */
    }
  }
  async function pollRooms() {
    await reloadJoined();
    if (!closed) setTimeout(pollRooms, 15000);
  }
  const org = organizer({
    cloud: openSaved,
    me,
    dialog,
    chats: allRows,
    changed: () => {
      drawList();
      loadPreviews();
    },
    open,
  });
  side.insertBefore(org.bar, list);
  let swipeStart;
  list.addEventListener(
    "touchstart",
    (event) => {
      const point = event.touches[0];
      swipeStart =
        event.touches.length === 1 &&
        point.clientX > 24 &&
        point.clientX < window.innerWidth - 24
          ? point
          : null;
    },
    { passive: true },
  );
  list.ontouchcancel = () => {
    swipeStart = null;
  };
  list.addEventListener(
    "touchend",
    (event) => {
      const start = swipeStart;
      swipeStart = null;
      if (
        !start ||
        event.touches.length ||
        document.querySelector("dialog[open]")
      )
        return;
      const dx = event.changedTouches[0].clientX - start.clientX;
      const dy = event.changedTouches[0].clientY - start.clientY;
      if (Math.abs(dx) < 64 || Math.abs(dx) < 2 * Math.abs(dy)) return;
      const tabs = [...org.bar.querySelectorAll(".folder-tabs button")];
      const index = tabs.findIndex(
        (tab) => tab.getAttribute("aria-pressed") === "true",
      );
      const next = tabs[index - Math.sign(dx)];
      if (next) {
        if (event.cancelable) event.preventDefault();
        next.click();
        list.scrollTop = 0;
      }
    },
    { passive: false },
  );
  const calls = createCalls({
    me,
    request,
    root,
    label: (id, name) => people.name(people.find(id, name)),
    face: (id, name) => people.face(people.find(id, name)),
  });
  const people = createPeople({
    user,
    me,
    request,
    dialog,
    settings: profile,
    trustChanged: () => {
      previews.clear();
      drawList();
      refresh();
    },
    changed() {
      if (closed) return;
      const mine = people.mine();
      side
        .querySelector(".selfname")
        .replaceChildren(
          people.face(mine),
          text("span", "Профиль"),
          text("span", people.name(mine), "dock-name"),
        );
      drawList();
      active?.updateTitle();
      stories.draw();
    },
    async openPeer(p, draft = "") {
      const row = await request("dialogs", { peer_id: p.id });
      if (!closed) {
        dialog.close();
        if (draft && !drafts.has(row.id)) drafts.set(row.id, draft);
        open({ ...row, username: p.username, peer_id: p.id });
      }
    },
  });
  const stories = createStories({ root, user, people, request });
  side.insertBefore(stories.bar, org.bar);
  function toDraft(value) {
    const targets = div("ai-targets");
    const filter = el("input", {
      type: "search",
      placeholder: "Поиск по чатам",
      ariaLabel: "Поиск по чатам",
    });
    function drawTargets() {
      const term = clean(filter).toLowerCase();
      targets.replaceChildren();
      for (const row of chats) {
        const p = people.find(row.peer_id, row.username);
        const label = people.name(p);
        if (row.blocked) continue;
        const names = label + " " + row.username;
        if (!names.toLowerCase().includes(term)) continue;
        const pick = button(
          "",
          () => {
            if (drafts.get(row.id) && !confirm("Заменить черновик?")) return;
            drafts.set(row.id, value);
            dialog.close();
            open(row);
          },
          "row",
        );
        pick.append(people.face(p), text("strong", label));
        targets.append(pick);
      }
      if (!targets.children.length)
        targets.append(text("small", "Нет подходящих чатов"));
    }
    filter.oninput = drawTargets;
    dialog.replaceChildren(
      div(
        "top",
        text("h2", "Выбери чат"),
        icon("close", () => dialog.close()),
      ),
      text("small", "Ответ появится в поле ввода. Отправь его после проверки."),
      filter,
      targets,
    );
    drawTargets();
    dialog.showModal();
  }
  let savedDraft = "",
    retrySaved;
  function openSaved(value = "", sourceFilter = null) {
    if (typeof value !== "string") value = "";
    if (
      value &&
      savedDraft &&
      value !== savedDraft &&
      !confirm("Заменить черновик в Избранном?")
    )
      return;
    if (dialog.open) dialog.close();
    if (feed.showing()) {
      feed.close();
      history.replaceState(null, "", "/");
    }
    if (
      !active &&
      !panel.querySelector(".ai-log,.saved-log,.room-thread,.id-history")
    ) {
      savedScroll = list.scrollTop;
      history.pushState({ chat: true }, "", "/");
    }
    active = null;
    root.classList.add("opened");
    if (value) savedDraft = value;
    const entries = new Map(),
      deleted = new Set();
    const log = div("saved-log history"),
      status = text("small", "Загрузка…"),
      error = text("small", "", "error");
    const field = el("textarea", {
      rows: 1,
      className: "org-note",
      placeholder: "Сообщение себе",
      ariaLabel: "Сообщение себе",
      value: savedDraft,
    });
    const searchSaved = el("input", {
      type: "search",
      placeholder: "Поиск в избранном",
      ariaLabel: "Поиск в избранном",
      hidden: true,
    });
    const send = icon(
      "send",
      () => write(field.value),
      "primary org-note-add",
      "Сохранить текст",
    );
    const legacy = el("details", { className: "saved-old", hidden: true });
    const sources = div("saved-sources");
    let filterSource = sourceFilter;
    const upload = el("input", { type: "file", hidden: true });
    const attach = icon(
      "clip",
      () => upload.click(),
      "icon saved-attach",
      "Добавить файл до 5 МБ",
    );
    upload.onchange = async () => {
      const file = upload.files[0];
      upload.value = "";
      if (!file) return;
      attach.disabled = true;
      error.textContent = "Шифруем файл…";
      try {
        const item = await sealSavedFile(me, crypto.randomUUID(), file);
        await request("saved", item);
        error.textContent = "";
        filterSource = null;
        searchSaved.value = "";
        await sync(true);
      } catch (e) {
        error.textContent =
          e.status === 413
            ? "Лимит файла 5 МБ. Проверь размер и доступное место."
            : "Файл не сохранён.";
      } finally {
        attach.disabled = false;
      }
    };
    const tools = div(
      "saved-options",
      upload,
      searchSaved,
      sources,
      legacy,
      error,
    );
    panel.replaceChildren(
      div(
        "top",
        icon("back", () => history.back()),
        div("summary", text("strong", "Избранное"), status),
        icon(
          "search",
          () => {
            searchSaved.hidden = !searchSaved.hidden;
            if (!searchSaved.hidden) searchSaved.focus();
            else {
              searchSaved.value = "";
              draw();
            }
          },
          "icon",
          "Поиск в избранном",
        ),
      ),
      tools,
      log,
      div("composer", attach, field, send),
    );
    paintPanel();
    drawList();
    let cursor = "0",
      reading = false,
      writing = false,
      again = false;
    const live = () => !closed && log.isConnected;
    field.oninput = () => {
      savedDraft = field.value;
      field.rows = Math.min(5, field.value.split("\n").length);
    };
    field.onkeydown = (e) => {
      if (
        e.key === "Enter" &&
        !e.shiftKey &&
        !e.isComposing &&
        !matchMedia("(pointer: coarse)").matches
      ) {
        e.preventDefault();
        send.click();
      }
    };
    searchSaved.oninput = () => draw();
    function draw(bottom = false) {
      const term = searchSaved.value.trim().toLowerCase();
      const offset = log.scrollTop;
      const frag = document.createDocumentFragment();
      let last;
      const names = new Map(
        chats.map((chat) => [chat.id, "@" + chat.username]),
      );
      const originName = (key) =>
        key ? names.get(key) || "Прошлый чат" : "Мои заметки";
      const groups = new Map();
      for (const n of entries.values())
        groups.set(n.source, (groups.get(n.source) || 0) + 1);
      const tags = new Set();
      for (const entry of entries.values()) {
        if (tags.size >= 30) break;
        for (const tag of entry.body.match(/#[\p{L}\p{N}_]{1,32}/gu) || []) {
          tags.add(tag.toLowerCase());
          if (tags.size >= 30) break;
        }
      }
      const chip = (key, label) => {
        const b = button(label, () => {
          filterSource = key;
          if (key === null) searchSaved.value = "";
          draw(true);
        });
        b.setAttribute("aria-pressed", String(key === filterSource));
        return b;
      };
      sources.replaceChildren();
      if (groups.size > 1 || tags.size || filterSource !== null)
        sources.append(
          chip(null, "Все"),
          ...[...groups].map(([key, count]) =>
            chip(key, originName(key) + " · " + count),
          ),
        );
      for (const tag of tags) {
        const b = button(tag, () => {
          searchSaved.hidden = false;
          searchSaved.value = term === tag ? "" : tag;
          draw();
        });
        b.setAttribute("aria-pressed", String(term === tag));
        sources.append(b);
      }
      for (const n of entries.values()) {
        if (filterSource !== null && filterSource !== n.source) continue;
        if (!(originName(n.source) + " " + n.body).toLowerCase().includes(term))
          continue;
        const day = date(n.time);
        if (last !== day) frag.append(text("small", day, "saved-day"));
        last = day;
        const remove = button("Удалить", async () => {
          if (!confirm("Удалить сообщение из Избранного на всех устройствах?"))
            return;
          remove.disabled = true;
          try {
            await request("saved", { id: n.id, armor: null });
            entries.delete(n.id);
            deleted.add(n.id);
            error.textContent = "";
            draw();
          } catch {
            error.textContent = "Не удалось удалить сообщение.";
            remove.disabled = false;
          }
        });
        frag.append(
          div(
            "saved-bubble" + (n.attachment ? " saved-media" : ""),
            n.source ? text("strong", originName(n.source)) : null,
            n.attachment
              ? fileCard(
                  { ...n, sender_id: me.id },
                  me,
                  {},
                  request,
                  dialog,
                  true,
                )
              : text("p", n.body, "org-saved-body"),
            div(
              "saved-actions",
              copy(n.body),
              remove,
              text("small", clock(n.time)),
            ),
          ),
        );
      }
      if (!frag.childNodes.length)
        frag.append(
          div(
            "saved-empty",
            text(
              "strong",
              term || filterSource !== null
                ? "Ничего не найдено"
                : "Только для тебя",
            ),
            text(
              "small",
              term || filterSource !== null
                ? "Измени запрос или выбери все записи"
                : "Сохраняй тексты и ссылки. Сообщения зашифрованы и доступны на твоих устройствах.",
            ),
          ),
        );
      log.replaceChildren(frag);
      log.scrollTop = bottom ? log.scrollHeight : offset;
    }
    async function sync(bottom = false) {
      if (!live()) return;
      if (reading) {
        again = true;
        return;
      }
      reading = true;
      try {
        let rows;
        do {
          rows = await request("saved?after=" + cursor);
          if (!live()) return;
          const stick =
            bottom || log.scrollHeight - log.scrollTop - log.clientHeight < 60;
          for (const row of rows) {
            if (!live()) return;
            if (row.armor === null) {
              entries.delete(row.id);
              deleted.add(row.id);
            } else {
              try {
                const item = await unpackSaved(me, row.id, row.armor);
                if (!deleted.has(row.id)) entries.set(row.id, item);
              } catch {
                error.textContent =
                  "Не удалось открыть часть сообщений. Проверь ключ на другом устройстве.";
              }
            }
            cursor = row.cursor;
          }
          if (rows.length || !log.children.length) draw(stick);
        } while (rows.length === 40);
        status.textContent = "Синхронизировано · " + entries.size;
      } catch {
        status.textContent = "Нет связи · повторяем подключение";
      } finally {
        reading = false;
        if (again) {
          again = false;
          sync(true);
        }
      }
    }
    async function write(body, n) {
      if (writing || !body.trim()) return;
      if ([...body].length > 4000) {
        error.textContent = "До 4000 символов в сообщении.";
        return;
      }
      writing = send.disabled = true;
      error.textContent = "";
      try {
        const id =
          n?.id ||
          (retrySaved?.body === body ? retrySaved.id : crypto.randomUUID());
        if (n && (entries.has(id) || deleted.has(id))) {
          error.textContent = "Эта запись уже переносилась.";
          return;
        }
        const armor =
          retrySaved?.id === id
            ? retrySaved.armor
            : await packSaved(me, id, body, n?.time);
        if (!n) retrySaved = { id, body, armor };
        await request("saved", { id, armor });
        if (!n) {
          retrySaved = null;
          if (savedDraft === body && live()) {
            field.value = "";
            field.oninput();
          }
        }
        if (!live()) return;
        searchSaved.value = "";
        filterSource = null;
        legacy.open = false;
        await sync(true);
      } catch (e) {
        error.textContent =
          e.status === 413
            ? "Место закончилось. Удали ненужные записи."
            : e.status === 409
              ? "Запись ранее переносилась или изменилась."
              : "Не удалось сохранить. Попробуй ещё раз.";
      } finally {
        writing = send.disabled = false;
      }
    }
    org.legacy().then((rows) => {
      if (!live() || !rows.length) return;
      legacy.hidden = false;
      legacy.append(
        text("summary", "Старые заметки на устройстве · " + rows.length),
        text("small", "Перенос оставит исходную копию в браузере."),
        ...rows.map((n) =>
          button(
            "Перенести · " + n.body.slice(0, 55),
            () => write(n.body, n),
            "secondary",
          ),
        ),
        button(
          "Управление местными копиями",
          () => org.localNotes(),
          "secondary",
        ),
      );
    });
    async function poll() {
      if (!live()) return;
      if (!document.hidden) await sync();
      if (live()) setTimeout(poll, 5000);
    }
    poll();
  }
  const showAI = assistantChat(panel, request, me, toDraft);
  function openAssistant() {
    if (feed.showing()) {
      feed.close();
      history.replaceState(null, "", "/");
    }
    if (panel.querySelector(".ai-log")) return;
    if (
      !active &&
      !panel.querySelector(".saved-log,.room-thread,.id-history")
    ) {
      savedScroll = list.scrollTop;
      history.pushState({ chat: true }, "", "/");
    }
    active = null;
    root.classList.add("opened");
    showAI();
    paintPanel();
    drawList();
  }
  const reloadPeople = () =>
    people.load().catch((e) => {
      if (!closed) err.textContent = errorText(e);
    });
  let initial = true;
  const queue = outbox(
    request,
    (sent) => {
      active?.pending();
      if (sent) refresh();
    },
    async (item) => {
      const to = await contact(me, item.chat, request, item.recipient);
      await requireTrust(me, to);
      await uploadFile(me, to, item, request);
      return seal(
        me,
        to,
        item.client_message_id,
        item.body,
        item.reply,
        item.attachment,
      );
    },
    async (item) =>
      requireTrust(me, await contact(me, item.chat, request, item.recipient)),
  );
  async function request(path, data, opts) {
    if (closed) throw Error();
    try {
      if (
        data?.password &&
        [
          "account/delete",
          "sessions/revoke-others",
          "account/password",
          "profile/username",
        ].includes(path)
      ) {
        const state = await api("key/sync", undefined, { user: user.id });
        data = { ...data };
        if (state.salt)
          data.password = (
            await deriveSync(data.password, state.salt)
          ).credential;
        if (path === "account/password") {
          const salt = syncSalt();
          const keys = await deriveSync(data.newPassword, salt);
          data.newPassword = keys.credential;
          data.sync = { salt, armor: await syncEnvelope(me, keys.wrap) };
        }
      }
      return await api(path, data, { ...opts, user: user.id });
    } catch (e) {
      if (e.status === 401) exit(t.again);
      throw e;
    }
  }
  function exit(reason = "") {
    if (closed) return;
    closed = true;
    active = null;
    stop();
    presence.stop();
    feed.close();
    calls.stop();
    stories.stop();
    clearTimeout(scrollTimer);
    queue.stop();
    previews.clear();
    for (const timeout of typingChats.values()) clearTimeout(timeout);
    typingChats.clear();
    drafts.clear();
    replies.clear();
    window.removeEventListener("online", queue.resume);
    window.removeEventListener("beforeunload", leave);
    window.removeEventListener("storage", preferenceChanged);
    window.removeEventListener("popstate", back);
    document.removeEventListener("visibilitychange", seen);
    history.replaceState(null, "", "/");
    auth(false, "", reason);
  }
  function leave(e) {
    if (queue.list().length) {
      e.preventDefault();
      e.returnValue = true;
    }
  }
  function preferenceChanged(event) {
    if (event.key !== preference) return;
    hidePreview = event.newValue === "1";
    const toggle = dialog.querySelector(".preview-toggle input");
    if (toggle) toggle.checked = !hidePreview;
    previews.clear();
    drawList();
    loadPreviews();
  }
  function seen() {
    if (!document.hidden) active?.read();
  }
  function securityPanel(change, refreshSessions) {
    const password = (title, current = false) =>
      field(title, {
        type: "password",
        minLength: 12,
        maxLength: 128,
        autocomplete: current ? "current-password" : "new-password",
      });
    const old = password(t.oldPassword, true);
    const next = change && password(t.newPassword);
    const confirmNew = change && password(t.repeatPassword);
    const status = el("small", { role: "status" });
    const save = submit(change ? t.changePassword : t.revokeAll);
    const form = el(
      "form",
      { className: "security-form" },
      text("small", t.revokeNotice),
      old.node,
      change ? next.node : null,
      change ? confirmNew.node : null,
      status,
      save,
    );
    const panel = el(
      "details",
      { className: "security-panel" },
      text("summary", change ? t.changePassword : t.revokeAll),
      form,
    );
    panel.ontoggle = () => {
      if (!panel.open) {
        form.reset();
        status.textContent = "";
      }
    };
    form.onsubmit = async (e) => {
      e.preventDefault();
      if (save.disabled) return;
      status.className = "error";
      if (change && next.input.value !== confirmNew.input.value) {
        status.textContent = t.mismatch;
        confirmNew.input.focus();
        return;
      }
      if (change && old.input.value === next.input.value) {
        status.textContent = t.samePassword;
        next.input.focus();
        return;
      }
      const data = { password: old.input.value };
      if (change) data.newPassword = next.input.value;
      save.disabled = true;
      status.textContent = "";
      try {
        const result = await request(
          change ? "account/password" : "sessions/revoke-others",
          data,
        );
        form.reset();
        status.className = "";
        status.textContent =
          (change ? t.changed + " " : "") + t.ended + " " + result.revoked;
        await refreshSessions();
      } catch (err) {
        old.input.value = "";
        status.textContent =
          err.status === 403 ? t.wrongPassword : errorText(err);
      } finally {
        save.disabled = false;
      }
    };
    return panel;
  }
  function syncPanel() {
    const node = div("sync-state", text("small", "Проверяем автокопию…"));
    async function read() {
      try {
        const state = await request("key/sync");
        if (state.armor) {
          node.replaceChildren(
            text("strong", "Автовосстановление включено"),
            text(
              "small",
              "Для входа на другом устройстве достаточно пароля аккаунта. Отдельная копия ниже — для страховки.",
            ),
          );
          return;
        }
        const fieldPass = field("Пароль аккаунта", {
          type: "password",
          autocomplete: "current-password",
          minLength: 12,
          maxLength: 128,
        });
        const problem = alert();
        node.replaceChildren(
          text("strong", "Автовосстановление"),
          text(
            "small",
            "Подтверди пароль один раз на этом устройстве. Сервер сохранит зашифрованную копию ключа.",
          ),
          fieldPass.node,
          button(
            "Включить автовосстановление",
            async (e) => {
              const b = e.currentTarget;
              if (!fieldPass.input.reportValidity()) return;
              b.disabled = true;
              try {
                await enableSync(me, request, fieldPass.input.value, state);
                await read();
              } catch (e) {
                problem.textContent =
                  e.status === 403
                    ? "Проверь пароль аккаунта."
                    : "Не удалось включить. Открой профиль заново.";
              } finally {
                fieldPass.input.value = "";
                b.disabled = false;
              }
            },
            "primary auto-enable",
          ),
          problem,
        );
      } catch {
        node.replaceChildren(button("Проверить автокопию снова", read));
      }
    }
    queueMicrotask(() => {
      const group = node.closest("details");
      if (group)
        group.ontoggle = () => {
          if (group.open) read();
          else node.querySelectorAll("input").forEach((i) => (i.value = ""));
        };
    });
    return node;
  }
  function profile() {
    const sessions = div("sessions"),
      problem = alert();
    async function load() {
      try {
        const rows = await request("sessions");
        sessions.replaceChildren(
          ...rows.map((s) =>
            div(
              "session",
              text("small", date(s.created_at) + " · " + clock(s.created_at)),
              s.current
                ? text("small", t.current)
                : button(
                    t.end,
                    async () => {
                      try {
                        await request(
                          "sessions/" + s.id,
                          {},
                          { method: "DELETE" },
                        );
                        await load();
                      } catch (e) {
                        problem.textContent = errorText(e);
                      }
                    },
                    "secondary",
                  ),
            ),
          ),
        );
      } catch (e) {
        problem.textContent = errorText(e);
      }
    }
    const pass = field("Отдельный пароль копии · от 16 символов", {
      type: "password",
      autocomplete: "new-password",
    });
    const deletion = field("Для удаления введите пароль аккаунта", {
      type: "password",
      autocomplete: "current-password",
    });
    deletion.node.hidden = true;
    const previewToggle = el("input", {
      type: "checkbox",
      role: "switch",
      checked: !hidePreview,
    });
    previewToggle.onchange = () => {
      hidePreview = !previewToggle.checked;
      try {
        localStorage.setItem(preference, hidePreview ? "1" : "0");
      } catch {
        /* Session only */
      }
      previews.clear();
      drawList();
      loadPreviews();
    };
    dialog.replaceChildren(
      div(
        "top",
        text("h2", "Профиль", "settings-heading"),
        icon("close", () => dialog.close()),
      ),
      el(
        "form",
        {
          role: "search",
          autocomplete: "off",
          onsubmit: (event) => event.preventDefault(),
        },
        el("input", {
          type: "search",
          name: "settings-filter",
          autocomplete: "off",
          className: "settings-search",
          placeholder: "Поиск по настройкам",
          ariaLabel: "Поиск по настройкам",
        }),
      ),
      people.dashboard(),
      el(
        "label",
        { className: "people-switch preview-toggle" },
        "Текст в списке чатов",
        previewToggle,
      ),
      installPanel(),

      ["dev", "nik"].includes(user.username)
        ? el(
            "details",
            { className: "account-group" },
            text("summary", "Электронная почта"),
            mailFields(request).node,
          )
        : null,
      el(
        "details",
        { className: "account-group" },
        text("summary", "Сеансы и безопасность"),
        text("h3", t.sessions),
        sessions,
        securityPanel(false, load),
        securityPanel(true, load),
      ),
      el(
        "details",
        { className: "account-group backup-group" },
        text("summary", "Резервная копия ключа"),
        syncPanel(),
        text("h3", "Дополнительная копия"),
        text(
          "small",
          "Сохраните копию перед сменой устройства. При очистке данных браузера без копии доступ к переписке будет потерян.",
        ),
        text("code", me.pub.getFingerprint(), "fingerprint"),
        pass.node,
        button(
          "Сохранить в Gyert",
          async (e) => {
            const btn = e.currentTarget;
            btn.disabled = true;
            try {
              const armor = await backup(me, pass.input.value);
              await request("key/backup", { armor });
              pass.input.value = "";
              btn.textContent = "Копия сохранена";
            } catch (err) {
              btn.textContent =
                err.status === 409
                  ? "Копия уже есть"
                  : pass.input.value.length < 16
                    ? "Пароль от 16 символов"
                    : "Повторить сохранение";
            } finally {
              btn.disabled = false;
            }
          },
          "primary cloud-save",
        ),
        text(
          "small",
          "На новом устройстве Gyert сам загрузит копию. Запомни отдельный пароль. Без него восстановление невозможно.",
        ),
        button(
          "Удалить дополнительную копию",
          async (e) => {
            const btn = e.currentTarget;
            if (
              !confirm(
                "Удали копию только если сохранил ключ на другом устройстве или в файле. Продолжить?",
              )
            )
              return;
            try {
              await request("key/backup", {}, { method: "DELETE" });
              btn.textContent = "Копия удалена";
            } catch {
              btn.textContent = "Повторить удаление";
            }
          },
          "secondary",
        ),
        button(
          "Скачать защищённую копию",
          async () => {
            try {
              const data = await backup(me, pass.input.value);
              pass.input.value = "";
              const href = URL.createObjectURL(
                new Blob([data], { type: "application/octet-stream" }),
              );
              el("a", { href, download: "gyert-key.asc" }).click();
              setTimeout(() => URL.revokeObjectURL(href), 30000);
            } catch {
              problem.textContent =
                "Используйте отдельный пароль от 16 символов.";
            }
          },
          "secondary",
        ),
      ),
      footer(),
      deletion.node,
      button(
        "Удалить аккаунт",
        async () => {
          if (deletion.node.hidden) {
            deletion.node.hidden = false;
            deletion.input.focus();
            return;
          }
          if (!deletion.input.reportValidity()) return;
          if (
            !confirm(
              "Удалить аккаунт и всю личную переписку для обоих участников? Исчезнут ваши подарки, публикации, созданные вами группы и каналы со всеми записями. Отменить нельзя.",
            )
          )
            return;
          const password = deletion.input.value;
          deletion.input.value = "";
          if (!password) return;
          try {
            await request("account/delete", { password });
            await forget(user.id);
            await org.erase().catch(() => {});
            exit();
          } catch {
            problem.textContent =
              "Не удалось удалить аккаунт. Проверьте пароль.";
          }
        },
        "danger",
      ),
      problem,
      button(
        t.logout,
        async () => {
          if (queue.list().length && !confirm(t.pending)) return;
          try {
            await request("auth/logout", {});
            exit();
          } catch (e) {
            problem.textContent = errorText(e);
          }
        },
        "secondary danger",
      ),
    );
    const menu = dialog.querySelector(".people-menu");
    function shortcut(glyph, label, fn) {
      const b = icon(glyph, () => fn(), "people-link shortcut", label);
      b.append(text("span", label), text("span", "›"));
      return b;
    }
    menu.querySelector(".profile-summary").after(
      shortcut("bookmark", "Избранное", org.saved),
      shortcut("folder", "Папки с чатами", org.manage),
      shortcut("privacy", "Устройства", () => {
        const group = dialog.querySelector(
          ".account-group:has(.security-panel)",
        );
        if (group) {
          group.open = true;
          group.scrollIntoView({ block: "start" });
        }
      }),
      div("fi-preview", text("strong", "Gyert Fi"), text("span", "Скоро")),
    );
    const styles = [
      "default",
      "sea",
      "violet",
      "forest",
      "dusk",
      "night",
      "dots",
      "plain",
    ];
    const choices = div("wallpapers");
    function paint(value) {
      document.documentElement.dataset.wall = value;
      paintPanel();
      Array.from(choices.children).forEach((b, i) =>
        b.setAttribute("aria-pressed", String(styles[i] === value)),
      );
    }
    [
      "Обычный",
      "Море",
      "Сирень",
      "Лес",
      "Закат",
      "Космос",
      "Горошек",
      "Без узора",
    ].forEach((label, i) => {
      const b = button(
        label,
        () => {
          paint(styles[i]);
          try {
            localStorage.setItem("gyert-wall", styles[i]);
          } catch {
            /* session only */
          }
        },
        "wall-" + styles[i],
      );
      choices.append(b);
    });
    paint(document.documentElement.dataset.wall || "default");
    const palettes = div("style-palette");
    for (const [key, label] of [
      ["blue", "Лазурь"],
      ["jade", "Нефрит"],
      ["plum", "Аметист"],
      ["ember", "Закат"],
    ]) {
      const btn = button(
        label,
        () => {
          document.documentElement.dataset.palette = key;
          try {
            localStorage.setItem("gyert-palette", key);
          } catch {
            /* session */
          }
          for (const child of palettes.children)
            child.setAttribute("aria-pressed", String(child === btn));
        },
        "palette-" + key,
      );
      btn.setAttribute(
        "aria-pressed",
        String((document.documentElement.dataset.palette || "blue") === key),
      );
      palettes.append(btn);
    }
    const size = el("input", {
      type: "range",
      min: "14",
      max: "22",
      step: "2",
      value: document.documentElement.dataset.chatSize || "16",
      ariaLabel: "Размер текста сообщений",
    });
    const sample = div(
      "style-preview",
      text("p", "Как тебе новый фон?"),
      text("p", "Оставим этот!"),
    );
    size.oninput = () => {
      document.documentElement.dataset.chatSize = size.value;
      try {
        localStorage.setItem("gyert-chat-size", size.value);
      } catch {
        /* session */
      }
    };
    const custom = el("input", {
      type: "file",
      accept: "image/jpeg,image/png,image/webp",
      hidden: true,
    });
    const note = text(
      "small",
      "Фото хранится в этом браузере для текущего аккаунта. Выбирай несекретные изображения.",
    );
    custom.onchange = async () => {
      const file = custom.files[0];
      custom.value = "";
      if (!file) return;
      try {
        if (
          file.size > 10000000 ||
          !["image/jpeg", "image/png", "image/webp"].includes(file.type)
        )
          throw Error();
        const pic = await createImageBitmap(file);
        const ratio = Math.min(1, 1440 / Math.max(pic.width, pic.height));
        const canvas = el("canvas", {
          width: Math.max(1, Math.round(pic.width * ratio)),
          height: Math.max(1, Math.round(pic.height * ratio)),
        });
        canvas
          .getContext("2d")
          .drawImage(pic, 0, 0, canvas.width, canvas.height);
        pic.close();
        if (closed || !custom.isConnected) return;
        localStorage.setItem(wallKey, canvas.toDataURL("image/jpeg", 0.76));
        paint("photo");
        localStorage.setItem("gyert-wall", "photo");
        note.textContent = "Фото установлено на этом устройстве.";
      } catch {
        note.textContent =
          "Не удалось сохранить фон. Выбери JPG, PNG или WebP до 10 МБ и проверь свободное место.";
      }
    };
    const clearPhoto = button(
      "Удалить фото фона",
      () => {
        try {
          localStorage.removeItem(wallKey);
          choices.firstChild.click();
          note.textContent = "Фото удалено.";
        } catch {
          note.textContent = "Хранилище недоступно.";
        }
      },
      "secondary",
    );
    const appearance = el(
      "details",
      { className: "account-group appearance" },
      text("summary", "Оформление"),
      div("org-entry", text("span", "Светлая и тёмная тема"), theme()),
      text("small", "Фон чатов на этом устройстве"),
      choices,
      custom,
      button("Выбрать своё фото", () => custom.click(), "secondary"),
      clearPhoto,
      note,
      text("small", "Цвет сообщений"),
      palettes,
      text("small", "Размер текста"),
      size,
      sample,
    );
    menu.after(appearance);
    const filter = dialog.querySelector(".settings-search");
    const reset = button(
      "Показать все настройки",
      () => {
        filter.value = "";
        filter.oninput();
        dialog.scrollTop = 0;
        filter.focus();
      },
      "secondary",
    );
    reset.hidden = true;
    filter.parentElement.after(reset);
    filter.oninput = () => {
      const q = filter.value.trim().toLowerCase();
      const rows = Array.from(
        dialog.querySelectorAll(".people-link,.account-group,.preview-toggle"),
      );
      const matches = rows.filter((row) =>
        (row.querySelector("summary") || row).textContent
          .toLowerCase()
          .includes(q),
      );
      // A saved login may be autofilled here. Never leave an empty profile.
      const filtering = Boolean(q && matches.length);
      for (const row of rows) row.hidden = filtering && !matches.includes(row);
      menu.querySelector(".profile-summary").hidden = filtering;
      reset.hidden = !q;
      reset.textContent = filtering
        ? "Показать все настройки"
        : "Совпадений нет · Очистить поиск";
    };
    dialog.onclose = () => {
      dialog.querySelectorAll('input[type="password"]').forEach((input) => {
        input.value = "";
      });
    };
    if (!dialog.open) dialog.showModal();
    dialog.scrollTop = 0;
    load();
  }
  function back() {
    if (feed.showing()) {
      feed.close();
      refresh();
      return;
    }
    active = null;
    root.classList.remove("opened");
    panel.replaceChildren(
      div("welcome", mark(), text("h2", t.select), text("p", t.intro)),
    );
    drawList();
    list.scrollTop = savedScroll;
  }
  const version = (row) => [row.peer_id, row.last_seq, row.removed].join("/");
  function previewText(row) {
    if (row.blocked) return "Заблокирован";
    if (typingChats.has(row.id)) return "печатает…";
    if (drafts.get(row.id) || replies.has(row.id))
      return (
        t.draft +
        (!hidePreview && drafts.get(row.id)
          ? " · " + drafts.get(row.id).slice(0, 100)
          : "")
      );
    if (!row.last_seq) return t.noMessages;
    const entry = previews.get(row.id);
    return (
      (!hidePreview && entry?.version === version(row) && entry.value) ||
      "Сообщение"
    );
  }
  // Limit background work to the first screen. Never acknowledge a read, pin
  // a new key, save plaintext, or preview a disappearing or legacy message.
  async function loadPreviews() {
    if (closed || hidePreview || document.hidden) return;
    if (previewing) {
      reloadPreviews = true;
      return;
    }
    previewing = true;
    try {
      const current = new Map(
        chats
          .filter((r) => !r.blocked && r.last_seq)
          .map((row) => [row.id, row]),
      );
      for (const [id, p] of previews)
        if (!current.has(id) || version(current.get(id)) !== p.version)
          previews.delete(id);
      // Only fetch the visible area and a few rows of overscan.
      const height = list.firstElementChild?.offsetHeight || 77;
      const start = Math.max(0, Math.floor(list.scrollTop / height) - 1);
      const todo = Array.from(list.children)
        .slice(
          start,
          start + Math.max(12, Math.ceil(list.clientHeight / height) + 3),
        )
        .map((n) => current.get(n.dataset.dialog))
        .filter((r) => r && !previews.has(r.id));
      while (previews.size > 90) previews.delete(previews.keys().next().value);
      async function worker() {
        while (todo.length && !closed && !hidePreview && !document.hidden) {
          const row = todo.shift(),
            entry = { version: version(row), value: "" };
          previews.set(row.id, entry);
          try {
            const peer = await contact(me, row.id, request, row.peer_id, true);
            await requireTrust(me, peer);
            if (previews.get(row.id) !== entry) continue;
            const [m] = await request(
              "dialogs/" + row.id + "/messages?limit=1",
            );
            if (
              !m ||
              m.seq !== row.last_seq ||
              m.deleted ||
              m.expires_at ||
              m.format !== "openpgp-v1"
            )
              continue;
            const { body, attachment } = await openMessage(me, peer, m);
            const value =
              typeof body === "string"
                ? body.trim() || attachment?.name
                : "Обновление в чате";
            if (
              !value ||
              closed ||
              hidePreview ||
              previews.get(row.id) !== entry
            )
              continue;
            entry.value =
              (m.sender_id === user.id ? "Вы: " : "") +
              [...value].slice(0, 110).join("").replace(/\s+/gu, " ");
            const item = list.querySelector(
              '[data-dialog="' + CSS.escape(row.id) + '"] .snippet',
            );
            if (
              item &&
              !row.blocked &&
              version(chats.find((r) => r.id === row.id) || {}) ===
                entry.version
            )
              item.textContent = previewText(row);
          } catch {
            if (previews.get(row.id) === entry) previews.delete(row.id);
          }
        }
      }
      await Promise.all([worker(), worker()]);
    } finally {
      previewing = false;
      if (reloadPreviews) {
        reloadPreviews = false;
        loadPreviews();
      }
    }
  }
  let scrollTimer;
  list.addEventListener(
    "scroll",
    () => {
      clearTimeout(scrollTimer);
      scrollTimer = setTimeout(loadPreviews, 180);
    },
    { passive: true },
  );
  function drawList() {
    const pos = list.scrollTop;
    const term = clean(search).toLocaleLowerCase(t.locale);
    const combined = allRows();
    org.updateCounts(combined);
    const results = org.filter(combined).filter((row) => {
      if (row.kind) return row.title.toLocaleLowerCase(t.locale).includes(term);
      if (!term) return true;
      const p = people.find(row.peer_id, row.username);
      return [p.nickname, p.alias, p.username].some((value) =>
        value?.toLocaleLowerCase(t.locale).includes(term),
      );
    });
    const ai = button("", openAssistant, "ai-contact");
    ai.append(
      mark(),
      div(
        "summary",
        text("strong", "GyertAI"),
        text("span", "Ассистент", "ai-caption"),
      ),
    );
    const idBot = button("", openIdBot, "room-contact id-bot");
    idBot.append(
      div("saved-icon", "ID"),
      div(
        "summary",
        channelTitle({ title: "@GyertIDBot", verified: true, bot: true }),
        text("span", "Узнать ID по юзернейму", "ai-caption"),
      ),
    );
    const favorites = button("", () => openSaved(), "saved-contact");
    favorites.append(
      div("saved-icon", symbol("bookmark")),
      div(
        "summary",
        text("strong", "Избранное"),
        text("span", savedDraft ? "Черновик" : "Личный чат", "ai-caption"),
      ),
    );
    list.replaceChildren(
      ...(org.all() && (!term || "избранное".includes(term))
        ? [favorites]
        : []),
      ...(org.all() && (!term || "gyertai".includes(term)) ? [ai] : []),
      ...(org.all() && (!term || "@gyertidbot".includes(term)) ? [idBot] : []),
      ...results.map((row) => {
        const line = button(
          "",
          () => {
            if (term) {
              search.value = "";
              searchId++;
              found.replaceChildren();
            }
            open(row);
          },
          row.kind
            ? "room-contact" +
                (panel.querySelector(".room-thread")?.dataset.room === row.id
                  ? " chosen"
                  : "")
            : "row" + (active?.id === row.id ? " chosen" : ""),
        );
        line.dataset.dialog = row.id;
        const time =
          date(row.updated_at) === date(Date.now())
            ? clock(row.updated_at)
            : new Date(row.updated_at).toLocaleDateString(t.locale, {
                day: "numeric",
                month: "short",
              });
        if (row.kind) {
          const label = row.kind === "group" ? "Группа" : "Канал";
          line.append(
            div("saved-icon", symbol("community")),
            div(
              "summary",
              channelTitle(row),
              text(
                "span",
                label + (!hidePreview && row.body ? " · " + row.body : ""),
                "snippet",
              ),
            ),
            div(
              "meta",
              text("small", time),
              row.unread ? text("b", String(row.unread)) : null,
            ),
          );
          org.bind(line, row);
          return line;
        }
        const person = people.find(row.peer_id, row.username);
        const temporary =
          typingChats.has(row.id) || drafts.get(row.id) || replies.has(row.id);
        line.append(
          people.face(person),
          div(
            "summary",
            text("strong", people.name(person)),
            text(
              "span",
              previewText(row),
              "snippet" + (temporary ? " highlighted" : ""),
            ),
          ),
          div(
            "meta",
            text("small", time),
            row.unread ? text("b", String(row.unread)) : null,
          ),
        );
        org.bind(line, row);
        return line;
      }),
    );
    if (!results.length) {
      const unread = org.bar.querySelector(".org-unread[aria-pressed=true]");
      const label = term
        ? "Нет совпадений"
        : unread
          ? "Всё прочитано"
          : chats.length
            ? "Здесь пока пусто"
            : "Первая переписка";
      const tip = term
        ? "Для поиска по точному @имени нажми на лупу."
        : unread
          ? "Здесь появятся новые сообщения."
          : chats.length
            ? "Выбери другую папку или открой все чаты."
            : t.empty;
      list.append(div("quiet", mark(), text("strong", label), text("p", tip)));
    }
    list.scrollTop = pos;
  }
  search.oninput = () => {
    searchId++;
    found.replaceChildren();
    drawList();
    clearTimeout(scrollTimer);
    scrollTimer = setTimeout(loadPreviews, 220);
    list.scrollTop = 0;
  };
  searchBox.onsubmit = (e) => {
    e.preventDefault();
    lookupProfile(false);
  };
  async function lookupProfile(fromLink) {
    const id = ++searchId;
    found.replaceChildren();
    try {
      const value = clean(search)
          .replace(
            /^(?:https:\/\/)?([a-z][a-z0-9]{0,31})\.gyert\.ru\/?(?:\?[^#]*)?$/i,
            "$1",
          )
          .replace(
            /^https:\/\/gyert\.(?:onrender\.com|ru)\/(?:u\/)?(?!(?:id\/))/i,
            "",
          ),
        match =
          /^(?:https:\/\/gyert\.(?:onrender\.com|ru)\/)?id\/([1-9][0-9]{0,17})$/i.exec(
            value,
          );
      if (fromLink && user.username.toLowerCase() === value.toLowerCase()) {
        search.value = "";
        profile();
        return;
      }
      const peer = await request(
        "users/lookup",
        match ? { number: match[1] } : { username: value },
      );
      if (id !== searchId) return;
      const start = button(
        t.start,
        async () => {
          start.disabled = true;
          try {
            const row = await request("dialogs", { peer_id: peer.id });
            if (closed || id !== searchId) return;
            search.value = "";
            found.replaceChildren();
            open({ ...row, username: peer.username, peer_id: peer.id });
          } catch (e) {
            err.textContent = errorText(e);
            start.disabled = false;
          }
        },
        "secondary",
      );
      const remote = await request("profiles/" + peer.id);
      const entry = people.find(peer.id, peer.username);
      const resultProfile = {
        ...remote,
        alias: entry.alias,
        ownPhoto: entry.ownPhoto,
      };
      if (id !== searchId || closed) return;
      if (fromLink && !dialog.open && !active) {
        search.value = "";
        drawList();
        people.person(resultProfile);
        return;
      }
      found.append(
        div(
          "match",
          people.face(resultProfile),
          div(
            "summary",
            text("strong", people.name(resultProfile)),
            resultProfile.alias || resultProfile.nickname
              ? text("small", "@" + resultProfile.username)
              : null,
          ),
          start,
        ),
      );
    } catch (e) {
      if (id === searchId)
        found.append(
          text("p", e.status === 400 ? t.badName : errorText(e), "error"),
        );
    }
  }
  async function refresh(event) {
    if (!closed && event?.type === "stories.updated") return stories.refresh();
    if (!closed && ["reconnect", "profile.updated"].includes(event?.type))
      stories.refresh();
    if (!closed && event?.type === "call") return calls.receive(event);
    if (!closed && event?.type === "reconnect") calls.resume();
    if (!closed && event?.type === "privacy.updated") presence.invalidate();
    if (event?.type === "typing") {
      if (active?.id === event.dialog_id) active.typing();
      if (
        !closed &&
        chats.some((r) => r.id === event.dialog_id && !r.blocked)
      ) {
        clearTimeout(typingChats.get(event.dialog_id));
        typingChats.set(
          event.dialog_id,
          setTimeout(() => {
            typingChats.delete(event.dialog_id);
            drawList();
          }, 4200),
        );
        drawList();
      }
      return;
    }
    if (!closed && ["profile.updated", "reconnect"].includes(event?.type))
      reloadPeople();
    if (closed) return;
    if (busy) {
      again = true;
      return;
    }
    busy = true;
    try {
      const rows = await request("dialogs");
      if (closed) return;
      if (initial || rows.some((r) => !chats.some((old) => old.id === r.id)))
        reloadPeople();
      if (!initial)
        people.incoming(rows, chats, feed.showing() ? undefined : active?.id);
      initial = false;
      for (const r of rows) {
        if (
          typingChats.has(r.id) &&
          chats.find((c) => c.id === r.id)?.last_seq !== r.last_seq
        ) {
          clearTimeout(typingChats.get(r.id));
          typingChats.delete(r.id);
        }
      }
      chats = rows;
      drawList();
      loadPreviews();
      err.textContent = "";
      const current = active;
      if (current && !feed.showing())
        await current.sync(rows.find((row) => row.id === current.id)?.last_seq);
    } catch (e) {
      err.textContent = errorText(e);
      if (active) active.problem.textContent = errorText(e);
    } finally {
      busy = false;
      if (again) {
        again = false;
        refresh();
      }
    }
  }
  const idHistory = [];
  function openIdBot() {
    if (dialog.open) dialog.close();
    if (!root.classList.contains("opened")) {
      savedScroll = list.scrollTop;
      history.pushState({ chat: true }, "", "/");
    }
    active = null;
    root.classList.add("opened");
    const log = div("history id-history"),
      field = el("input", {
        placeholder: "@юзернейм",
        ariaLabel: "Юзернейм",
        maxLength: 33,
        required: true,
        autocomplete: "off",
      });
    const submit = el(
      "button",
      { type: "submit", className: "primary" },
      "Отправить",
    );
    const form = el("form", { className: "composer id-form" }, field, submit);
    const draw = () => {
      log.replaceChildren(
        text("p", "Пришли @юзернейм, и я покажу ID аккаунта.", "id-reply"),
        ...idHistory.map(({ name, answer, number }) =>
          div(
            "id-turn",
            text("p", name, "id-query"),
            div(
              "id-reply",
              text("p", answer),
              number ? copy(number, "Скопировать ID") : null,
            ),
          ),
        ),
      );
      log.scrollTop = log.scrollHeight;
    };
    form.onsubmit = async (e) => {
      e.preventDefault();
      if (submit.disabled) return;
      const name = field.value.trim();
      if (!name) return;
      field.value = "";
      submit.disabled = true;
      const turn = { name, answer: "Ищу…" };
      idHistory.push(turn);
      if (idHistory.length > 40) idHistory.shift();
      draw();
      try {
        const result = await request("bots/identity", {
          username: name.replace(/^@/, ""),
        });
        turn.number = result.number;
        turn.answer = "@" + result.username + " · ID " + result.number;
      } catch (e) {
        turn.answer =
          e.status === 429
            ? "Слишком много запросов. Попробуй позже."
            : e.status === 400 || e.status === 404
              ? "Аккаунт не найден. Проверь @юзернейм."
              : "Нет связи. Попробуй ещё раз.";
      } finally {
        submit.disabled = false;
        draw();
      }
    };
    panel.replaceChildren(
      div(
        "top",
        icon("back", () => history.back()),
        div(
          "summary",
          channelTitle({ title: "@GyertIDBot", verified: true, bot: true }),
          text("small", "Системный бот · История до выхода"),
        ),
      ),
      log,
      form,
    );
    draw();
    drawList();
  }
  function openRoom(id) {
    if (dialog.open) dialog.close();
    if (dialog.querySelector(".rooms")) dialog.replaceChildren();
    const fromFeed = feed.showing();
    if (fromFeed) {
      feed.close();
      history.replaceState({ chat: true }, "", "/");
    }
    if (!root.classList.contains("opened")) {
      savedScroll = list.scrollTop;
      if (!fromFeed) history.pushState({ chat: true }, "", "/");
    }
    active = null;
    root.classList.add("opened");
    const host = div("room-thread");
    host.dataset.room = id;
    panel.replaceChildren(host);
    rooms({ dialog, request, channel: id, panel: host, changed: reloadJoined });
    drawList();
  }
  function open(row) {
    if (row.kind) return openRoom(row.id);
    if (feed.showing()) {
      feed.close();
      history.replaceState(null, "", "/");
    }
    if (
      !active &&
      !panel.querySelector(".ai-log,.saved-log,.room-thread,.id-history")
    ) {
      savedScroll = list.scrollTop;
      history.pushState({ chat: true }, "", "/");
    }
    const id = row.id,
      path = "dialogs/" + id;
    let peer;
    const security = async () => {
      const shown = peer;
      const verified =
        shown && (await verifiedContact(me, shown).catch(() => false));
      if (active !== current) return;
      const info = alert();
      const block = chats.find((c) => c.id === id)?.blocked;
      async function safety(reason) {
        try {
          await request(path + "/safety", {
            block: reason ? true : !block,
            reason,
          });
          dialog.close();
          refresh();
        } catch {
          info.textContent = t.network;
        }
      }
      dialog.replaceChildren(
        div(
          "top",
          text("h2", "Защита чата"),
          icon("close", () => dialog.close()),
        ),
        text(
          "p",
          "Сравните оба отпечатка с собеседником при встрече или по другому доверенному каналу.",
        ),
        text("strong", "@" + user.username),
        text("code", me.pub.getFingerprint(), "fingerprint"),
        text("strong", "@" + person().username),
        text(
          "code",
          shown?.pub.getFingerprint() ?? "Ключ не подтверждён",
          "fingerprint",
        ),
        shown
          ? button(
              verified
                ? "Ключи сверены на этом устройстве ✓"
                : "Я сверил оба отпечатка",
              async (e) => {
                const btn = e.currentTarget;
                try {
                  await verifyContact(me, shown);
                  refresh();
                  btn.disabled = true;
                  btn.textContent = "Ключи сверены на этом устройстве ✓";
                } catch {
                  info.textContent = "Не удалось сохранить отметку";
                }
              },
              "secondary trust-peer",
            )
          : "",
        button(
          block ? "Разблокировать" : "Заблокировать",
          () => safety(),
          "secondary",
        ),
        text(
          "small",
          "Жалоба блокирует пользователя. Передаётся только причина и идентификаторы участников.",
        ),
        ...[
          ["spam", "Спам"],
          ["fraud", "Мошенничество"],
          ["abuse", "Травля"],
        ].map(([reason, label]) =>
          button("Пожаловаться · " + label, () => safety(reason), "danger"),
        ),
        info,
      );
      dialog.showModal();
    };
    const findInChat = icon(
      "search",
      () => toggleSearch(searchBar.hidden),
      "search-chat",
      t.findText,
    );
    const person = () => people.find(row.peer_id, row.username);
    const ttl = el(
      "select",
      { className: "timer-choice" },
      ...[
        ["0", "Не удалять"],
        ["60", "Через минуту"],
        ["3600", "Через час"],
        ["86400", "Через сутки"],
        ["604800", "Через неделю"],
      ].map(([value, label]) => el("option", { value }, label)),
    );
    const reminder = button("", () => title.click(), "timer-note");
    reminder.hidden = true;
    ttl.onchange = () => {
      reminder.hidden = ttl.value === "0";
      reminder.textContent =
        "Автоудаление · " + ttl.selectedOptions[0].textContent;
    };
    const title = button(
      "",
      () => {
        people.person(person(), security);
        const wall = el(
          "select",
          { ariaLabel: "Обои этого чата" },
          ...Object.entries({
            "": "Как в настройках",
            sea: "Море",
            violet: "Сирень",
            forest: "Лес",
            night: "Космос",
            dots: "Горошек",
            dusk: "Закат",
            plain: "Без узора",
          }).map(([value, label]) => el("option", { value }, label)),
        );
        wall.value = wallForChat(id);
        wall.onchange = () => {
          try {
            localStorage.setItem(wallKey + "-" + id, wall.value);
            paintPanel();
          } catch {
            wall.value = wallForChat(id);
            wall.after(text("small", "Хранилище недоступно"));
          }
        };
        const quick = (caption, fn) =>
          button(
            caption,
            () => {
              dialog.close();
              fn();
            },
            "peer-action",
          );
        dialog.querySelector(".profile-heading").after(
          div(
            "peer-actions",
            quick("Звонок", () => head.querySelector(".call-audio")?.click()),
            quick("Видео", () => head.querySelector(".call-video")?.click()),
            quick("Поиск", () => toggleSearch(true)),
          ),
          el("label", {}, "Обои этого чата на устройстве", wall),
          button(
            "Избранное из этого чата",
            () => openSaved("", row.id),
            "secondary",
          ),
          materials(),
        );
        dialog
          .querySelector(".verify-key")
          ?.after(
            privacyControls(request, row.id),
            calls.history(row, dialog),
            el(
              "label",
              {},
              "Удалять мои новые сообщения",
              ttl,
              text(
                "small",
                "Для этого чата до выхода из него. Отсчёт с отправки.",
              ),
            ),
          );
      },
      "person-title",
    );
    title.setAttribute("aria-label", "Настройки чата @" + row.username);
    let typingUntil = 0,
      lastTyping = 0;
    function typing() {
      typingUntil = Date.now() + 3500;
      updateTitle();
      setTimeout(updateTitle, 3600);
    }
    function updateTitle() {
      const p = person();
      const photo = people.face(p);
      if (p.ownPhoto || p.avatar)
        photo.onclick = (event) => {
          event.stopPropagation();
          people.viewPhoto(p);
        };
      title.replaceChildren(
        photo,
        div(
          "summary",
          text("strong", people.name(p)),
          text(
            "small",
            typingUntil > Date.now()
              ? "печатает…"
              : p.nickname || p.alias
                ? "@" + p.username
                : "Настройки чата",
          ),
        ),
      );
      title.querySelector(".summary").append(presence.label(row.id));
    }
    updateTitle();
    const head = div(
      "top",
      icon("back", () => history.back()),
      title,
      calls.buttons(row),
      findInChat,
    );
    const problem = alert(),
      historyBox = div("history"),
      messages = div("messages"),
      pendingBox = div("messages");
    const more = button(t.history, older, "secondary older");
    const down = button(
      t.newer,
      () => {
        scrollEnd();
        read();
      },
      "jump",
    );
    down.hidden = more.hidden = true;
    historyBox.append(more, messages, pendingBox);
    const searchText = el("input", {
      type: "search",
      placeholder: t.findText,
      maxLength: 256,
      autocomplete: "off",
    });
    searchText.setAttribute("aria-label", t.findText);
    const total = el("small", { role: "status" });
    const prev = button("↑", () => match(-1), "step");
    const next = button("↓", () => match(1), "step");
    prev.setAttribute("aria-label", t.previous);
    next.setAttribute("aria-label", t.next);
    const searchBar = div(
      "chat-search",
      searchText,
      total,
      prev,
      next,
      icon("close", () => toggleSearch(false), "step"),
    );
    const scopeInfo = text("small", "", "search-scope");
    const findEarlier = button(
      t.searchEarlier,
      async () => {
        if (await older()) match(0);
      },
      "secondary",
    );
    const scope = div("search-limits", scopeInfo, findEarlier);
    searchBar.hidden = scope.hidden = true;
    const prompt = div("reply-prompt");
    function materials() {
      const section = el(
        "details",
        { className: "materials" },
        text("summary", "Медиа и файлы"),
      );
      const filter = el("input", {
        type: "search",
        placeholder: "Найти по имени файла",
        ariaLabel: "Найти по имени файла",
      });
      const result = div("file-results"),
        tabs = div("emoji-tabs");
      let mode = 0;
      const previous = button(
        "Загрузить более ранние",
        async () => {
          previous.disabled = true;
          const success = await older();
          if (!success) previous.textContent = "Повторить загрузку";
          previous.disabled = false;
          renderFiles();
        },
        "secondary",
      );
      function renderFiles() {
        const cards = [];
        for (const [id, node] of Array.from(visible).reverse()) {
          const card = node.querySelector(".file-card");
          if (!card) continue;
          const name =
            card.querySelector(".file-caption strong")?.textContent ||
            "Вложение";
          if (!name.toLowerCase().includes(filter.value.trim().toLowerCase()))
            continue;
          const category = /\.(jpe?g|webp|gif|png|heic|mov|mp4|webm)$/i.test(
            name,
          )
            ? 1
            : /\.(mp3|wav|m4a|ogg|flac|aac)$/i.test(name)
              ? 2
              : 3;
          if (mode && category !== mode) continue;
          const b = button(
            "",
            () => {
              dialog.close();
              const target = visible.get(id);
              if (target && active === current) {
                jumpTo({ id });
                target.querySelector(".file-card")?.click();
              }
            },
            "material-entry",
          );
          const thumb = card.querySelector("img");
          b.append(
            thumb
              ? thumb.cloneNode()
              : text("span", ["", "▶", "♫", "↗"][category]),
            text("strong", name),
          );
          if (thumb && category === 1) b.classList.add("gallery-tile");
          cards.push(b);
        }
        result.classList.toggle("media-grid", mode === 1);
        result.replaceChildren(
          ...(cards.length
            ? cards
            : [text("small", "В загруженных сообщениях ничего не найдено")]),
        );
        previous.hidden = more.hidden;
        Array.from(tabs.children).forEach((b, i) =>
          b.setAttribute("aria-pressed", String(i === mode)),
        );
      }
      ["Все", "Медиа", "Аудио", "Файлы"].forEach((s, i) =>
        tabs.append(
          button(s, () => {
            mode = i;
            renderFiles();
          }),
        ),
      );
      filter.oninput = renderFiles;
      section.ontoggle = () => {
        if (section.open) renderFiles();
      };
      const observer = new MutationObserver(() => {
        if (section.open) renderFiles();
      });
      observer.observe(messages, { childList: true });
      dialog.addEventListener("close", () => observer.disconnect(), {
        once: true,
      });
      section.append(tabs, filter, result, previous);
      return section;
    }
    const visible = new Map();
    const refKey = (sender, nonce) => sender + "/" + nonce;
    let selected;
    function toggleSearch(open) {
      searchBar.hidden = scope.hidden = !open;
      findInChat.setAttribute("aria-expanded", String(open));
      if (open) searchText.focus();
      else {
        searchText.value = "";
        input.focus();
      }
      match(0);
    }
    function match(direction) {
      const earlier = rows.length > 0 && rows[0].seq > 1;
      scopeInfo.textContent = earlier ? t.loaded + " " + rows.length : t.whole;
      findEarlier.hidden = !earlier;
      const query = searchText.value.trim().toLocaleLowerCase(t.locale);
      const hits = query
        ? actions
            .visible()
            .filter(
              (m) =>
                !m.failed &&
                (m.body + " " + (m.attachment?.name ?? ""))
                  .toLocaleLowerCase(t.locale)
                  .includes(query),
            )
        : [];
      const index = hits.findIndex((m) => m.id === selected);
      const target = hits.length
        ? index === -1
          ? hits.length - 1
          : (index + direction + hits.length) % hits.length
        : -1;
      visible.get(selected)?.classList.remove("hit");
      selected = hits[target]?.id;
      total.textContent = query
        ? hits.length
          ? target + 1 + "/" + hits.length
          : "0"
        : "";
      prev.disabled = next.disabled = !hits.length;
      const node = visible.get(selected);
      node?.classList.add("hit");
      if (direction !== null) node?.scrollIntoView({ block: "center" });
    }
    searchText.oninput = () => {
      selected = undefined;
      messages.querySelector(".hit")?.classList.remove("hit");
      match(0);
    };
    searchText.onkeydown = (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        toggleSearch(false);
      }
      if (e.key === "Enter") match(e.shiftKey ? -1 : 1);
    };
    function excerpt(value) {
      return [...value.replace(/\s+/gu, " ").trim()].slice(0, 96).join("");
    }
    function showReply() {
      const reply = replies.get(id);
      prompt.hidden = !reply;
      prompt.replaceChildren();
      if (reply)
        prompt.append(
          div(
            "reply-label",
            text(
              "strong",
              t.replyTo +
                " @" +
                (reply.sender === user.id ? user.username : row.username),
            ),
            text("span", reply.preview),
          ),
          icon(
            "close",
            () => {
              replies.delete(id);
              showReply();
              input.focus();
            },
            "step",
            t.cancelReply,
          ),
        );
    }
    const input = el("textarea", {
      placeholder: t.message,
      rows: 1,
      value: drafts.get(id) ?? "",
    });
    input.setAttribute("aria-label", t.message);
    const send = icon("send", null, "primary round");
    send.type = "submit";
    const files = attachPicker({ input, dialog, problem });
    const form = el(
      "form",
      { className: "composer" },
      files.picker,
      files.attach,
      input,
      emojiInput(input, dialog),
      voiceButton(dialog, files, problem),
      circleButton(dialog, files, (file) => {
        if (!peer || send.disabled || files.get()) return false;
        queue.add(
          id,
          "",
          replies.get(id),
          { file, shape: "circle", thumb: null },
          row.peer_id,
          +ttl.value ? { ttl_seconds: +ttl.value } : {},
        );
        replies.delete(id);
        showReply();
        scrollEnd();
        return true;
      }),
      send,
    );
    let rows = [],
      loaded = false,
      reading = 0,
      loading = false;
    const current = { id, typing, updateTitle, pending, read, sync, problem };
    const actions = chatActions({
      dialog,
      user,
      row,
      queue,
      saveText: async (body) => {
        const key = crypto.randomUUID();
        const armor = await packSaved(me, key, body, Date.now(), row.id);
        await request("saved", { id: key, armor });
      },
      async removeMessage(m) {
        try {
          await request(path + "/messages/" + m.id + "/delete", {});
          await refresh();
        } catch (e) {
          problem.textContent = errorText(e);
        }
      },
      chats: () => chats,
      jumpTo,
      older,
      active: () => active === current,
    });
    active = current;
    root.classList.add("opened");
    showReply();
    panel.replaceChildren(
      head,
      searchBar,
      scope,
      actions.bar,
      reminder,
      historyBox,
      down,
      problem,
      prompt,
      files.selection,
      form,
    );
    paintPanel();
    function nearEnd() {
      return (
        historyBox.scrollHeight -
          historyBox.scrollTop -
          historyBox.clientHeight <
        48
      );
    }
    function scrollEnd() {
      historyBox.scrollTop = historyBox.scrollHeight;
      down.hidden = true;
    }
    async function read() {
      if (
        feed.showing() ||
        active !== current ||
        document.hidden ||
        !nearEnd() ||
        !rows.length
      )
        return;
      const seq = rows.at(-1).seq;
      if (reading >= seq) return;
      reading = seq;
      try {
        await request(path + "/read", { seq });
      } catch (e) {
        reading = 0;
        problem.textContent = errorText(e);
      }
    }
    historyBox.onscroll = () => {
      down.hidden = nearEnd();
      read();
    };
    function jumpTo(original) {
      const source = visible.get(original.id);
      if (!source || current !== active) return;
      source.scrollIntoView({ block: "center" });
      source.focus({ preventScroll: true });
    }
    let finding = false;
    async function locate(msg) {
      if (finding || loading) return;
      finding = true;
      problem.textContent = "";
      try {
        // Bound decryption and network work for untrusted references.
        for (
          let page = 0;
          page < 3 && active === current && rows[0]?.seq > 1;
          page++
        ) {
          if (!(await older())) return;
          const original = actions
            .visible()
            .find(
              (item) =>
                item.verified &&
                item.seq < msg.seq &&
                item.sender_id === msg.reply.sender &&
                item.client_message_id === msg.reply.nonce,
            );
          if (original) {
            jumpTo(original);
            return;
          }
        }
        if (active === current)
          problem.textContent =
            rows[0]?.seq > 1 ? t.keepLooking : t.missingReply;
      } finally {
        finding = false;
      }
    }
    let removed = 0,
      expiryTimer;
    function draw() {
      clearTimeout(expiryTimer);
      let nearest = Infinity;
      for (const m of rows)
        if (m.expires_at && !m.deleted) {
          const left = Date.parse(m.expires_at) - Date.now();
          if (left <= 0) redact(m);
          else nearest = Math.min(nearest, left);
        }
      if (Number.isFinite(nearest))
        expiryTimer = setTimeout(() => {
          if (active === current) draw();
        }, nearest + 50);

      const nodes = [];
      visible.clear();
      const verified = new Map();
      let day;
      for (const msg of actions.project(rows)) {
        const stamp = date(msg.created_at);
        if (day !== stamp) {
          day = stamp;
          nodes.push(
            text("small", day === date(Date.now()) ? t.today : day, "day"),
          );
        }
        let quote = null;
        if (msg.reply) {
          const original = verified.get(
            refKey(msg.reply.sender, msg.reply.nonce),
          );
          quote = original
            ? button(
                excerpt(original.body || original.attachment?.name || ""),
                () => jumpTo(original),
                "quoted",
              )
            : rows[0].seq > 1
              ? button(
                  t.findOriginal,
                  () => locate(msg),
                  "quoted fetch-original",
                )
              : text("small", t.missingReply, "quoted");
        }
        const reply = msg.verified
          ? () => {
              replies.set(id, {
                sender: msg.sender_id,
                nonce: msg.client_message_id,
                preview: excerpt(msg.body || msg.attachment?.name || ""),
              });
              showReply();
              input.focus();
            }
          : null;
        const node = bubble(msg, user.id, reply, quote);
        actions.decorate(node, msg, reply);
        if (
          nodes.at(-1)?.classList.contains("bubble") &&
          nodes.at(-1).classList.contains("mine") ===
            node.classList.contains("mine")
        ) {
          nodes.at(-1).classList.add("continued");
          node.classList.add("continuation");
        }
        if (msg.expires_at && !msg.deleted)
          node.append(
            text(
              "small",
              "Исчезнет " +
                date(msg.expires_at) +
                " · " +
                clock(msg.expires_at),
            ),
          );
        node.dataset.seq = msg.seq;
        if (msg.verified && msg.attachment && peer)
          node.prepend(fileCard(msg, me, peer, request, dialog));
        node.tabIndex = -1;
        if (msg.verified)
          verified.set(refKey(msg.sender_id, msg.client_message_id), msg);
        visible.set(msg.id, node);
        nodes.push(node);
      }
      if (!rows.length) nodes.push(text("p", t.noMessages, "day"));
      messages.replaceChildren(...nodes);
      receipts();
      if (!searchBar.hidden) match(null);
      more.hidden = !rows.length || rows[0].seq === 1;
    }
    function receipts() {
      const cursor = chats.find((c) => c.id === id)?.peer_read;
      for (const node of messages.querySelectorAll(".mine[data-seq]")) {
        const meta = node.querySelector(".bubble-meta small");
        if (meta) {
          meta.dataset.time = meta.textContent.split(" · ")[0];
          meta.dataset.read =
            cursor == null
              ? "hidden"
              : Number(node.dataset.seq) <= cursor
                ? "yes"
                : "no";
          meta.title =
            cursor == null
              ? "Отправлено"
              : meta.dataset.read === "yes"
                ? "Прочитано"
                : "Не прочитано";
          meta.setAttribute(
            "aria-label",
            meta.dataset.time + " · " + meta.title,
          );
        }
      }
    }
    function pending() {
      pendingBox.replaceChildren(
        ...queue
          .list(id)
          .map((item) =>
            div(
              "bubble mine pending",
              item.reply ? text("small", item.reply.preview, "quoted") : null,
              text(
                "span",
                typeof item.body === "object"
                  ? "Изменение сообщения"
                  : item.body || item.upload?.file.name,
              ),
              (item.upload || typeof item.body === "object") && !item.busy
                ? button("Отменить", () => queue.cancel(item), "secondary")
                : null,
              text("small", item.busy ? t.waiting : (item.reason ?? t.failed)),
              item.busy
                ? null
                : button(t.retry, () => queue.retry(item), "secondary"),
            ),
          ),
      );
    }
    async function decode(data) {
      for (const row of data) {
        row.attachment = undefined;
        row.reply = undefined;
        row.verified = false;
        row.failed = false;
        if (row.deleted) {
          redact(row);
          continue;
        }
        if (row.format === "test-text-v1") continue;
        try {
          if (!peer || row.format !== "openpgp-v1") throw Error();
          const message = await openMessage(me, peer, row);
          row.body = message.body;
          row.attachment = message.attachment;
          row.reply = message.reply;
          row.verified = true;
        } catch {
          row.failed = true;
          row.body = "Не удалось проверить подпись или расшифровать сообщение.";
        }
      }
    }
    send.disabled = true;
    function redact(m) {
      if (replies.get(id)?.nonce === m.client_message_id) {
        replies.delete(id);
        showReply();
      }
      Object.assign(m, {
        deleted: true,
        body: "Удалено",
        attachment: undefined,
        verified: false,
        reply: undefined,
      });
    }
    async function sync(last) {
      const count = chats.find((c) => c.id === id)?.removed || 0;
      if (rows.length && removed !== count) {
        const gone = await request(path + "/deleted?from=" + rows[0].seq);
        if (active !== current) return;
        const ids = new Set(gone.map((m) => m.id));
        for (const m of rows) if (ids.has(m.id)) redact(m);
        draw();
      }
      removed = count;
      if (active !== current) return;
      receipts();
      problem.textContent = "";
      try {
        peer = await contact(me, id, request, row.peer_id);
        try {
          await requireTrust(me, peer);
          send.disabled = false;
        } catch (e) {
          send.disabled = true;
          if (e.message !== "unverified") throw e;
          problem.textContent =
            "Нажми на имя в чате и сверь ключи перед отправкой.";
        }
      } catch (e) {
        if (
          e.status ||
          !e.message ||
          !["missing", "changed"].includes(e.message)
        )
          throw e;
        peer = null;
        send.disabled = true;
        problem.textContent =
          e.message === "changed"
            ? "Ключ собеседника изменился. Отправка остановлена."
            : "Собеседнику нужно открыть Gyert для создания ключа.";
      }
      if (loaded && last === rows.at(-1)?.seq) {
        read();
        return;
      }
      do {
        const cursor = rows.at(-1)?.seq;
        const data = await request(
          path + "/messages" + (cursor ? "?after=" + cursor : ""),
        );
        if (current !== active) return;
        await decode(data);
        if (current !== active) return;
        const follow = !loaded || nearEnd();
        queue.confirm(data, user.id);
        rows = merge(rows, data);
        loaded = true;
        draw();
        pending();
        if (follow) scrollEnd();
        else down.hidden = false;
        if (!data.length || rows.at(-1).seq >= last) break;
      } while (active === current);
      read();
    }
    async function older() {
      if (loading || !rows.length) return;
      loading = true;
      findEarlier.disabled = more.disabled = true;
      try {
        const cursor = rows[0].seq;
        const data = await request(path + "/messages?before=" + cursor);
        if (current !== active) return false;
        if (!data.length || !data.some((m) => m.seq < cursor)) {
          problem.textContent = t.missingReply;
          return false;
        }
        await decode(data);
        if (current !== active) return false;
        const previous = historyBox.scrollHeight,
          top = historyBox.scrollTop;
        rows = merge(rows, data);
        draw();
        historyBox.scrollTop = top + historyBox.scrollHeight - previous;
        return true;
      } catch (e) {
        problem.textContent = errorText(e);
      } finally {
        loading = false;
        findEarlier.disabled = more.disabled = false;
      }
    }
    input.oninput = () => {
      if (input.value && Date.now() - lastTyping > 2500 && !send.disabled) {
        lastTyping = Date.now();
        request(path + "/typing", {}).catch(() => {});
      }
      drafts.set(id, input.value);
      input.rows = Math.min(5, input.value.split("\n").length);
    };
    input.onkeydown = (e) => {
      if (
        e.key === "Enter" &&
        !e.shiftKey &&
        !e.isComposing &&
        e.keyCode !== 229
      ) {
        e.preventDefault();
        form.requestSubmit();
      }
    };
    form.onsubmit = (e) => {
      e.preventDefault();
      const upload = files.get();
      if (!input.value.trim() && !upload) return;
      if ([...input.value].length > 4000) {
        problem.textContent = t.tooLong;
        return;
      }
      if (!peer || send.disabled) return;
      problem.textContent = "";
      queue.add(
        id,
        input.value,
        replies.get(id),
        upload,
        row.peer_id,
        +ttl.value ? { ttl_seconds: +ttl.value } : {},
      );
      files.clear();
      replies.delete(id);
      showReply();
      drafts.delete(id);
      input.value = "";
      input.rows = 1;
      scrollEnd();
      input.focus();
    };
    pending();
    drawList();
    refresh();
    if (matchMedia("(min-width: 761px)").matches) input.focus();
  }
  back();
  window.addEventListener("storage", preferenceChanged);
  window.addEventListener("popstate", back);
  window.addEventListener("online", queue.resume);
  window.addEventListener("beforeunload", leave);
  document.addEventListener("visibilitychange", seen);
  stop = listen(
    refresh,
    (s) => (network.textContent = t[s] ?? ""),
    () => exit(t.again),
  );
  pollRooms();
  const invite = location.hash.match(/^#room\/([a-f0-9-]{36})$/i);
  if (invite) {
    history.replaceState(null, "", "/");
    open({ kind: "room", id: invite[1] });
  }
  const clip = location.hash.match(/^#clip\/([a-f0-9-]{36})$/i);
  if (clip) {
    history.replaceState(null, "", "/");
    feed.open(clip[1]);
  } else if (location.pathname.length > 1) {
    search.value = location.pathname.replace(/^\/(u\/)?/, "");
    lookupProfile(!location.pathname.startsWith("/id/"));
    history.replaceState(null, "", "/");
  }
  refresh();
}
async function boot() {
  if (showDocument(root)) return;

  try {
    chat(await api("me"));
  } catch (e) {
    if (e.status === 401) auth();
    else card(text("p", errorText(e)), button(t.reload, boot, "primary"));
  }
}
window.addEventListener("pageshow", (e) => {
  if (e.persisted) location.reload();
});
boot();
