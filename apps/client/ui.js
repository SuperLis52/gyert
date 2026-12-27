import { t } from "./ru.js";
// Static paths only. User input is always inserted as text nodes.
const glyphs = {
  ai: "M11 3 14 10 21 13 14 16 11 23 8 16 1 13 8 10Z M19 2v6m-3-3h6",
  feed: "M3 9h18v9a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3zM3 9V6a3 3 0 0 1 3-3h12a3 3 0 0 1 3 3v3M7 3l3 6m4-6 3 6m-7 3 5 3-5 3z",
  heart: "M12 21 3.8 13A5.8 5.8 0 1 1 12 4.9 5.8 5.8 0 1 1 20.2 13Z",
  plus: "M12 5v14M5 12h14",
  play: "M7 4v16l13-8Z",
  sound: "M3 9h4l5-4v14l-5-4H3zM16 8a6 6 0 0 1 0 8m3-11a10 10 0 0 1 0 14",
  silent: "M3 9h4l5-4v14l-5-4H3zM16 9l6 6m0-6-6 6",
  more: "M5 12h.2M12 12h.2M19 12h.2",
  comment:
    "M21 11.5a9 8.5 0 0 1-9 8.5 11 11 0 0 1-3.5-.6L3 21l1.5-5A9 8.5 0 1 1 21 11.5Z",

  pin: "M14 3l7 7-3 1-4 4-1 5-9-9 5-1 4-4zM9 15l-6 6",
  bookmark: "M6 4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v17l-6-4-6 4z",
  folder:
    "M3 7V5a1 1 0 0 1 1-1h5l2 3h9a1 1 0 0 1 1 1v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7zm0 3h18",
  community:
    "M4 10v4a1 1 0 0 0 1 1h3l10 4V5L8 9H5a1 1 0 0 0-1 1ZM8 9v6l2 6H7l-2-6m16-5v4",

  chats:
    "M21 11a9 8 0 0 1-9 8l-3-.4L4 21l1.2-4.7A8 8 0 1 1 21 11ZM8 10h8m-8 4h5",
  camera: "M3 7h4l2-3h6l2 3h4v13H3zM16 13a4 4 0 1 1-8 0 4 4 0 1 1 8 0",
  mic: "M9 6a3 3 0 0 1 6 0v5a3 3 0 0 1-6 0zM5 10v1a7 7 0 0 0 14 0v-1M12 18v4M9 22h6",
  clip: "M20 11 11 20a6 6 0 0 1-8-8l9-9a4 4 0 0 1 6 6l-9 9a2 2 0 0 1-3-3l8-8",
  contacts:
    "M4 20a6 6 0 0 1 12 0M10 4a4 4 0 1 0 0 8 4 4 0 0 0 0-8M17 5a4 4 0 0 1 0 7m1 3a5 5 0 0 1 3 5",
  settings:
    "M12 3 20 7.5v9L12 21l-8-4.5v-9zM12 8.5a3.5 3.5 0 1 1 0 7 3.5 3.5 0 1 1 0-7",
  notifications: "M5 10a7 7 0 0 1 14 0v4l2 3H3l2-3zM10 21h4",
  privacy: "M12 3 4 6v5q0 7 8 10 8-3 8-10V6zM9 12l2 2 4-5",
  right: "m9 6 6 6-6 6",
  send: "M3 3l18 9-18 9 2-9zM5 12h10",
  back: "M20 12H4m7-7-7 7 7 7",
  close: "M6 6l12 12M6 18 18 6",
  search: "M18 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0M16 15l5 6",
  newChat: "M4 20l5-1L21 7l-4-4L5 15zM14 6l4 4",
  light:
    "M16 12a4 4 0 1 1-8 0 4 4 0 1 1 8 0M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1 1m12 12 1 1M5 19l1-1M18 6l1-1",
  dark: "M21 14A9 9 0 0 1 10 3a9 9 0 1 0 11 11z",
  profile: "M16 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0M4 21a8 7 0 0 1 16 0",
  down: "M12 3v17m-7-7 7 7 7-7",
};
export function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter((c) => c !== null && c !== undefined));
  if (tag === "select") {
    node.onmousedown = (e) => {
      if (e.button === 0) {
        e.preventDefault();
        openChoice(node);
      }
    };
    node.onkeydown = (e) => {
      if (["Enter", " ", "ArrowUp", "ArrowDown"].includes(e.key)) {
        e.preventDefault();
        openChoice(node);
      }
    };
  }
  return node;
}
export const div = (className, ...kids) => el("div", { className }, ...kids);
export const text = (tag, value, className = "") =>
  el(tag, { className, textContent: value });
export function button(label, onclick, className = "") {
  return el("button", { type: "button", className, onclick }, label);
}
export function icon(name, onclick, className = "icon", label = t[name]) {
  const btn = button("", onclick, className);
  btn.title = label;
  btn.setAttribute("aria-label", label);
  btn.append(symbol(name));
  return btn;
}
export function symbol(name) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  const path = document.createElementNS(svg.namespaceURI, "path");
  path.setAttribute("d", glyphs[name]);
  svg.append(path);
  return svg;
}
export const mark = () =>
  el("img", { src: "/mark.svg", alt: "", width: 50, height: 50 });
