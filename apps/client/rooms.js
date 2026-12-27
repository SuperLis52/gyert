import { button, clock, date, div, el, icon, text } from "./ui.js";

const info =
  "Публикации и @имя автора видны всем пользователям Gyert. Сервер хранит текст без сквозного шифрования.";
const label = (kind) => (kind === "group" ? "Группа" : "Канал");

export function rooms({ dialog, request, channel }) {
  const screen = div("rooms");
  dialog.replaceChildren(screen);
  if (!dialog.open) dialog.showModal();
  const error = el("small", { className: "error", role: "alert" });
  const current = (node) =>
    dialog.open && screen.isConnected && screen.contains(node);
  function show(title, back, ...content) {
    screen.replaceChildren(
      div(
        "top",
        back ? icon("back", back) : null,
        text("h2", title),
        icon("close", () => dialog.close()),
      ),
      error,
      ...content.filter((item) => item != null),
    );
    error.textContent = "";
    dialog.scrollTop = 0;
  }
  function fail(e) {
    error.textContent =
      {
        400: "Проверьте длину и символы.",
        403: "Нет права на это действие.",
        404: "Больше недоступно.",
        429: "Достигнут лимит. Попробуйте позднее.",
      }[e.status] || "Не удалось обновить. Проверьте соединение и повторите.";
  }
  function action(title, fn, style = "secondary") {
    const b = button(
      title,
      async () => {
        b.disabled = true;
        error.textContent = "";
        try {
          await fn(b);
        } catch (e) {
          if (current(b)) fail(e);
        } finally {
          b.disabled = false;
        }
      },
      style,
    );
    return b;
  }
  function list() {
    const results = div("room-results");
    const query = el("input", {
      type: "search",
      placeholder: "Поиск по названию",
      maxLength: 64,
    });
    let generation = 0;
    async function search() {
      const n = ++generation;
      try {
        const items = await request(
          "rooms?q=" + encodeURIComponent(query.value.trim()),
        );
        if (n !== generation || !current(results)) return;
        error.textContent = "";
        results.replaceChildren(
          ...items.map((item) => {
            const entry = button("", () => view(item.id), "room-row");
            entry.append(
              text("strong", item.title),
              text(
                "small",
                [
                  label(item.kind),
                  "@" + item.username,
                  item.mine ? "Создатель" : item.joined ? "Вы участвуете" : "",
                ]
                  .filter(Boolean)
                  .join(" · "),
              ),
            );
            return entry;
          }),
        );
        if (!items.length)
          results.append(
            text(
              "p",
              query.value
                ? "Ничего не найдено"
                : "Здесь появятся публичные группы и каналы.",
            ),
          );
      } catch (e) {
        if (n === generation && current(results)) fail(e);
      }
    }
    let timer;
    query.oninput = () => {
      ++generation;
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (current(results)) search();
      }, 350);
    };
    show(
      "Публичные чаты",
      null,
      div(
        "room-controls",
        button("Создать группу", () => create("group"), "secondary"),
        button("Создать канал", () => create("channel"), "secondary"),
      ),
      query,
      results,
    );
    results.textContent = "Загрузка…";
    search();
  }
  function create(kind) {
    const input = el("input", {
      maxLength: 64,
      placeholder: "Название",
      minLength: 2,
    });
    const save = action(
      "Создать",
      async (b) => {
        const { id } = await request("rooms", { kind, title: input.value });
        if (current(b)) view(id);
      },
      "primary",
    );
    input.oninput = () => (save.disabled = input.value.trim().length < 2);
    input.oninput();
    show(
      label(kind),
      list,
      input,
      text(
        "p",
        kind === "group"
          ? "Писать смогут все, кто вступит в группу."
          : "Публиковать сообщения сможете только вы.",
      ),
      text("small", info),
      save,
    );
    input.focus();
  }
  function view(id) {
    const path = "rooms/" + id;
    const feed = div("room-feed");
    const pin = el("details", { className: "room-pin", hidden: true });
    const search = el("input", {
      type: "search",
      placeholder: "Поиск по публикациям",
      maxLength: 128,
      ariaLabel: "Поиск по публикациям",
    });
    let timer;
    search.oninput = () => {
      clearTimeout(timer);
      revision++;
      before = stamp = "";
      timer = setTimeout(() => {
        if (current(feed)) refresh(true).catch(fail);
      }, 350);
    };
    const controls = div("room-controls");
    const subtitle = text("small", "Загрузка…");
    const composer = div("room-controls");
    const input = el("textarea", {
      placeholder: "Публичное сообщение",
      rows: 2,
      maxLength: 2000,
    });
    let nonce = crypto.randomUUID();
    input.oninput = () => {
      nonce = crypto.randomUUID();
    };
    const tools = el("details", { className: "room-ai" });
    const output = div("room-ai-result");
    const options = div("room-controls");
    tools.append(
      text("summary", "✦ GyertAI"),
      text(
        "small",
        "По нажатию команды текст из поля отправится GyertAI. Результат увидишь только ты до публикации.",
      ),
      options,
      output,
    );
    for (const [title, prompt] of [
      ["Написать пост", "Напиши публикацию на тему"],
      ["Исправить", "Исправь ошибки, сохрани стиль"],
      ["Сократить", "Сократи текст вдвое, сохрани смысл"],
      ["Перевести", "Переведи на английский"],
    ]) {
      const run = action(title, async () => {
        const body = input.value.trim();
        if (!body) {
          input.focus();
          output.textContent = "Введи тему или текст в поле сообщения.";
          return;
        }
        const original = input.value;
        options.inert = true;
        output.textContent = "Готовлю текст…";
        try {
          const { reply } = await request("assistant", {
            text: prompt + ". До 2000 символов. Только итоговый текст.\n" + body,
            recent: [],
          });
          if (!current(output)) return;
          const use = button("Вставить в поле", () => {
            if (input.value !== original && !confirm("Заменить черновик?"))
              return;
            input.value = reply;
            input.oninput();
            tools.open = false;
            input.focus();
          });
          use.disabled = reply.length > input.maxLength;
          if (use.disabled) use.textContent = "Длиннее 2000 символов";
          output.replaceChildren(text("p", reply), use);
        } catch (e) {
          output.replaceChildren();
          throw e;
        } finally {
          options.inert = false;
        }
      });
      options.append(run);
    }
    let revision = 0,
      stamp = "",
      before = "";
    const send = action(
      "Отправить",
      async () => {
        if (!input.value.trim()) return;
        const token = nonce;
        await request(path, {
          action: "send",
          body: input.value,
          nonce: token,
        });
        if (nonce === token) {
          input.value = "";
          input.oninput();
        }
        search.value = before = "";
        await refresh(true);
      },
      "primary",
    );
    function post(p, room) {
      const tools = div(
        "room-tools",
        text(
          "small",
          "@" +
            p.username +
            " · " +
            date(p.created_at) +
            " " +
            clock(p.created_at),
        ),
      );
      function moderate(name, verb) {
        tools.append(
          action(
            name,
            async () => {
              if (!window.confirm(name + "?")) return;
              await request(path, { action: verb, id: p.id });
              await refresh();
            },
            "room-link",
          ),
        );
      }
      if (room.mine || p.mine) moderate("Удалить", "remove");
      if (!p.mine) moderate("Пожаловаться и скрыть", "report");
      if (room.mine)
        tools.append(
          action(
            p.pinned ? "Открепить" : "Закрепить",
            async () => {
              await request(path, {
                action: "pin",
                id: p.id,
                enabled: !p.pinned,
              });
              await refresh();
            },
            "room-link",
          ),
        );
      const reactions = div("room-reactions");
      for (const emoji of ["❤️", "👍", "🔥", "😂", "👏", "😮"]) {
        const flag = p.reactions?.find((row) => row.emoji === emoji);
        if (!flag && !room.joined) continue;
        const btn = action(
          emoji + (flag ? " " + flag.total : ""),
          async () => {
            await request(path, {
              action: "react",
              id: p.id,
              emoji: flag?.mine ? null : emoji,
            });
            await refresh();
          },
          "room-reaction",
        );
        btn.disabled = !room.joined;
        btn.setAttribute("aria-pressed", String(Boolean(flag?.mine)));
        reactions.append(btn);
      }
      return div("room-post", tools, text("p", p.body), reactions);
    }
    async function refresh(scroll = false) {
      const n = ++revision;
      const params = new URLSearchParams();
      if (before) params.set("before", before);
      if (search.value.trim()) params.set("q", search.value.trim());
      const data = await request(path + (params.size ? "?" + params : ""));
      if (!current(feed) || n !== revision) return;
      const group = data.kind === "group";
      screen.querySelector("h2").textContent = data.title;
      subtitle.textContent =
        label(data.kind) +
        " · @" +
        data.username +
        " · " +
        (group ? "Участников " : "Подписчиков ") +
        data.members;
      const next = JSON.stringify(data);
      if (stamp === next) return;
      stamp = next;
      pin.hidden = !data.pin;
      if (data.pin)
        pin.replaceChildren(
          text("summary", "Закреплено · " + data.pin.body.slice(0, 60)),
          text("p", data.pin.body),
        );
      else pin.replaceChildren();
      const bottom =
        scroll || feed.scrollHeight - feed.scrollTop - feed.clientHeight < 48;
      const offset = feed.scrollTop;
      controls.replaceChildren();
      if (!data.mine)
        controls.append(
          action(
            data.joined
              ? group
                ? "Выйти"
                : "Отписаться"
              : group
                ? "Вступить"
                : "Подписаться",
            async () => {
              await request(path, { action: data.joined ? "leave" : "join" });
              await refresh();
            },
          ),
        );
      if (before)
        controls.append(
          action("К новым", async () => {
            before = "";
            await refresh(true);
          }),
        );
      if (data.more)
        controls.append(
          action("Ранее", async () => {
            before = data.posts[0].seq;
            await refresh(true);
          }),
        );
      if (data.mine || (group && data.joined)) {
        if (!composer.contains(input))
          composer.replaceChildren(input, send, tools);
      } else composer.replaceChildren();
      feed.replaceChildren(...data.posts.map((p) => post(p, data)));
      if (!data.posts.length)
        feed.append(
          text(
            "p",
            search.value.trim() ? "Ничего не найдено" : "Пока нет публикаций",
          ),
        );
      feed.scrollTop = bottom ? feed.scrollHeight : offset;
    }
    show(
      "Публичный чат",
      list,
      subtitle,
      text("small", info),
      controls,
      search,
      pin,
      feed,
      composer,
    );
    async function poll() {
      if (!current(feed)) return;
      if (!document.hidden && !before) {
        try {
          await refresh();
        } catch (e) {
          if (current(feed)) fail(e);
        }
      }
      if (current(feed)) setTimeout(poll, 6000);
    }
    poll();
  }
  if (channel) view(channel);
  else list();
}
