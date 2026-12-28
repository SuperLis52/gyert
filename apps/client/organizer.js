import { copy, button, div, el, icon, symbol, text } from "./ui.js";

const pgp = await (import.meta.url.startsWith("file:")
  ? import("openpgp")
  : import("./openpgp.mjs"));
const blank = () => ({ archive: [], folders: [], notes: [] });
const localHint =
  "Только в этом браузере. Папки, закрепления, архив и старые местные заметки зашифрованы ключом аккаунта. Они не входят в резервную копию ключа и пропадут при очистке данных сайта.";
const idPattern = /^[a-f0-9-]{36}$/i;
const validId = (id) => typeof id === "string" && idPattern.test(id);
const ids = (items) =>
  Array.isArray(items) && items.length <= 5000 && items.every(validId);
const validName = (name) =>
  typeof name === "string" &&
  name.trim() &&
  [...name].length <= 28 &&
  !/[\p{Cc}\p{Bidi_Control}]/u.test(name);
function validate(data) {
  if (
    !ids(data.archive) ||
    (data.pins !== undefined && !ids(data.pins)) ||
    !Array.isArray(data.folders) ||
    data.folders.length > 20 ||
    !data.folders.every(
      (f) => validId(f.id) && validName(f.name) && ids(f.items),
    ) ||
    !Array.isArray(data.notes) ||
    data.notes.length > 200 ||
    !data.notes.every(
      (n) =>
        validId(n.id) &&
        typeof n.body === "string" &&
        n.body.trim() &&
        [...n.body].length <= 4000 &&
        Number.isSafeInteger(n.time),
    )
  )
    throw Error("limit");
}
async function encode(me, data) {
  validate(data);
  const body = JSON.stringify(["gyert-organizer-1", me.id, data]);
  if (new TextEncoder().encode(body).length > 1024 * 1024) throw Error("limit");
  return pgp.encrypt({
    message: await pgp.createMessage({ text: body }),
    encryptionKeys: me.pub,
    signingKeys: me.secret,
  });
}
async function decode(me, armor) {
  if (typeof armor !== "string" || armor.length > 1600000) throw Error();
  const { signatures, data } = await pgp.decrypt({
    message: await pgp.readMessage({ armoredMessage: armor }),
    decryptionKeys: me.secret,
    verificationKeys: me.pub,
    expectSigned: true,
    config: { maxDecompressedMessageSize: 1150000 },
  });
  if (signatures.length !== 1) throw Error();
  await signatures[0].verified;
  const [tag, owner, value] = JSON.parse(data);
  if (tag !== "gyert-organizer-1" || owner !== me.id) throw Error();
  validate(value);
  return value;
}

// Encrypt before opening the write transaction, then compare versions inside
// it. A stale tab must never silently discard the more recent notebook.
function record(id, mode, rev, armor) {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open("gyert-organizer", 1);
    req.onupgradeneeded = () => req.result.createObjectStore("accounts");
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const db = req.result;
      const tx = db.transaction(
        "accounts",
        mode === "read" ? "readonly" : "readwrite",
      );
      const table = tx.objectStore("accounts"),
        get = table.get(id);
      let value,
        conflict = false;
      get.onsuccess = () => {
        value = get.result;
        if (mode === "erase") table.delete(id);
        if (mode === "write") {
          if (value?.rev !== rev) {
            conflict = true;
            tx.abort();
            return;
          }
          value = { rev: crypto.randomUUID(), armor };
          table.put(value, id);
        }
      };
      tx.oncomplete = () => {
        db.close();
        resolve(value);
      };
      tx.onabort = () => {
        db.close();
        reject(conflict ? Error("stale") : tx.error);
      };
    };
  });
}

export function localBook(me) {
  let rev,
    erased = false;
  return {
    async read() {
      const value = await record(me.id, "read");
      const data = value ? await decode(me, value.armor) : blank();
      rev = value?.rev;
      return data;
    },
    async write(data) {
      const expected = rev;
      const armor = await encode(me, data);
      if (erased) throw Error("stale");
      rev = (await record(me.id, "write", expected, armor)).rev;
    },
    erase: () => {
      erased = true;
      return record(me.id, "erase");
    },
  };
}

