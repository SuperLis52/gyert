import { button, div, el, icon, text } from "./ui.js";

const kinds = { halo: "Сияние", nova: "Вспышка", orbit: "Орбита" };
const label = (gift) => kinds[gift.kind] + " №" + gift.serial;
const ref = ({ serial, revision }) => ({ serial, revision });
const note = (s) => text("small", s);

function picture(gift) {
  return div("gift-picture " + gift.kind, el("i"), text("strong", label(gift)));
}

export function openGifts({ dialog, request, settings }) {
  const host = div("gift-host");
  const message = el("small", { role: "alert", className: "error" });
  const header = div(
    "gift-header",
    icon("back", settings),
    text("h3", "Gyert Gifts"),
    icon("close", () => dialog.close()),
  );
  dialog.replaceChildren(
    header,
    note("Тестовая коллекция Gyert. Обмен бесплатный, без денег и блокчейна."),
    div(
      "gift-soon",
      text("strong", "Скоро"),
      note(
        "NFT-подарки, NFT-номера и дополнительные NFT-юзернеймы на блокчейне.",
      ),
    ),
    host,
    message,
  );
  if (!dialog.open) dialog.showModal();
  let current = "Коллекция",
    busy = false;
  function show(...items) {
    message.textContent = "";
    host.replaceChildren(...items);
    dialog.scrollTop = 0;
  }
  async function run(task) {
    if (busy) return;
    busy = true;
    message.textContent = "";
    host.setAttribute("inert", "");
    try {
      await task();
    } catch (e) {
      message.textContent =
        {
          400: "Проверьте введённое имя.",
          403: "Проверьте разрешения на сообщения у обоих участников.",
          404: "Получатель не найден.",
          409: "Коллекция изменилась или достигнут лимит. Обновите список.",
          429: "Слишком часто. Повторите позже.",
        }[e.status] ?? "Нет ответа сервера. Обновите список перед повтором.";
      message.append(button("Обновить", () => load(), "secondary"));
      message.scrollIntoView({ block: "nearest" });
    } finally {
      busy = false;
      host.removeAttribute("inert");
    }
  }
  const load = (cursor = 0) => run(() => refresh(cursor));
  const submit = (data) =>
    run(async () => {
      await request("gifts", data);
      current = "Коллекция";
      await refresh(0, "Готово");
    });
  const cancel = () => button("Назад", () => load(), "secondary");
  function confirm(items, data, action) {
    show(
      ...items,
      note("После передачи отменить действие нельзя."),
      button(action, () => submit(data), "primary"),
      cancel(),
    );
  }
  function detail(g) {
    if (g.wanted) {
      show(
        picture(g),
        note("В обмен на «" + kinds[g.wanted] + "»"),
        button(
          "Снять с обмена",
          () => submit({ ...ref(g), action: "list", wanted: null }),
          "primary",
        ),
        cancel(),
      );
      return;
    }
    const input = el("input", {
      placeholder: "@username",
      maxLength: 33,
      ariaLabel: "Получатель",
      autocomplete: "off",
    });
    show(
      picture(g),
      text("strong", "Подарить"),
      input,
      button(
        "Проверить получателя",
        () =>
          run(async () => {
            const peer = await request("users/lookup", {
              username: input.value.trim().replace(/^@/, ""),
            });
            confirm(
              [picture(g), text("strong", "Подарить @" + peer.username + "?")],
              { action: "send", ...ref(g), peer_id: peer.id },
              "Подарить",
            );
          }),
        "primary",
      ),
      text("strong", "Предложить обмен"),
      note(
        "Предложение увидят участники Gyert. Когда кто-то согласится, вы получите любой экземпляр выбранной серии автоматически.",
      ),
      ...Object.keys(kinds)
        .filter((k) => k !== g.kind)
        .map((k) =>
          button(
            "Хочу «" + kinds[k] + "»",
            () =>
              confirm(
                [
                  picture(g),
                  text(
                    "strong",
                    "Выставить в обмен на «" + kinds[k] + "» с любым номером?",
                  ),
                ],
                { action: "list", ...ref(g), wanted: k },
                "Выставить",
              ),
            "secondary",
          ),
        ),
      cancel(),
    );
  }
  async function refresh(cursor = 0, status = "") {
    const { mine, offers, claimed, more, activity } = await request(
      "gifts?after=" + cursor,
    );
    const tabs = div(
      "gift-tabs",
      ...["Коллекция", "Обмен", "История"].map((name) =>
        button(
          name,
          () => {
            current = name;
            load();
          },
          current === name ? "selected" : "",
        ),
      ),
    );
    const grid = div("gift-grid");
    show(tabs, status ? text("strong", status) : "");
    if (current === "История") {
      host.append(note("Последние 30 передач"));
      if (!activity.length)
        host.append(note("Здесь появятся подарки и обмены."));
      for (const a of activity) {
        const action =
          a.action === "sent"
            ? "Подарено №" + a.outgoing
            : a.action === "received"
              ? "Получено №" + a.incoming
              : "Обмен №" + a.outgoing + " → №" + a.incoming;
        host.append(
          div(
            "gift-entry",
            text("strong", action),
            note(new Date(a.occurred).toLocaleString("ru")),
          ),
        );
      }
      return;
    }
    if (current === "Коллекция") {
      if (!claimed)
        host.append(
          note("Три подарка бесплатно один раз на аккаунт."),
          button(
            "Получить набор",
            () => submit({ action: "claim" }),
            "primary",
          ),
        );
      host.append(note("Мои подарки · " + mine.length + " из 60"), grid);
      for (const g of mine) {
        const b = button("", () => detail(g), "gift-item");
        b.append(
          picture(g),
          note(
            g.wanted ? "За «" + kinds[g.wanted] + "»" : "Подарить или обменять",
          ),
        );
        grid.append(b);
      }
      return;
    }
    if (!offers.length)
      host.append(
        note(
          "Пока нет предложений. Выберите подарок в своей коллекции и предложите обмен.",
        ),
      );
    host.append(grid);
    for (const g of offers) {
      const choices = mine.filter((m) => m.kind === g.wanted && !m.wanted);
      const item = div(
        "gift-item",
        picture(g),
        note("Нужна серия «" + kinds[g.wanted] + "»"),
      );
      if (!choices.length) item.append(note("Нет свободного экземпляра"));
      else
        item.append(
          button(
            "Выбрать",
            () =>
              show(
                picture(g),
                text("strong", "Какой подарок отдадите?"),
                ...choices.map((m) =>
                  button(
                    label(m),
                    () =>
                      confirm(
                        [
                          picture(g),
                          text(
                            "strong",
                            "Отдать " +
                              label(m) +
                              " и получить " +
                              label(g) +
                              "?",
                          ),
                        ],
                        {
                          action: "swap",
                          ...ref(m),
                          offer: g.serial,
                          version: g.revision,
                        },
                        "Обменять",
                      ),
                    "secondary",
                  ),
                ),
                cancel(),
              ),
            "secondary",
          ),
        );
      grid.append(item);
    }
    if (more)
      host.append(
        button("Далее", () => load(offers.at(-1).serial), "secondary"),
      );
    if (cursor) host.append(button("В начало", () => load(), "secondary"));
  }
  show(note("Загрузка…"));
  load();
}
