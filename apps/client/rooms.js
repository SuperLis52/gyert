import { copy, button, clock, date, div, el, icon, text } from "./ui.js";

const info =
  "Публикации и @имя автора видны всем пользователям Gyert. Сервер хранит текст без сквозного шифрования.";
const label = (kind) => (kind === "group" ? "Группа" : "Канал");

export function channelTitle(row, tag = "strong") {
  const title = text(tag, row.title);
  if (row.verified)
    title.append(
      el(
        "span",
        {
          className: "channel-check",
          title: row.bot ? "Официальный бот Gyert" : "Официальный канал Gyert",
          ariaLabel: row.bot
            ? "Официальный бот Gyert"
            : "Официальный канал Gyert",
        },
        "✓",
      ),
    );
  return title;
}
export function rooms({ dialog, request, channel, panel, navigate, changed }) {
  const screen = div("rooms");
  if (panel) panel.replaceChildren(screen);
  else {
    dialog.replaceChildren(screen);
    if (!dialog.open) dialog.showModal();
  }
  const error = el("small", { className: "error", role: "alert" });
  const current = (node) =>
    (panel || dialog.open) && screen.isConnected && screen.contains(node);
  function show(title, back, ...content) {
    screen.replaceChildren(
      div(
        "top",
        back ? icon("back", back) : null,
        text("h2", title),
        panel ? null : icon("close", () => dialog.close()),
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
        409: "Имя занято, достигнут лимит или данные изменились. Открой список заново.",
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
              channelTitle(item),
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
  const drafts = new Map();
  async function bots(id) {
    const path = "rooms/" + id;
    const container = div("bot-panel");
    show("Боты", () => view(id), container);
    async function reload() {
      const data = await request(path + "/bots");
      if (!current(container)) return;
      container.replaceChildren(
        text(
          "small",
          "Боты владельца · " + data.title + " · @" + data.username,
        ),
      );
      for (const bot of data.bots) {
        const open = button("", () => chat(bot), "bot-card");
        open.append(
          text("span", bot.name.slice(0, 1).toUpperCase(), "bot-avatar"),
          div("summary", text("strong", bot.name), text("small", bot.greeting)),
        );
        container.append(open);
      }
      if (!data.bots.length) container.append(text("p", "Ботов пока нет"));
      if (data.mine && data.bots.length < 5)
        container.append(button("Создать бота", () => edit(), "secondary"));
      function chat(bot) {
        const log = div("bot-log", text("p", bot.greeting));
        log.setAttribute("aria-live", "polite");
        const menu = div("bot-keys");
        const field = el("input", {
          placeholder: "/команда",
          ariaLabel: "Команда бота",
          maxLength: 24,
        });
        function run(value) {
          const cmd = value.trim().toLowerCase();
          if (!cmd) return;
          const item = bot.commands.find((x) => x.command === cmd);
          log.append(
            text("p", cmd, "bot-query"),
            text("p", item?.answer || "Выбери команду ниже"),
          );
          field.value = "";
          log.scrollTop = log.scrollHeight;
        }
        field.onkeydown = (e) => {
          if (e.key === "Enter" && !e.isComposing) run(field.value);
        };
        for (const item of bot.commands)
          menu.append(button(item.command, () => run(item.command)));
        container.replaceChildren(
          button("‹ Все боты", () => bots(id).catch(fail), "secondary"),
          text("strong", bot.name + " · бот"),
          text(
            "small",
            "Команды обрабатываются на устройстве. История исчезнет при выходе.",
          ),
          log,
          menu,
          div(
            "room-controls",
            field,
            icon(
              "send",
              () => run(field.value),
              "primary",
              "Отправить команду",
            ),
          ),
        );
        if (data.mine)
          container.append(
            button("Настроить бота", () => edit(bot), "secondary"),
          );
        if (data.mine) {
          const output = div("bot-secret");
          const rotate = async (enabled) => {
            if (
              !window.confirm(
                enabled
                  ? "Выпустить ключ Bot API? Старый перестанет работать."
                  : "Отключить ключ Bot API?",
              )
            )
              return;
            const result = await request(path, {
              action: "token",
              enabled,
              id: bot.id,
            });
            if (!current(output)) return;
            output.replaceChildren(
              ...(enabled
                ? [
                    text(
                      "small",
                      "Скопируй сейчас. Ключ позволяет публиковать в этом чате.",
                    ),
                    copy(result.token, "Скопировать ключ"),
                  ]
                : [text("small", "Ключ отключён")]),
            );
          };
          container.append(
            action("Выпустить ключ Bot API", () => rotate(true)),
            action("Отозвать ключ", () => rotate(false)),
            output,
          );
        }
      }
      function edit(bot) {
        const name = el("input", {
          placeholder: "Имя бота",
          ariaLabel: "Имя бота",
          maxLength: 32,
          value: bot?.name || "",
        });
        const greeting = el("textarea", {
          placeholder: "Приветствие",
          ariaLabel: "Приветствие",
          maxLength: 400,
          value: bot?.greeting || "",
        });
        const entries = div("bot-panel");
        function add(item) {
          if (entries.children.length >= 12) return;
          const row = div(
            "bot-line",
            el("input", {
              placeholder: "/rules",
              ariaLabel: "Команда",
              value: item?.command || "",
              maxLength: 24,
            }),
            el("textarea", {
              placeholder: "Ответ бота",
              ariaLabel: "Ответ бота",
              value: item?.answer || "",
              maxLength: 800,
            }),
          );
          row.append(button("Убрать", () => row.remove(), "secondary"));
          entries.append(row);
        }
        for (const item of bot?.commands || [null]) add(item);
        const save = action(
          "Сохранить бота",
          async () => {
            const commands = Array.from(entries.children, (row) => ({
              command: row.querySelector("input").value,
              answer: row.querySelector("textarea").value,
            }));
            if (
              !commands.length ||
              name.value.trim().length < 2 ||
              !greeting.value.trim() ||
              commands.some(
                (x) =>
                  !/^\/[a-zа-яё][a-zа-яё0-9_]*$/iu.test(x.command.trim()) ||
                  !x.answer.trim(),
              ) ||
              new Set(commands.map((x) => x.command.trim().toLowerCase()))
                .size !== commands.length
            ) {
              error.textContent =
                "Укажи имя от двух букв, приветствие и разные команды с ответами.";
              return;
            }
            await request(path, {
              action: "bot",
              id: bot?.id,
              revision: bot?.revision,
              name: name.value,
              greeting: greeting.value,
              commands,
            });
            if (current(container)) await reload();
          },
          "primary",
        );
        container.replaceChildren(
          button("‹ Отмена", () => bots(id).catch(fail), "secondary"),
          name,
          greeting,
          text(
            "small",
            "От 1 до 12 команд вида /правила. Участники увидят все ответы.",
          ),
          entries,
          button("+ Команда", () => add(), "secondary"),
          save,
        );
        if (bot)
          container.append(
            action("Удалить бота", async () => {
              if (!confirm("Удалить бота и все его команды?")) return;
              await request(path, {
                action: "delete-bot",
                id: bot.id,
                revision: bot.revision,
              });
              if (current(container)) await reload();
            }),
          );
      }
    }
    await reload();
  }
  function view(id) {
    if (navigate) {
      navigate(id);
      return;
    }

    const path = "rooms/" + id;
    const feed = div("room-feed");
    const menu = el("details", { className: "room-menu" });
    const bar = div("room-bottom");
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
    input.value = drafts.get(id) || "";
    drafts.delete(id);
    let nonce = crypto.randomUUID();
    input.oninput = () => {
      nonce = crypto.randomUUID();
    };
    input.onkeydown = (e) => {
      if (
        e.key === "Enter" &&
        !e.shiftKey &&
        !e.isComposing &&
        matchMedia("(pointer:fine)").matches
      ) {
        e.preventDefault();
        send.click();
      }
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
            text: prompt + ". До 2000 знаков, без пояснений.\n" + body,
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
          (p.bot_name ? "Бот · " + p.bot_name + " · @" : "@") +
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
      if (room.mine || room.moderator || p.mine) moderate("Удалить", "remove");
      if (!p.mine) moderate("Пожаловаться и скрыть", "report");
      if (room.mine || room.moderator)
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
    let seenSeq;
    async function refresh(scroll = false) {
      const n = ++revision;
      const params = new URLSearchParams();
      if (before) params.set("before", before);
      if (search.value.trim()) params.set("q", search.value.trim());
      const data = await request(path + (params.size ? "?" + params : ""));
      if (!current(feed) || n !== revision) return;
      const group = data.kind === "group";
      screen.querySelector("h2").replaceWith(channelTitle(data, "h2"));
      input.placeholder = group ? "Публичное сообщение" : "Публикация в канале";
      send.textContent = group ? "Отправить" : "Опубликовать";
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
      changed?.();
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
      controls.replaceChildren(
        copy("https://gyert.ru/#room/" + id, "Пригласить"),
      );
      if (data.mine)
        controls.append(
          button(
            "Администраторы",
            () => {
              const username = el("input", {
                placeholder: "@участник",
                maxLength: 33,
              });
              const change = async (name, enabled) => {
                await request(path, {
                  action: "moderator",
                  username: name,
                  enabled,
                });
                if (current(username)) view(id);
              };
              show(
                "Администраторы",
                () => view(id),
                text(
                  "small",
                  "Участники с этой ролью могут публиковать, закреплять и удалять сообщения.",
                ),
                username,
                action("Назначить", () => change(username.value, true)),
                ...data.moderators.map((m) =>
                  action("Снять роль · @" + m.username, () =>
                    change(m.username, false),
                  ),
                ),
              );
            },
            "secondary",
          ),
        );
      if (data.mine || data.hasBots)
        controls.append(
          action("Боты", async () => {
            drafts.set(id, input.value);
            await bots(id).catch(fail);
          }),
        );
      bar.replaceChildren();
      if (!data.mine)
        (data.joined ? controls : bar).append(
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
              changed?.();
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
      if (data.mine || data.moderator || (group && data.joined)) {
        if (!composer.contains(input))
          composer.replaceChildren(input, send, tools);
      } else {
        composer.replaceChildren();
        if (data.joined)
          bar.append(text("small", "Публиковать могут только администраторы"));
      }
      feed.replaceChildren(...data.posts.map((p) => post(p, data)));
      if (!data.posts.length)
        feed.append(
          text(
            "p",
            search.value.trim() ? "Ничего не найдено" : "Пока нет публикаций",
          ),
        );
      feed.scrollTop = bottom ? feed.scrollHeight : offset;
      const last = data.posts.at(-1);
      if (
        data.joined &&
        last &&
        last.seq !== seenSeq &&
        !document.hidden &&
        !params.size &&
        feed.scrollHeight - feed.scrollTop - feed.clientHeight < 5
      ) {
        await request(path, { action: "read", seq: String(last.seq) });
        seenSeq = last.seq;
        changed?.();
      }
    }
    menu.append(
      text("summary", "Меню чата"),
      controls,
      search,
      text("small", info),
    );
    show(
      "Публичный чат",
      panel ? () => history.back() : list,
      menu,
      pin,
      feed,
      bar,
      composer,
    );
    const top = screen.querySelector(".top");
    const heading = div("summary", top.querySelector("h2"), subtitle);
    top.append(heading);
    const toggle = button(
      "•••",
      () => {
        menu.open = !menu.open;
        toggle.setAttribute("aria-expanded", String(menu.open));
      },
      "icon channel-menu",
    );
    toggle.setAttribute("aria-label", "Меню чата");
    top.append(toggle);
    composer.classList.add("room-compose");
    feed.setAttribute("role", "log");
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
