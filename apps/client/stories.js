import { button, div, el, text, icon } from "./ui.js";
import { makePortrait } from "./media.js";
import { encode } from "./feed.js";

const message = (e) =>
  ({
    403: "Список контактов изменился. Открой публикацию заново.",
    404: "История уже недоступна.",
    409: "У тебя уже три активные истории. Удали одну или дождись окончания.",
    413: "Превышен размер файла или свободное место для медиа.",
    415: "Выбери MP4 с H.264 или WebM до минуты.",
    429: "Слишком много запросов. Повтори чуть позже.",
  })[e.status] || "Не удалось выполнить действие. Проверь подключение.";
export function createStories({ root, user, people, request }) {
  const bar = div("story-rail");
  bar.setAttribute("aria-label", "Истории");
  const sheet = el("dialog", { className: "story-sheet" });

  let stopped = false,
    revision = 0,
    scene = 0,
    url,
    expiry,
    items = [];
  const peer = (row) =>
    row.author === user.id
      ? people.mine()
      : people.find(row.author, row.username);
  const current = (id) => !stopped && id === scene && sheet.open;
  function clear() {
    sheet.oninput = null;
    ++scene;
    clearTimeout(expiry);
    sheet.querySelector("video")?.pause();
    if (url) URL.revokeObjectURL(url);
    url = null;
    sheet.replaceChildren();
  }
  function close() {
    clear();
    if (sheet.open) sheet.close();
    sheet.remove();
  }
  sheet.oncancel = (e) => {
    e.preventDefault();
    close();
  };
  function show(title, ...body) {
    clear();
    sheet.append(
      div(
        "story-heading",
        text("strong", title),
        icon("close", close, "icon", "Закрыть"),
      ),
      ...body,
    );
    if (!sheet.open) {
      root.append(sheet);
      sheet.showModal();
    }
    sheet.scrollTop = 0;
    return scene;
  }
  const add = button("", compose, "story-add");
  add.append(text("span", "+"), text("small", "История"));
  add.setAttribute("aria-label", "Добавить историю");
  function draw() {
    const groups = new Map();
    for (const row of items) {
      if (Date.parse(row.expires_at) <= Date.now()) continue;
      if (!groups.has(row.author)) groups.set(row.author, []);
      groups.get(row.author).push(row);
    }
    bar.replaceChildren(add);
    add.lastChild.textContent = groups.size ? "История" : "Добавить историю";
    for (const list of groups.values()) {
      const item = list[0],
        person = peer(item),
        own = item.author === user.id;
      list.reverse();
      const index = own
        ? list.length - 1
        : Math.max(
            0,
            list.findIndex((x) => !x.seen),
          );
      const entry = button("", () => watch(list, index), "story-entry");
      entry.classList.toggle("seen", !own && list.every((row) => row.seen));
      entry.append(
        div("story-ring", people.face(person)),
        text("small", own ? "Моя" : people.name(person)),
      );
      bar.append(entry);
    }
  }
  async function refresh() {
    if (stopped || document.hidden) return;
    const version = ++revision;
    try {
      const rows = await request("stories");
      if (stopped || version !== revision) return;
      items = rows;
      draw();
      const shown = sheet.querySelector("[data-story]")?.dataset.story;
      if (shown && !rows.some((row) => row.id === shown)) close();
    } catch {
      if (!stopped) draw();
    }
  }
  async function compose() {
    const caption = el("textarea", {
      placeholder: "Поделись моментом…",
      maxLength: 500,
      rows: 3,
      ariaLabel: "Текст истории",
    });
    const preview = div("story-preview");
    const file = el("input", {
      type: "file",
      accept:
        "image/jpeg,image/png,image/webp,image/heic,video/mp4,video/webm,video/quicktime",
      hidden: true,
    });
    const pick = button("Фото или видео", () => file.click(), "secondary");
    const remove = button(
      "Убрать",
      () => {
        file.value = "";
        file.onchange();
      },
      "secondary",
    );
    remove.hidden = true;
    const time = el(
      "select",
      { ariaLabel: "Срок истории" },
      ...[6, 12, 24, 48].map((n) =>
        el("option", { value: String(n), selected: n === 24 }, n + " ч"),
      ),
    );
    const recipients = div(
      "story-recipients",
      text("small", "Загружаем контакты…"),
    );
    const note = text("small", "", "error");
    const selected = new Set(),
      direct = new Set();
    let media = {},
      publishing = false,
      loading = false,
      nonce = crypto.randomUUID();
    function update() {
      submit.disabled =
        publishing ||
        loading ||
        !selected.size ||
        (!caption.value.trim() && !media.photo && !media.video);
      submit.textContent = selected.size
        ? "Опубликовать · " + selected.size
        : "Выбери зрителей";
    }
    const submit = button(
      "Выбери зрителей",
      async () => {
        publishing = submit.disabled = true;
        note.textContent = "";
        try {
          await request("stories", {
            nonce,
            caption: caption.value,
            hours: Number(time.value),
            audience: [...selected],
            direct: [...direct],
            ...media,
          });
          if (current(id)) close();
          refresh();
        } catch (e) {
          publishing = false;
          if (current(id)) {
            note.textContent = message(e);
            update();
          }
        }
      },
      "primary story-submit",
    );
    const id = show(
      "Новая история",
      preview,
      file,
      div("story-pick", pick, remove, time),
      caption,
      text(
        "small",
        "Фото по центру или видео до минуты. Файл до 5 МБ. До трёх активных историй.",
      ),
      text("strong", "Кто увидит"),
      recipients,
      text(
        "small",
        "Только отмеченные люди. Можно выбрать собеседника вне контактов после взаимной переписки. Истории доступны серверу. После окончания срока Gyert закроет доступ.",
      ),
      submit,
      note,
    );
    sheet.oninput = () => {
      nonce = crypto.randomUUID();
      update();
    };
    update();
    file.onchange = async () => {
      const chosen = file.files[0];
      media = {};
      preview.replaceChildren();
      remove.hidden = true;
      if (url) URL.revokeObjectURL(url);
      url = null;
      note.textContent = "";
      if (!chosen) {
        pick.textContent = "Фото или видео";
        return update();
      }
      loading = pick.disabled = true;
      update();
      try {
        if (chosen.size > 5 * 1024 * 1024) throw Error();
        if (chosen.type.startsWith("video/")) {
          media.video = await encode(chosen);
          if (!current(id)) return;
          url = URL.createObjectURL(chosen);
          preview.append(
            el("video", { src: url, controls: true, playsInline: true }),
          );
        } else {
          media.photo = await makePortrait(chosen);
          if (!current(id)) return;
          preview.append(el("img", { src: media.photo, alt: "Кадр истории" }));
        }
        remove.hidden = false;
        pick.textContent = "Заменить";
      } catch {
        media = {};
        note.textContent = "Выбери фото или видео до 5 МБ.";
      } finally {
        loading = pick.disabled = false;
        update();
      }
    };
    try {
      const rows = await request("stories/audience");
      if (!current(id)) return;
      recipients.replaceChildren();
      if (!rows.length)
        recipients.append(
          text(
            "small",
            "Пока нет взаимных контактов. Добавьте друг друга в контакты через профиль.",
          ),
        );
      if (rows.length) {
        const audience = el(
          "select",
          { ariaLabel: "Аудитория истории", className: "story-audience" },
          el("option", { value: "manual" }, "Выбрать по списку"),
        );
        for (const [mode, title] of [
          ["contacts", "Все взаимные контакты"],
          ["direct", "Только собеседники вне контактов"],
        ]) {
          const count = rows.filter((x) => x.direct === (mode === "direct"));
          if (count.length && count.length <= 100)
            audience.append(el("option", { value: mode }, title));
        }
        audience.onchange = () => {
          selected.clear();
          const boxes = recipients.querySelectorAll("input[type=checkbox]");
          for (const box of boxes) {
            const group = direct.has(box.value) ? "direct" : "contacts";
            box.checked = audience.value === group;
            if (box.checked) selected.add(box.value);
          }
          nonce = crypto.randomUUID();
          update();
        };
        recipients.before(audience);
        const filter = el("input", {
          type: "search",
          placeholder: "Найти по нику или @имени",
        });
        filter.oninput = () => {
          for (const entry of recipients.querySelectorAll("label"))
            entry.hidden = !entry.textContent
              .toLowerCase()
              .includes(filter.value.trim().toLowerCase());
        };
        if (rows.length > 4) recipients.append(filter);
      }
      for (const row of rows) {
        if (row.direct) direct.add(row.id);
        const box = el("input", { type: "checkbox", value: row.id });
        box.onchange = () => {
          if (box.checked && selected.size >= 100) {
            box.checked = false;
            note.textContent = "До 100 зрителей.";
            return;
          }
          sheet.querySelector(".story-audience").value = "manual";
          nonce = crypto.randomUUID();
          if (box.checked) selected.add(row.id);
          else selected.delete(row.id);
          update();
        };
        const person = people.find(row.id, row.username);
        recipients.append(
          el(
            "label",
            {},
            people.face(person),
            div(
              "",
              text("strong", people.name(person)),
              row.direct
                ? text("small", "Из чатов")
                : person.nickname || person.alias
                  ? text("small", "@" + row.username)
                  : null,
            ),
            box,
          ),
        );
      }
    } catch (e) {
      recipients.textContent = message(e);
    }
  }
  async function watch(list, index) {
    const item = list[index],
      path = "stories/" + item.id,
      own = item.author === user.id;
    const stage = div("story-moment"),
      footer = div("story-controls"),
      status = text("small", "Загрузка…");
    stage.dataset.story = item.id;
    stage.tabIndex = 0;
    stage.setAttribute(
      "aria-label",
      "История " + (index + 1) + " из " + list.length,
    );
    const step = (delta) => {
      if (current(id) && list[index + delta]) watch(list, index + delta);
    };
    stage.onkeydown = (e) => {
      if (e.target !== stage) return;
      if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
        e.preventDefault();
        step(e.key === "ArrowLeft" ? -1 : 1);
        sheet.querySelector(".story-moment")?.focus({ preventScroll: true });
      }
    };
    let start;
    stage.ontouchstart = (e) => {
      start =
        e.touches.length === 1 && !e.target.closest("video")
          ? e.touches[0]
          : null;
    };
    stage.ontouchcancel = () => {
      start = null;
    };
    stage.ontouchend = (e) => {
      if (!start) return;
      const dx = e.changedTouches[0].clientX - start.clientX,
        dy = e.changedTouches[0].clientY - start.clientY;
      start = null;
      if (Math.abs(dx) > 55 && Math.abs(dx) > Math.abs(dy) * 2)
        step(dx < 0 ? 1 : -1);
    };
    const steps = div(
      "story-steps",
      ...list.map((row, i) =>
        button("", () => watch(list, i), i === index ? "selected" : ""),
      ),
    );
    [...steps.children].forEach((btn, i) =>
      btn.setAttribute("aria-label", "История " + (i + 1)),
    );
    const id = show(
      own ? "Моя история" : people.name(peer(item)),
      steps,
      stage,
      status,
      footer,
    );
    sheet.oninput = null;
    try {
      const story = await request(path);
      if (!current(id)) return;
      if (story.mime) {
        const data = await request(path + "/media", undefined, {
          binary: true,
        });
        if (!current(id)) return;
        url = URL.createObjectURL(data);
        stage.append(
          story.mime === "image/jpeg"
            ? el("img", { src: url, alt: "Фото истории" })
            : el("video", {
                src: url,
                controls: true,
                playsInline: true,
                autoplay: true,
                muted: true,
              }),
        );
      }
      if (story.caption) stage.append(text("p", story.caption));
      const until = new Date(story.expires_at);
      expiry = setTimeout(
        () => {
          if (current(id)) {
            close();
            refresh();
          }
        },
        Math.max(0, +until - Date.now()),
      );
      status.textContent =
        "До " +
        until.toLocaleString("ru-RU", {
          day: "numeric",
          month: "short",
          hour: "2-digit",
          minute: "2-digit",
        });
      if (own) {
        status.textContent +=
          " · Просмотры " + story.views + " · Нравится " + story.likes;
        if (story.reactions)
          status.textContent +=
            " · " +
            Object.entries(story.reactions)
              .map(([emoji, total]) => emoji + " " + total)
              .join(" ");
        footer.append(
          button(
            "Удалить",
            async () => {
              if (!confirm("Удалить эту историю для всех зрителей?")) return;
              try {
                await request(path, {}, { method: "DELETE" });
                if (current(id)) close();
                refresh();
              } catch (e) {
                status.textContent = message(e);
              }
            },
            "danger story-delete",
          ),
        );
      } else {
        const reactions = div("story-reactions");
        let selected = story.reaction;
        for (const emoji of ["🔥", "😂", "👏", "😮", "🥰"]) {
          const pick = button(emoji, async () => {
            reactions.inert = true;
            try {
              selected = (
                await request(path, {
                  reaction: selected === emoji ? null : emoji,
                })
              ).reaction;
              for (const node of reactions.children)
                node.setAttribute(
                  "aria-pressed",
                  String(node.textContent === selected),
                );
            } catch (e) {
              status.textContent = message(e);
            } finally {
              reactions.inert = false;
            }
          });
          pick.setAttribute("aria-pressed", String(emoji === selected));
          reactions.append(pick);
        }
        footer.append(reactions);
        let liked = story.liked;
        const like = button(
          "♥ Нравится",
          async () => {
            like.disabled = true;
            try {
              liked = (await request(path, { liked: !liked })).liked;
              like.setAttribute("aria-pressed", String(liked));
            } catch (e) {
              status.textContent = message(e);
            } finally {
              like.disabled = false;
            }
          },
          "secondary story-like",
        );
        like.setAttribute("aria-pressed", String(liked));
        footer.append(
          like,
          button(
            "Ответить",
            async () => {
              try {
                await people.openPeer(peer(item), "Ответ на историю: ");
                if (current(id)) close();
              } catch (e) {
                status.textContent = message(e);
              }
            },
            "secondary",
          ),
        );
        request(path, {})
          .then(() => {
            item.seen = true;
            if (!stopped) draw();
          })
          .catch(() => {});
      }
      if (index > 0)
        footer.prepend(
          button("Назад", () => watch(list, index - 1), "secondary"),
        );
      if (index < list.length - 1)
        footer.append(
          button("Дальше", () => watch(list, index + 1), "primary"),
        );
    } catch (e) {
      status.textContent = message(e);
      refresh();
    }
  }
  draw();
  refresh();
  const timer = setInterval(refresh, 60000);
  document.addEventListener("visibilitychange", refresh);
  return {
    bar,
    refresh,
    draw,
    stop() {
      stopped = true;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
      close();
      sheet.remove();
    },
  };
}
