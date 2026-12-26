import { button, el, div, text, icon, mark, avatar, symbol } from "./ui.js";

const max = 5 * 1024 * 1024;
const label = ({ nickname, username }) => nickname || "@" + username;
const errorText = (e) =>
  ({
    400: "Проверь подпись и файл.",
    404: "Публикация недоступна.",
    409: "Не удалось добавить комментарий. Обнови список.",
    413: "Файл или хранилище превысили лимит. Удали ненужный ролик или выбери файл поменьше.",
    415: "Не удалось обработать видео. Выбери MP4 с H.264 или WebM до минуты.",
    429: "Слишком много запросов. Попробуй чуть позже.",
  })[e.status] || "Не удалось загрузить. Проверь соединение и повтори.";
const encode = (file) =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = reject;
    reader.onload = () => resolve(reader.result.split(",")[1]);
    reader.readAsDataURL(file);
  });
const originals = [
  {
    studio: 1,
    title: "Орбита",
    caption: "Перелистывай ролики вверх. Коснись видео, чтобы остановить его.",
  },
  {
    studio: 2,
    title: "Дюны",
    caption: "Добавь своё видео кнопкой «+» вверху.",
  },
];
const scopes = [
  ["all", "Лента"],
  ["saved", "Сохранённые"],
  ["mine", "Мои"],
];
export function createFeed({ root, side, dock, dialog, request }) {
  const wrap = el("section", { className: "reels", ariaLabel: "Видео" });
  const track = div("reel-track"),
    toast = el("output", { className: "reel-toast" });
  const upload = icon("plus", choose, "reel-add", "Опубликовать видео");
  const tabs = div(
    "reel-tabs",
    ...scopes.map(([key, title]) =>
      button(title, () => load(key), "reel-" + key),
    ),
  );
  const previous = icon(
    "back",
    () => move(-1),
    "reel-prev",
    "Предыдущее видео",
  );
  const next = icon("back", () => move(1), "reel-next", "Следующее видео");
  wrap.append(
    div("reel-top", tabs, upload),
    track,
    toast,
    div("reel-nav", previous, next),
  );
  let scope = "all",
    ticket = 0,
    active,
    muted = true,
    more,
    loading = false,
    messageTimer,
    cleanup;
  const showing = () => wrap.isConnected;
  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
  function say(value) {
    toast.textContent = value;
    clearTimeout(messageTimer);
    messageTimer = setTimeout(() => {
      toast.textContent = "";
    }, 3600);
  }
  function sheet(title, ...content) {
    const heading = text("h2", title);
    dialog.replaceChildren(
      div(
        "top",
        heading,
        icon("close", () => dialog.close()),
      ),
      ...content,
    );
    if (!dialog.open) dialog.showModal();
    dialog.scrollTop = 0;
    sync();
    return () => dialog.open && heading.isConnected;
  }
  function finishSheet() {
    cleanup?.();
    cleanup = null;
    if (
      !dialog.open &&
      dialog.querySelector(".publish,.reel-form,.reel-confirm,.share-clip")
    )
      dialog.replaceChildren();
    sync();
  }
  function sync() {
    const current = active;
    if (!current) return;
    const { player } = current;
    if (
      !player.src ||
      current.paused ||
      root.querySelector("dialog[open]") ||
      document.hidden ||
      !showing()
    ) {
      player.pause();
      return;
    }
    player.muted = muted;
    player.play().catch((e) => {
      if (e.name === "AbortError" || current !== active) return;
      current.paused = true;
      current.card.classList.add("halted");
    });
  }
  let observer, resize;
  function release() {
    if (!active) return;
    const { player, card } = active;
    active = null;
    player.pause();
    if (player.src.startsWith("blob:")) URL.revokeObjectURL(player.src);
    player.removeAttribute("src");
    player.load();
    card.classList.remove("current", "loading", "halted");
  }
  async function start(card) {
    if (!card || card === active?.card || !showing()) return;
    release();
    const player = card.querySelector("video");
    const item = card.post;
    const current = (active = { card, player, paused: reduced });
    card.classList.add("current", "loading");
    card.classList.toggle("halted", current.paused);
    const report = card.querySelector(".play-error");
    report.hidden = true;
    previous.disabled = !card.previousElementSibling;
    next.disabled = !card.nextElementSibling && !more;
    player.onloadeddata = () => {
      card.classList.remove("loading");
    };
    player.onerror = () => {
      if (current !== active) return;
      card.classList.remove("loading");
      report.hidden = false;
    };
    player.ontimeupdate = () => {
      if (player.duration > 0)
        card.querySelector("progress").value =
          player.currentTime / player.duration;
    };
    try {
      const blob = await request(
        item.studio
          ? "feed/studio/" + item.studio
          : "feed/" + item.id + "/video",
        undefined,
        { binary: true },
      );
      if (current !== active || !showing()) return;
      player.src = URL.createObjectURL(blob);
      sync();
    } catch (e) {
      if (current !== active) return;
      card.classList.remove("loading");
      report.hidden = false;
      say(errorText(e));
    }
  }
  function update() {
    if (!showing() || !track.clientHeight) return;
    const i = Math.round(track.scrollTop / track.clientHeight);
    const card = track.children[i];
    if (card?.post) start(card);
    if (i >= track.children.length - 3 && more && !loading) page(ticket);
  }
  function move(delta) {
    const target =
      delta > 0
        ? active?.card.nextElementSibling
        : active?.card.previousElementSibling;
    if (target)
      track.scrollTo({
        top: target.offsetTop,
        behavior: reduced ? "instant" : "smooth",
      });
    else if (delta > 0 && more && !loading) page(ticket);
  }
  track.onscroll = update;
  function keys(e) {
    if (root.querySelector("dialog[open]")) return;
    if (e.key === "Escape") history.back();
    if (["ArrowDown", "ArrowUp"].includes(e.key)) {
      e.preventDefault();
      move(e.key === "ArrowUp" ? -1 : 1);
    }
  }
  function open(post) {
    if (!showing()) {
      history.pushState({ feed: true }, "", "/");
      root.classList.add("watching");
      side.insertBefore(wrap, dock);
      dock.querySelector(".dock-feed").setAttribute("aria-current", "page");
      dock.querySelector(".dock-chats").removeAttribute("aria-current");
      document.addEventListener("visibilitychange", sync);
      document.addEventListener("keydown", keys);
      dialog.addEventListener("close", finishSheet);
      observer ??= new MutationObserver((records) => {
        if (records.some((e) => e.type === "attributes" || e.target === root))
          sync();
      });
      resize ??= new ResizeObserver(() => {
        if (active) track.scrollTop = active.card.offsetTop;
        update();
      });
      observer.observe(root, {
        childList: true,
        attributes: true,
        attributeFilter: ["open"],
        subtree: true,
      });
      resize.observe(track);
    }
    load("all", post);
  }
  function close() {
    if (!showing()) return;
    ticket++;
    observer.disconnect();
    resize.disconnect();
    clearTimeout(messageTimer);
    toast.textContent = "";
    document.removeEventListener("visibilitychange", sync);
    document.removeEventListener("keydown", keys);
    dialog.removeEventListener("close", finishSheet);
    release();
    finishSheet();
    track.replaceChildren();
    wrap.remove();
    root.classList.remove("watching");
    dock.querySelector(".dock-feed").removeAttribute("aria-current");
    dock.querySelector(".dock-chats").setAttribute("aria-current", "page");
  }
  function load(key, post) {
    scope = key;
    more = null;
    release();
    for (const tab of tabs.children)
      tab.setAttribute(
        "aria-pressed",
        String(tab.classList.contains("reel-" + scope)),
      );
    track.replaceChildren(text("p", "Загрузка…", "reel-empty"));
    page(++ticket, post);
  }
  async function page(id, post) {
    const cursor = more;
    loading = true;
    try {
      const params = new URLSearchParams({ scope });
      if (cursor) params.set("before", cursor);
      if (post) params.set("post", post);
      const data = await request("feed?" + params);
      if (id !== ticket) return;
      if (!cursor) {
        track.replaceChildren();
        track.scrollTop = 0;
      }
      more = data.next;
      track.append(...data.items.map(makeCard));
      if (!track.children.length) {
        if (scope === "all" && !post) track.append(...originals.map(makeCard));
        else
          track.append(
            div(
              "reel-empty",
              mark(),
              text(
                "h2",
                post
                  ? "Видео недоступно"
                  : scope === "mine"
                    ? "Здесь будут твои видео"
                    : "Нет сохранённых видео",
              ),
              scope === "mine"
                ? button("Добавить видео", choose, "primary")
                : button("В ленту", () => load("all"), "secondary"),
            ),
          );
      }
      if (active) next.disabled = !active.card.nextElementSibling && !more;
      update();
    } catch (e) {
      if (id !== ticket) return;
      if (!cursor)
        track.replaceChildren(
          div(
            "reel-empty",
            text("p", errorText(e)),
            button("Повторить", () => load(scope, post), "primary"),
          ),
        );
      else say(errorText(e));
    } finally {
      if (id === ticket) loading = false;
    }
  }
  function makeCard(item) {
    const card = el("article", { className: "reel" });
    card.post = item;
    const player = el("video", {
      muted: true,
      playsInline: true,
      loop: true,
      preload: "auto",
      disablePictureInPicture: true,
    });
    player.defaultMuted = true;
    const play = button(
      "",
      () => {
        if (active?.card !== card) return;
        active.paused = !active.paused;
        card.classList.toggle("halted", active.paused);
        sync();
      },
      "reel-play",
    );
    play.setAttribute("aria-label", "Пауза или воспроизведение");
    play.append(symbol("play"));
    const retry = button(
      "Не удалось воспроизвести · Повторить",
      () => {
        release();
        start(card);
      },
      "play-error",
    );
    retry.hidden = true;
    const caption = text("p", item.caption, "reel-caption");
    const detail = div(
      "reel-copy",
      div(
        "reel-by",
        item.studio ? mark() : avatar(item.nickname || item.username),
        div(
          "",
          text("strong", item.studio ? "Gyert" : "@" + item.username),
          text(
            "small",
            item.studio ? "Визуальная серия" : item.nickname || "Видео",
          ),
        ),
      ),
      item.studio ? text("h2", item.title) : null,
      caption,
    );
    if (item.caption.length > 78 || item.caption.includes("\n")) {
      const expand = button(
        "Ещё",
        () => {
          const open = caption.classList.toggle("expanded");
          expand.textContent = open ? "Свернуть" : "Ещё";
        },
        "caption-more",
      );
      detail.append(expand);
    }
    const tools = div("reel-tools");
    if (item.studio) {
      card.classList.add("reel-art");
      if (item.studio === 1)
        detail.append(button("Листай вверх ↑", () => move(1), "reel-hint"));
    } else {
      const base = "feed/" + item.id;
      function toggle(kind, title, glyph, field) {
        const btn = icon(
          glyph,
          async () => {
            btn.disabled = true;
            const on = !item[field];
            try {
              await request(base + "/flag", { kind, on });
              item[field] = on;
              if (kind === "like") {
                item.likes += on ? 1 : -1;
                count.textContent = item.likes;
              }
              if (
                kind === "save" &&
                !on &&
                scope === "saved" &&
                btn.isConnected
              )
                load(scope);
              btn.setAttribute("aria-pressed", String(on));
            } catch (e) {
              if (btn.isConnected) say(errorText(e));
            } finally {
              btn.disabled = false;
            }
          },
          "flag-" + kind,
          title,
        );
        const count = text("small", item.likes);
        if (kind === "like") btn.append(count);
        btn.setAttribute("aria-pressed", String(item[field]));
        return btn;
      }
      const count = text("small", item.comments);
      const discuss = icon(
        "comment",
        () => comments(item, count),
        "reel-discuss",
        "Комментарии",
      );
      discuss.append(count);
      const sound = icon(
        "silent",
        () => {
          muted = !muted;
          updateSound();
          sync();
        },
        "reel-sound",
        "Звук",
      );
      const updateSound = () => {
        sound.replaceChildren(symbol(muted ? "silent" : "sound"));
        sound.setAttribute("aria-pressed", String(!muted));
      };
      player.onplay = updateSound;
      updateSound();
      tools.append(
        sound,
        toggle("like", "Нравится", "heart", "liked"),
        discuss,
        toggle("save", "Сохранить", "bookmark", "saved"),
        icon(
          "send",
          async () => {
            const url = location.origin + "/#clip/" + item.id;
            try {
              await navigator.clipboard.writeText(url);
              say("Ссылка скопирована");
            } catch {
              sheet("Ссылка на видео", text("p", url, "share-clip"));
            }
          },
          "reel-share",
          "Скопировать ссылку",
        ),
        icon("more", () => moderate(item), "reel-more", "Действия с видео"),
      );
    }
    card.append(
      player,
      play,
      retry,
      detail,
      tools,
      el("progress", { max: 1, value: 0, ariaLabel: "Просмотрено" }),
    );
    return card;
  }
  function moderate(item) {
    const title = item.mine ? "Удалить видео" : "Пожаловаться и скрыть";
    const status = text("p", "", "error");
    const action = button(
      title,
      async () => {
        action.disabled = true;
        try {
          const path = "feed/" + item.id;
          if (item.mine) await request(path, {}, { method: "DELETE" });
          else await request(path + "/flag", { kind: "report", on: true });
          if (opened()) {
            dialog.close();
            load(scope);
            say(item.mine ? "Видео удалено" : "Жалоба отправлена");
          }
        } catch (e) {
          status.textContent = errorText(e);
          action.disabled = false;
        }
      },
      "danger reel-confirm",
    );
    const opened = sheet(
      title,
      text(
        "p",
        item.mine
          ? "Видео, комментарии и отметки будут удалены у всех."
          : "Видео исчезнет из твоей ленты. Gyert сохранит жалобу с идентификаторами видео и твоего аккаунта.",
        "subtle",
      ),
      status,
      action,
    );
  }
  function comments(item, count) {
    const path = "feed/" + item.id + "/comments";
    const list = div("comments-list"),
      input = el("input", {
        placeholder: "Комментарий",
        ariaLabel: "Комментарий",
        maxLength: 500,
        required: true,
      });
    const send = icon("send", null, "primary", "Отправить комментарий");
    send.type = "submit";
    const form = el("form", { className: "reel-form" }, input, send);
    const status = text("p", "", "error");
    const opened = sheet(
      "Комментарии",
      text("small", "Видны пользователям Gyert. До 100 на видео."),
      form,
      status,
      list,
    );
    let revision = 0,
      nonce = crypto.randomUUID();
    async function refresh() {
      const here = ++revision;
      try {
        const rows = await request(path);
        if (!opened() || here !== revision) return;
        count.textContent = item.comments = rows.length;
        list.replaceChildren(
          ...rows.map((row) =>
            div(
              "reel-comment",
              div("", text("strong", label(row)), text("p", row.body)),
              row.removable
                ? icon(
                    "close",
                    async (e) => {
                      const btn = e.currentTarget;
                      if (!confirm("Удалить комментарий?")) return;
                      btn.disabled = true;
                      try {
                        await request(
                          path + "/" + row.id,
                          {},
                          { method: "DELETE" },
                        );
                        await refresh();
                      } catch (e) {
                        status.textContent = errorText(e);
                        btn.disabled = false;
                      }
                    },
                    "icon",
                    "Удалить комментарий",
                  )
                : null,
            ),
          ),
        );
        if (!rows.length) list.append(text("small", "Пока нет комментариев"));
      } catch (e) {
        status.textContent = errorText(e);
      }
    }
    input.oninput = () => {
      nonce = crypto.randomUUID();
    };
    form.onsubmit = async (e) => {
      e.preventDefault();
      if (!input.value.trim() || send.disabled) return;
      send.disabled = input.disabled = true;
      status.textContent = "";
      try {
        await request(path, { body: input.value, nonce });
        input.value = "";
        nonce = crypto.randomUUID();
        await refresh();
      } catch (e) {
        status.textContent = errorText(e);
      } finally {
        send.disabled = input.disabled = false;
      }
    };
    refresh();
  }
  function choose() {
    const file = el("input", {
      type: "file",
      accept: "video/mp4,video/webm,video/quicktime",
      ariaLabel: "Выбрать видео",
    });
    const fileLabel = text("span", "Выбрать видео");
    const picker = el(
      "label",
      { className: "reel-picker" },
      symbol("feed"),
      fileLabel,
      file,
    );
    const preview = el("video", {
      className: "publish-preview",
      controls: true,
      playsInline: true,
      muted: true,
      hidden: true,
    });
    const caption = el("textarea", {
      placeholder: "Подпись",
      ariaLabel: "Подпись",
      maxLength: 500,
      rows: 2,
    });
    const status = text("p", "", "error");
    let nonce, url;
    const send = button(
      "Опубликовать",
      async () => {
        const chosen = file.files[0];
        if (!chosen || !nonce || send.disabled) return;
        send.disabled = file.disabled = caption.disabled = true;
        send.textContent = "Публикуем…";
        status.textContent = "";
        preview.pause();
        try {
          const media = await encode(chosen);
          if (!opened()) return;
          await request("feed", { media, caption: caption.value, nonce });
          if (opened()) {
            dialog.close();
            load("all");
            say("Видео опубликовано");
          }
        } catch (e) {
          status.textContent = errorText(e);
          send.disabled = file.disabled = caption.disabled = false;
          send.textContent = "Опубликовать";
        }
      },
      "primary publish",
    );
    send.disabled = true;
    const opened = sheet(
      "Новое видео",
      text(
        "small",
        "До 60 секунд и 5 МБ. MP4 или MOV с H.264, WebM с VP8 или VP9.",
      ),
      picker,
      preview,
      caption,
      text(
        "small",
        "Видео и подпись увидят все пользователи Gyert. Публикуй только то, на что у тебя есть права. Хранилище с файлами чатов общее — 25 МБ.",
      ),
      status,
      send,
    );
    const reset = () => {
      send.disabled = true;
      nonce = null;
      preview.pause();
      preview.removeAttribute("src");
      preview.hidden = true;
      if (url) URL.revokeObjectURL(url);
      url = null;
    };
    cleanup = reset;
    file.onchange = () => {
      reset();
      status.textContent = "";
      const selected = file.files[0];
      fileLabel.textContent = selected ? "Заменить видео" : "Выбрать видео";
      if (!selected) return;
      if (!selected.size || selected.size > max) {
        status.textContent = "Выбери непустой ролик до 5 МБ.";
        return;
      }
      nonce = crypto.randomUUID();
      preview.onloadedmetadata = () => {
        if (!url) return;
        if (
          preview.duration <= 0 ||
          (preview.duration > 60 && Number.isFinite(preview.duration))
        )
          status.textContent = "Выбери видео до 60 секунд.";
        else send.disabled = false;
      };
      preview.onerror = () => {
        if (url) {
          send.disabled = true;
          status.textContent = "Браузер не смог открыть видео.";
        }
      };
      preview.src = url = URL.createObjectURL(selected);
      preview.hidden = false;
    };
  }
  return { open, close, showing };
}
