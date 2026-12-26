import { button, el, text, div, avatar } from "./ui.js";
import { protectBook, readBook } from "./vault.js";

function insert(result, name, tel) {
  const value = tel
    .trim()
    .replace(/^tel:/i, "")
    .replace(/[\s().-]/g, "");
  if (!/^\+?[0-9]{5,18}$/.test(value)) return;
  const label = name
    .replace(/[\p{Cc}\p{Bidi_Control}]/gu, "")
    .trim()
    .slice(0, 80)
    .toWellFormed();
  result.set(value, label || result.get(value) || "");
}
export function parseCards(raw) {
  const result = new Map();
  let full, parts, tels;
  for (const line of raw.replace(/\r?\n[ \t]/g, "").split(/\r?\n/)) {
    if (/^BEGIN:VCARD\s*$/i.test(line)) {
      tels = [];
      full = parts = "";
      continue;
    }
    if (!tels) continue;
    if (/^END:VCARD\s*$/i.test(line)) {
      for (const tel of tels) insert(result, full || parts, tel);
      tels = null;
      continue;
    }
    const field = /^(?:[\w-]+\.)?(FN|N|TEL)(?:;[^:]*)?:(.*)$/i.exec(line);
    if (!field) continue;
    const val = field[2].replace(/\\([,;\\])/g, "$1").trim();
    switch (field[1].toUpperCase()) {
      case "FN":
        full = val;
        break;
      case "N":
        parts = val.split(";").slice(0, 3).reverse().filter(Boolean).join(" ");
        break;
      case "TEL":
        tels.push(val);
    }
  }
  return result;
}
const path = "contacts/phone-book";
export async function phoneBook({ view, back, me, request, initial }) {
  const box = div("phone-entries"),
    tools = div("phone-tools"),
    status = text("small", "Загрузка…");
  const problem = view(
    "Телефонная книга",
    back,
    text(
      "small",
      "Выбранные имена и номера хранятся в зашифрованном виде и доступны на устройствах с твоим ключом Gyert. Поиск аккаунтов по номеру пока недоступен.",
    ),
    tools,
    status,
    box,
  );
  const active = () => Boolean(box.closest("dialog[open]"));
  let revision, book;
  function explain(e) {
    problem.textContent =
      {
        409: "На другом устройстве список изменился. Открой его заново.",
        413: "Слишком много данных. Выбери меньше контактов.",
      }[e.status] ||
      "Не удалось открыть или сохранить книгу. Проверь соединение и ключ.";
  }
  async function save(entries, btn) {
    btn.disabled = true;
    try {
      const armor = entries.size ? await protectBook(me, [...entries]) : null;
      if (!active() || !btn.isConnected) return;
      const saved = await request(path, { armor, revision });
      if (!active()) return;
      revision = saved.revision;
      book = entries;
      show();
    } catch (e) {
      explain(e);
    } finally {
      btn.disabled = false;
    }
  }
  function review(items) {
    if (!active()) return;
    problem.textContent = "";
    if (!items.size) {
      problem.textContent = "В карточках нет подходящих номеров.";
      return;
    }
    if (items.size > 2000) {
      problem.textContent = "Выбери файл с меньшим числом карточек.";
      return;
    }
    const picked = new Map();
    const confirm = button(
      "Сохранить",
      () => save(new Map([...book, ...picked]), confirm),
      "primary save-phones",
    );
    function counts() {
      const size = new Set([...book.keys(), ...picked.keys()]).size;
      status.textContent =
        "Выбрано · " +
        picked.size +
        "   /   В книге после сохранения · " +
        size +
        " из 500";
      confirm.disabled = !picked.size || size > 500;
    }
    tools.replaceChildren(button("Отмена", show, "secondary"), confirm);
    box.replaceChildren(
      text(
        "small",
        "Отметь нужные номера. При совпадении номера выбранное имя заменит прежнее.",
      ),
    );
    const checks = [];
    const all = el("input", { type: "checkbox", ariaLabel: "Выбрать все" });
    all.onchange = () => {
      const state = all.checked;
      picked.clear();
      for (const [index, [number, label]] of [...items].entries()) {
        checks[index].checked = state;
        if (state) picked.set(number, label || book.get(number) || "");
      }
      counts();
    };
    box.append(el("label", { className: "phone-row" }, all, "Выбрать все"));
    for (const [number, label] of items) {
      const check = el("input", { type: "checkbox" });
      checks.push(check);
      check.onchange = () => {
        if (check.checked) picked.set(number, label || book.get(number) || "");
        else picked.delete(number);
        all.checked = picked.size === items.size;
        all.indeterminate = !!picked.size && !all.checked;
        counts();
      };
      box.append(
        el(
          "label",
          { className: "phone-row" },
          check,
          div("", text("strong", label || "Без имени"), text("small", number)),
        ),
      );
    }
    counts();
  }
  function show() {
    problem.textContent = "";
    const query = el("input", {
      type: "search",
      placeholder: "Имя или номер",
      ariaLabel: "Имя или номер",
      autocomplete: "off",
    });
    const list = div("phone-list");
    const render = () => {
      const q = query.value.trim().toLowerCase();
      list.replaceChildren();
      for (const [number, label] of [...book].sort((a, b) =>
        a[1].localeCompare(b[1], "ru"),
      )) {
        if (!(label + " " + number).toLowerCase().includes(q)) continue;
        const remove = button(
          "Убрать",
          () => {
            if (
              !window.confirm(
                "Убрать номер из Gyert на всех устройствах? На телефоне он останется.",
              )
            )
              return;
            const next = new Map(book);
            next.delete(number);
            save(next, remove);
          },
          "phone-remove",
        );
        list.append(
          div(
            "phone-row",
            avatar(label || "#"),
            div(
              "",
              text("strong", label || "Без имени"),
              el("a", { href: "tel:" + number }, number),
            ),
            remove,
          ),
        );
      }
      if (!list.children.length)
        list.append(
          text(
            "small",
            book.size ? "Совпадений нет" : "Пока нет сохранённых номеров",
          ),
        );
    };
    query.oninput = render;
    box.replaceChildren(query, list);
    render();
    const file = el("input", {
      type: "file",
      hidden: true,
      accept: ".vcf,text/vcard,text/x-vcard",
    });
    file.onchange = async () => {
      const selected = file.files[0];
      file.value = "";
      if (!selected) return;
      try {
        if (selected.size > 4 * 1024 * 1024) throw Error();
        review(parseCards(await selected.text()));
      } catch {
        problem.textContent = "Выбери файл .vcf до 4 МБ.";
      }
    };
    tools.replaceChildren(
      file,
      button("Открыть файл .vcf", () => file.click(), "secondary load-vcard"),
    );
    if (navigator.contacts?.select)
      tools.prepend(
        button(
          "Выбрать на телефоне",
          async () => {
            try {
              const items = new Map();
              for (const row of await navigator.contacts.select(
                ["name", "tel"],
                { multiple: true },
              ))
                for (const number of row.tel || [])
                  insert(items, row.name?.[0] || "", number);
              if (items.size) review(items);
            } catch (e) {
              if (e.name !== "AbortError")
                problem.textContent = "Выбор недоступен. Используй файл .vcf.";
            }
          },
          "secondary choose-phones",
        ),
      );
    status.textContent =
      "Сохранено · " +
      book.size +
      " из 500. На iPhone открой «Контакты» → «Списки», удерживай список и выбери «Экспортировать». Сохрани .vcf в «Файлы».";
  }
  try {
    const data = await request(path);
    revision = data.revision;
    book = new Map(data.armor ? await readBook(me, data.armor) : []);
    if (active()) {
      show();
      if (initial) review(initial);
    }
  } catch (e) {
    status.textContent = "";
    explain(e);
  }
}