export function avatar(name) {
  return text(
    "span",
    name
      .trim()
      .split(/\s+/u)
      .slice(0, 2)
      .map((part) => [...part][0])
      .join("")
      .toUpperCase(),
    "avatar tint" +
      ([...name].reduce((n, c) => (n * 31 + c.codePointAt(0)) >>> 0, 0) % 7),
  );
}
export function field(label, props, hint) {
  const input = el("input", { required: true, ...props });
  const err = el("small", { className: "error", role: "alert" });
  const node = el(
    "label",
    {},
    label,
    input,
    hint ? text("small", hint) : null,
    err,
  );
  return { input, node, err };
}
export function theme() {
  const dark = document.documentElement.dataset.theme === "dark";
  return icon(dark ? "light" : "dark", (e) => {
    const mode = dark ? "light" : "dark";
    document.documentElement.dataset.theme = mode;
    try {
      localStorage.setItem("theme", mode);
    } catch {
      /* Storage disabled */
    }
    e.currentTarget.replaceWith(theme());
  });
}
export function copy(value, label = t.copy) {
  return button(
    label,
    async (e) => {
      const btn = e.currentTarget;
      try {
        await navigator.clipboard.writeText(value);
        btn.textContent = t.copied;
      } catch {
        btn.textContent = t.copyError;
      }
      setTimeout(() => (btn.textContent = label), 2500);
    },
    "secondary",
  );
}
export const clock = (d) =>
  new Date(d).toLocaleTimeString(t.locale, {
    hour: "2-digit",
    minute: "2-digit",
  });
export const date = (d) =>
  new Date(d).toLocaleDateString(t.locale, {
    day: "numeric",
    month: "long",
    year: "numeric",
  });
export function bubble(m, user, reply, quote) {
  const mine = m.sender_id === user;
  return div(
    "bubble" + (mine ? " mine" : ""),
    !m.deleted && m.format === "test-text-v1"
      ? text("strong", t.legacy, "legacy")
      : null,
    quote,
    text("span", m.body),
    div(
      "bubble-meta",
      reply ? button(t.reply, reply, "reply") : null,
      text("small", clock(m.created_at) + (mine ? " · " + t.accepted : "")),
    ),
  );
}
export function assistantChat(root, request) {
  const log = div("ai-log");
  const entries = [];
  const input = el("textarea", {
    rows: 2,
    placeholder: "Напиши GyertAI",
    maxLength: 3000,
  });
  const send = button(
    "Отправить",
    async () => {
      const value = input.value.trim();
      if (!value || send.disabled) return;
      send.disabled = true;
      input.value = "";
      const wait = text("p", "Думаю…");
      log.append(text("p", value, "ai-own"), wait);
      log.scrollTop = log.scrollHeight;
      try {
        const recent = entries
          .slice(-8)
          .map((x) => ({ ...x, content: x.content.slice(0, 800) }));
        const data = await request("assistant", { text: value, recent });
        entries.push(
          { role: "user", content: value },
          { role: "assistant", content: data.reply },
        );
        wait.textContent = data.reply;
        wait.after(
          button(
            "Скопировать",
            async (e) => {
              const b = e.currentTarget;
              try {
                await navigator.clipboard.writeText(data.reply);
                b.textContent = "Скопировано";
              } catch {
                b.textContent = "Выдели текст ответа";
              }
            },
            "ai-copy",
          ),
        );
      } catch (e) {
        wait.textContent =
          e.status === 429
            ? "Лимит запросов. Попробуй позже."
            : "GyertAI недоступен. Повтори отправку.";
        if (!input.value) input.value = value;
      } finally {
        send.disabled = false;
        wait.scrollIntoView({ block: "nearest" });
      }
    },
    "primary",
  );
  const sheet = el(
    "dialog",
    { className: "ai-sheet" },
    div(
      "top",
      mark(),
      text("h2", "GyertAI"),
      icon("close", () => sheet.close(), "icon", "Закрыть"),
    ),
    text(
      "small",
      "Временный чат. GyertAI получит твой запрос и последние реплики этого чата. Не отправляй пароли и личные данные.",
    ),
    log,
    input,
    send,
    button(
      "Очистить чат",
      () => {
        if (!send.disabled) {
          entries.length = 0;
          log.replaceChildren();
          input.value = "";
        }
      },
      "secondary",
    ),
  );
  input.onkeydown = (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      send.click();
    }
  };
  sheet.onclose = () => sheet.remove();
  return () => {
    root.append(sheet);
    sheet.showModal();
  };
}
function openChoice(select) {
  if (select.disabled || !select.isConnected) return;
  const popup = el("dialog", {
    className: "choice-menu",
    ariaLabel: select.ariaLabel || "Выбор",
  });
  for (const option of select.options) {
    const item = button(
      option.label,
      () => {
        select.value = option.value;
        select.dispatchEvent(new Event("input", { bubbles: true }));
        select.dispatchEvent(new Event("change", { bubbles: true }));
        popup.close();
      },
      "choice-item",
    );
    item.disabled = option.disabled;
    item.setAttribute("aria-pressed", String(option.selected));
    popup.append(item);
  }
  popup.onclick = (e) => {
    if (e.target === popup) popup.close();
  };
  popup.onclose = () => {
    popup.remove();
    select.focus();
  };
  select.closest("main")?.append(popup);
  popup.showModal();
  popup.querySelector('[aria-pressed="true"]')?.focus();
}