export function organizer({ me, dialog, chats, changed, open, cloud }) {
  const book = localBook(me),
    bar = div("org-bar");
  let data = blank(),
    filterId = "",
    busy = false,
    failed = false,
    stopped = false;
  const close = () => dialog.close();
  function sheet(title, ...content) {
    dialog.replaceChildren(
      div("top", text("h2", title, "org-title"), icon("close", close)),
      ...content.filter((item) => item != null),
    );
    if (!dialog.open) dialog.showModal();
    dialog.addEventListener(
      "close",
      () => {
        if (!dialog.open && dialog.querySelector(".org-title"))
          dialog.replaceChildren();
      },
      { once: true },
    );
    dialog.scrollTop = 0;
  }
  function issue(reason) {
    if (stopped) return;
    sheet(
      "На этом устройстве",
      text(
        "p",
        reason === "limit"
          ? "Проверь размер записей. Максимум 20 папок, 200 текстов и 1 МБ в сумме."
          : reason === "stale"
            ? "Данные изменились в другой вкладке. Обнови страницу перед повтором."
            : "Нет доступа к локальному хранилищу. Проверь место и разрешения браузера.",
      ),
    );
  }
  function filter(rows) {
    const pinned = new Set(data.pins);
    const visible = group(rows);
    return pinned.size
      ? [
          ...visible.filter((r) => pinned.has(r.id)),
          ...visible.filter((r) => !pinned.has(r.id)),
        ]
      : visible;
  }
  function group(rows, selected = filterId) {
    const archive = new Set(data.archive);
    if (selected === "unread")
      return rows.filter((r) => r.unread && !archive.has(r.id));
    if (selected === "archive") return rows.filter((r) => archive.has(r.id));
    const folder = data.folders.find((f) => f.id === selected);
    if (folder) {
      const members = new Set(folder.items);
      return rows.filter((r) => members.has(r.id) && !archive.has(r.id));
    }
    return rows.filter((r) => !archive.has(r.id));
  }
  const choose = (id) => {
    filterId = id;
    render();
    changed();
  };
  const toggle = (list, id) =>
    list.includes(id) ? list.filter((n) => n !== id) : [...list, id];
  function render() {
    const tabs = [
      ["", "Все"],
      ["unread", "Непрочитанные"],
      ["archive", "Архив"],
      ...data.folders.map((f) => [f.id, f.name]),
    ];
    const strip = div(
      "folder-tabs",
      ...tabs.map(([value, name]) => {
        const btn = button(
          name,
          () => choose(value),
          value === "archive"
            ? "org-archive"
            : value === "unread"
              ? "org-unread"
              : "",
        );
        btn.dataset.folder = value;
        btn.setAttribute("aria-pressed", String(value === filterId));
        return btn;
      }),
    );
    const previous = bar.firstChild?.scrollLeft || 0;
    bar.replaceChildren(
      strip,
      icon("folder", () => manage(), "org-manage", "Папки"),
      icon(
        "bookmark",
        () => (cloud ? cloud() : saved()),
        "org-saved",
        "Избранное",
      ),
    );
    strip.scrollLeft = previous;
    const active = strip.querySelector('[aria-pressed="true"]');
    if (active && bar.isConnected)
      active.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }
  render();
  const ready = book
    .read()
    .then((value) => {
      if (stopped) return;
      data = value;
      render();
      if (bar.isConnected) changed();
    })
    .catch(() => {
      failed = true;
    });
  async function update(mutate, after) {
    if (busy || stopped) return;
    busy = true;
    const title = dialog.querySelector(".org-title");
    try {
      await ready;
      if (stopped) return;
      if (failed) throw Error();
      const next = structuredClone(data);
      mutate(next);
      await book.write(next);
      if (stopped) return;
      data = next;
      render();
      changed();
      if (dialog.open && title?.isConnected) after();
    } catch (e) {
      if (dialog.open && title?.isConnected) issue(e?.message);
    } finally {
      busy = false;
    }
  }
  function organize(row) {
    if (failed) {
      issue();
      return;
    }
    const archive = data.archive.includes(row.id);
    const pinned = data.pins?.includes(row.id);
    sheet(
      row.title || "@" + row.username,
      button(
        pinned ? "Открепить чат" : "Закрепить чат",
        () =>
          update((d) => {
            d.pins = toggle(d.pins ?? [], row.id);
          }, close),
        "secondary org-pin",
      ),
      button(
        archive ? "Вернуть из архива" : "В архив",
        () =>
          update((d) => {
            d.archive = toggle(d.archive, row.id);
          }, close),
        "secondary org-toggle-archive",
      ),
      text(
        "small",
        "Закрепления и архив действуют в этом браузере. В архиве чат скрыт из всех папок. Уведомления не меняются.",
      ),
      ...data.folders.map((f) =>
        button(
          (f.items.includes(row.id) ? "✓ " : "") + f.name,
          () =>
            update(
              (d) => {
                const folder = d.folders.find((item) => item.id === f.id);
                folder.items = toggle(folder.items, row.id);
              },
              () => organize(row),
            ),
          "secondary org-membership",
        ),
      ),
      button("Создать папку", () => create(row), "secondary"),
      button(
        "Открыть чат",
        () => {
          close();
          open(row);
        },
        "primary",
      ),
      button("Управление папками", () => manage(), "secondary"),
    );
  }
  function create(row) {
    const field = el("input", {
      className: "org-folder-name",
      placeholder: "Название папки",
      maxLength: 28,
      ariaLabel: "Название папки",
    });
    const problem = text("small", "", "error");
    sheet(
      "Новая папка",
      field,
      problem,
      button(
        "Создать",
        () => {
          const name = field.value.trim();
          if (
            !validName(name) ||
            data.folders.some(
              (f) => f.name.toLowerCase() === name.toLowerCase(),
            ) ||
            ["все", "архив"].includes(name.toLowerCase())
          ) {
            problem.textContent = "Выбери другое название.";
            return;
          }
          update(
            (d) =>
              d.folders.push({
                id: crypto.randomUUID(),
                name,
                items: row ? [row.id] : [],
              }),
            () => (row ? organize(row) : manage()),
          );
        },
        "primary org-create",
      ),
    );
    field.focus();
  }
  async function manage() {
    await ready;
    if (stopped) return;
    if (failed) {
      issue();
      return;
    }
    const rows = chats();
    sheet(
      "Папки",
      text("small", localHint),
      button("Новая папка", () => create(), "primary org-create"),
      ...data.folders.map((f) =>
        div(
          "org-entry",
          button(
            f.name,
            () => {
              choose(f.id);
              close();
            },
            "secondary",
          ),
          button(
            "Удалить",
            () => {
              if (
                !window.confirm(
                  "Удалить папку «" + f.name + "»? Диалоги останутся.",
                )
              )
                return;
              update(
                (d) => {
                  d.folders = d.folders.filter((item) => item.id !== f.id);
                },
                () => {
                  if (filterId === f.id) choose("");
                  manage();
                },
              );
            },
            "danger",
          ),
        ),
      ),
      text(
        "small",
        rows.length
          ? "Выбери чат для добавления в папки или архив."
          : "Создай диалог, чтобы добавить его в папку.",
      ),
      ...rows.map((r) =>
        button(
          (r.title || "@" + r.username) +
            (data.archive.includes(r.id) ? " · Архив" : ""),
          () => organize(r),
          "secondary org-chat",
        ),
      ),
    );
  }
  async function saved(draft = "") {
    await ready;
    if (stopped) return;
    if (failed) {
      issue();
      return;
    }
    const input = el("textarea", {
      className: "org-note",
      placeholder: "Текст для себя",
      value: draft,
      rows: 3,
      ariaLabel: "Текст для себя",
    });
    const warning = text("small", "", "error");
    const list = div("org-notes");
    const search = el("input", {
      type: "search",
      placeholder: "Поиск в избранном",
      ariaLabel: "Поиск в избранном",
    });
    function results() {
      const match = data.notes.filter((n) =>
        n.body.toLowerCase().includes(search.value.trim().toLowerCase()),
      );
      list.replaceChildren(
        ...match.map((n) =>
          div(
            "org-note-card",
            text("p", n.body, "org-saved-body"),
            div(
              "org-entry",
              text("small", new Date(n.time).toLocaleString("ru")),
              copy(n.body, "Копировать"),
              button(
                "Удалить",
                () => {
                  if (
                    window.confirm(
                      "Удалить копию из избранного на этом устройстве?",
                    )
                  )
                    update(
                      (d) => {
                        d.notes = d.notes.filter((item) => item.id !== n.id);
                      },
                      () => saved(input.value),
                    );
                },
                "danger",
              ),
            ),
          ),
        ),
      );
      if (!match.length)
        list.append(
          text(
            "small",
            data.notes.length
              ? "Ничего не найдено"
              : "Здесь появятся твои заметки и копии сообщений.",
          ),
        );
    }
    search.oninput = results;
    results();
    sheet(
      "Местные заметки",
      text("small", localHint),
      input,
      warning,
      button(
        "Сохранить текст",
        () => {
          if (!input.value.trim() || [...input.value].length > 4000) {
            warning.textContent = "Введи от 1 до 4000 символов.";
            return;
          }
          const body = input.value;
          update(
            (d) =>
              d.notes.unshift({
                id: crypto.randomUUID(),
                body,
                time: Date.now(),
              }),
            () => saved(),
          );
        },
        "primary org-note-add",
      ),
      search,
      list,
    );
  }
  return {
    all: () => filterId === "",
    manage,
    saved: cloud || saved,
    localNotes: saved,
    legacy: async () => {
      await ready;
      return data.notes;
    },
    bar,
    reset: () => choose(""),
    filter,
    updateCounts(rows) {
      for (const tab of bar.querySelectorAll(".folder-tabs button")) {
        const count = group(rows, tab.dataset.folder).filter(
          (row) => row.unread,
        ).length;
        if (count) tab.dataset.count = count > 99 ? "99+" : String(count);
        else delete tab.dataset.count;
      }
    },
    bind(line, row) {
      if (data.pins?.includes(row.id)) {
        const glyph = symbol("pin");
        glyph.classList.add("pinned");
        glyph.setAttribute("aria-label", "Закреплено");
        glyph.setAttribute("role", "img");
        line.querySelector(".summary strong").prepend(glyph);
      }
      let timer,
        start,
        held = false;
      const cancel = () => {
        clearTimeout(timer);
        start = null;
      };
      const show = () => {
        cancel();
        ready.then(() => {
          if (!stopped && line.isConnected && !dialog.open) organize(row);
        });
      };
      line.onpointerdown = (e) => {
        cancel();
        held = false;
        if (!e.isPrimary || e.pointerType !== "touch") return;
        start = [e.clientX, e.clientY];
        timer = setTimeout(() => {
          held = true;
          show();
        }, 460);
      };
      line.onpointermove = (e) => {
        if (start && Math.hypot(start[0] - e.clientX, start[1] - e.clientY) > 9)
          cancel();
      };
      line.onpointerup = line.onpointerleave = line.onpointercancel = cancel;
      line.addEventListener(
        "click",
        (e) => {
          if (held && e.detail) {
            e.preventDefault();
            e.stopImmediatePropagation();
            held = false;
          }
        },
        true,
      );
      line.oncontextmenu = (e) => {
        e.preventDefault();
        show();
      };
    },
    saveText: (value) => (cloud ? cloud(value) : saved(value)),
    async erase() {
      stopped = true;
      await book.erase();
    },
  };
}
