import { emojiGrid, copy, button, div, el, icon, text } from "./ui.js";

const key = (owner, nonce) => owner + "/" + nonce;
const ref = (m) => key(m.sender_id, m.client_message_id);
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const graphemes =
  Intl.Segmenter && new Intl.Segmenter("ru", { granularity: "grapheme" });
export function emoji(value) {
  return (
    typeof value === "string" &&
    value.length <= 32 &&
    /[\p{Extended_Pictographic}\p{Regional_Indicator}\u20e3]/u.test(value) &&
    !/[\p{Cc}\p{Bidi_Control}]/u.test(value) &&
    (graphemes
      ? [...graphemes.segment(value)].length === 1
      : [...value].length === 1 ||
        ["❤️", "👍", "🔥", "😮", "😂", "😢"].includes(value))
  );
}

// A control operation is a structured value inside the signed body, never
// parsed from user-entered text. Rebuild projections on pagination so events
// received before their targets are reconciled without rewriting history.
export function projectHistory(rows) {
  const index = new Map(),
    messages = [];
  let pin = null;
  for (const raw of rows) {
    if (raw.deleted && raw.edit_of) continue;
    if (typeof raw.body === "string") {
      const m = { ...raw, reactions: new Map() };
      messages.push(m);
      if (raw.verified) index.set(ref(m), m);
      continue;
    }
    const a = raw.body?.action;
    if (
      !raw.verified ||
      raw.reply ||
      raw.attachment ||
      !Array.isArray(a) ||
      a.length !== 4
    )
      continue;
    const [op, owner, nonce, value] = a;
    if (
      typeof owner !== "string" ||
      !uuid.test(owner) ||
      typeof nonce !== "string" ||
      !uuid.test(nonce)
    )
      continue;
    const id = key(owner, nonce),
      m = index.get(id);
    if (op === "pin" && typeof value === "boolean" && !m?.hidden) {
      if (value) pin = id;
      else if (pin === id) pin = null;
      continue;
    }
    if (!m || m.hidden || m.seq >= raw.seq) continue;
    if (op === "reaction") {
      if (value === null) m.reactions.delete(raw.sender_id);
      else if (emoji(value)) m.reactions.set(raw.sender_id, value);
    }
    if (raw.sender_id !== owner) continue;
    if (
      op === "edit" &&
      (raw.edit_of === m.id ||
        new Date(raw.created_at) - new Date(m.created_at) <= 3600000) &&
      typeof value === "string" &&
      [...value].length <= 4000 &&
      (value.trim() || m.attachment)
    ) {
      m.body = value;
      m.edited = true;
    }
    if (op === "hide" && value === null) {
      if (pin === id) pin = null;
      m.hidden = true;
      m.body = "Сообщение скрыто автором";
      m.attachment = m.reply = undefined;
      m.verified = false;
      m.edited = false;
      m.reactions.clear();
    }
  }
  return { messages, pin, pinned: index.get(pin) };
}

export function chatActions({
  dialog,
  user,
  row,
  queue,
  saveText,
  removeMessage,
  chats,
  jumpTo,
  older,
  active,
}) {
  const bar = div("action-bar");
  bar.hidden = true;
  const selected = new Set(),
    nodes = new Map();
  let state = { messages: [] },
    hasMore = false;
  const close = () => dialog.close();
  function sheet(title, ...kids) {
    dialog.replaceChildren(
      div("top", text("h2", title, "msg-sheet-title"), icon("close", close)),
      ...kids.filter((item) => item != null),
    );
    if (!dialog.open) {
      dialog.showModal();
      dialog.addEventListener(
        "close",
        () => {
          if (!dialog.open && dialog.querySelector(".msg-sheet-title"))
            dialog.replaceChildren();
        },
        { once: true },
      );
    }
    dialog.scrollTop = 0;
  }
  function dispatch(m, op, value) {
    if (!active()) return;
    queue.add(
      row.id,
      { action: [op, m.sender_id, m.client_message_id, value] },
      undefined,
      undefined,
      row.peer_id,
      op === "edit" ? { edit_of: m.id } : {},
    );
  }
  const preview = (m) =>
    [...(m.body || m.attachment?.name || "")].slice(0, 100).join("");
  const reset = () => {
    selected.clear();
    updateBar();
  };
  function forward(items) {
    const value = "Переслано\n" + items.map((m) => m.body).join("\n\n");
    const recipients = chats().filter((c) => c.id !== row.id && !c.blocked);
    const length = [...value].length;
    const choose = (c) => {
      sheet(
        "Переслать @" + c.username + "?",
        text("p", value, "action-preview"),
        text(
          "small",
          "В новом чате появится копия текста без вложений и имени автора.",
        ),
        button(
          "Отправить",
          () => {
            if (!active()) return;
            const current = chats().find(
              (chat) =>
                chat.id === c.id && chat.peer_id === c.peer_id && !chat.blocked,
            );
            if (
              !current ||
              current.username !== c.username ||
              items.some(
                (m) =>
                  !state.messages.some(
                    (v) => v.id === m.id && v.verified && v.body === m.body,
                  ),
              )
            ) {
              sheet(
                "Данные изменились",
                text("p", "Проверь сообщения и получателя ещё раз."),
              );
              return;
            }
            queue.add(c.id, value, undefined, undefined, c.peer_id);
            reset();
            sheet(
              "В очереди",
              text(
                "p",
                "Проверь отправку в чате @" +
                  c.username +
                  ". Если включён строгий режим, сначала сверь ключи с получателем.",
              ),
            );
          },
          "primary msg-forward-confirm",
        ),
      );
    };
    sheet(
      "Переслать текст",
      text(
        "small",
        length > 4000
          ? "Выбери меньше текста. Предел с заголовком — 4000 символов."
          : !recipients.length
            ? "Начни другой диалог, чтобы переслать текст."
            : "Выбери диалог. Файлы останутся здесь.",
      ),
      ...(length > 4000
        ? []
        : recipients.map((c) =>
            button("@" + c.username, () => choose(c), "secondary"),
          )),
    );
  }
  function updateBar() {
    bar.replaceChildren();
    for (const [id, n] of nodes)
      n.classList.toggle("msg-selected", selected.has(id));
    if (selected.size) {
      const items = state.messages.filter((m) => selected.has(m.id));
      bar.append(
        text("small", "Выбрано · " + items.length),
        button("Переслать", () => forward(items), "secondary msg-forward"),
        icon("close", reset, "step", "Снять выделение"),
      );
    } else if (state.pinned) {
      const m = state.pinned;
      bar.append(
        button("Закреплено · " + preview(m), () => jumpTo(m), "pinned-message"),
        icon("close", () => dispatch(m, "pin", false), "step", "Открепить"),
      );
    } else if (state.pin && hasMore) {
      bar.append(
        button(
          "Загрузить историю до закреплённого",
          async () => {
            for (let i = 0; i < 3 && active() && hasMore && !state.pinned; i++)
              if (!(await older())) break;
            if (state.pinned && active()) jumpTo(state.pinned);
          },
          "pinned-message",
        ),
      );
    }
    bar.hidden = !bar.childElementCount;
  }
  function project(rows) {
    hasMore = rows[0]?.seq > 1;
    state = projectHistory(rows);
    nodes.clear();
    for (const id of selected)
      if (
        !state.messages.some((m) => m.id === id && m.verified && m.body.trim())
      )
        selected.delete(id);
    updateBar();
    return state.messages;
  }
  function edit(m) {
    const input = el("textarea", {
      value: m.body,
      rows: 5,
      className: "msg-edit-value",
      ariaLabel: "Текст сообщения",
    });
    const issue = text("small", "", "error");
    sheet(
      "Изменить сообщение",
      input,
      text("small", "Прежняя версия останется в зашифрованной истории."),
      issue,
      button(
        "Сохранить",
        () => {
          if (
            [...input.value].length > 4000 ||
            (!input.value.trim() && !m.attachment)
          ) {
            issue.textContent = "Проверь текст. Допустимо до 4000 символов.";
            return;
          }
          if (
            !state.messages.some(
              (v) => v.id === m.id && v.verified && v.body === m.body,
            )
          ) {
            issue.textContent = "Сообщение уже изменено. Открой его заново.";
            return;
          }
          if (m.body !== input.value) dispatch(m, "edit", input.value);
          close();
        },
        "primary msg-edit-save",
      ),
    );
    input.focus();
  }
  function react(m, value) {
    dispatch(m, "reaction", m.reactions.get(user.id) === value ? null : value);
  }
  function menu(m) {
    const mine = m.sender_id === user.id;
    const own = m.reactions.get(user.id);
    const other = el("input", {
      placeholder: "Другой эмодзи",
      ariaLabel: "Другой эмодзи",
      maxLength: 32,
    });
    const custom = button(
      "Добавить",
      () => {
        react(m, other.value);
        close();
      },
      "secondary",
    );
    custom.disabled = true;
    other.oninput = () => {
      custom.disabled = !emoji(other.value);
    };
    const pin = state.pin === ref(m);
    sheet(
      "Сообщение",
      text("p", preview(m), "action-preview"),
      div(
        "quick-react",
        ...["❤️", "👍", "🔥", "😂", "😮", "😢"].map((symbol) => {
          const b = button(
            symbol,
            () => {
              react(m, symbol);
              close();
            },
            "msg-react",
          );
          b.setAttribute("aria-pressed", String(own === symbol));
          return b;
        }),
      ),
      el(
        "details",
        { className: "more-reactions" },
        text("summary", "Ещё реакции"),
        emojiGrid((s) => {
          react(m, s);
          close();
        }),
        div("custom-react", other, custom),
      ),
      button(
        "Ответить",
        () => {
          const target = nodes.get(m.id)?.querySelector(".reply");
          close();
          target?.click();
        },
        "secondary msg-answer",
      ),
      m.body.trim() ? copy(m.body, "Скопировать текст") : null,
      m.body.trim() && saveText
        ? button(
            "В избранное",
            async (e) => {
              const b = e.currentTarget;
              b.disabled = true;
              try {
                await saveText(m.body);
                b.textContent = "Сохранено в Избранном";
                setTimeout(() => {
                  if (b.isConnected && dialog.open) close();
                }, 650);
              } catch {
                b.disabled = false;
                b.textContent = "Не сохранено · повторить";
              }
            },
            "secondary msg-save",
          )
        : null,
      own
        ? button(
            "Убрать реакцию " + own,
            () => {
              dispatch(m, "reaction", null);
              close();
            },
            "secondary",
          )
        : null,
      button(
        pin ? "Открепить" : "Закрепить для обоих",
        () => {
          dispatch(m, "pin", !pin);
          close();
        },
        "secondary msg-pin",
      ),
      m.body.trim()
        ? button("Переслать текст", () => forward([m]), "secondary msg-forward")
        : null,
      m.body.trim()
        ? button(
            selected.has(m.id) ? "Снять выделение" : "Выбрать",
            () => {
              if (selected.has(m.id)) selected.delete(m.id);
              else selected.add(m.id);
              updateBar();
              close();
            },
            "secondary msg-select",
          )
        : null,
      mine &&
        !m.expires_at &&
        Date.now() - new Date(m.created_at).getTime() < 3600000
        ? button("Изменить", () => edit(m), "secondary msg-edit")
        : null,
      mine
        ? button(
            "Удалить у обоих",
            () =>
              sheet(
                "Удалить сообщение?",
                text(
                  "p",
                  "Gyert удалит сообщение, его редакции и файл из рабочей базы. Сохранённые копии останутся.",
                ),
                button(
                  "Удалить у обоих",
                  () => {
                    removeMessage(m);
                    close();
                  },
                  "danger msg-hide-confirm",
                ),
              ),
            "danger msg-hide",
          )
        : null,
    );
  }
  function decorate(node, m, reply) {
    if (!m.verified) return;
    nodes.set(m.id, node);
    node.classList.toggle("msg-selected", selected.has(m.id));
    const meta = node.querySelector(".bubble-meta");
    let swipedUntil = 0;
    node.onclick = (e) => {
      if (
        !globalThis.matchMedia?.("(pointer: coarse)").matches ||
        Date.now() < swipedUntil ||
        dialog.open ||
        e.target.closest("button,a,video,input,audio") ||
        window.getSelection()?.toString()
      )
        return;
      menu(m);
    };
    const more = button("•••", () => menu(m), "msg-menu");
    more.setAttribute("aria-label", "Действия с сообщением");
    let timer,
      origin,
      ready = false;
    function cancel() {
      clearTimeout(timer);
      origin = null;
      ready = false;
      node.classList.remove("slide", "reply-ready");
    }
    node.onpointerdown = (e) => {
      cancel();
      if (
        e.pointerType !== "touch" ||
        !e.isPrimary ||
        e.target.closest("button,a,input,video,audio")
      )
        return;
      origin = [e.clientX, e.clientY, e.pointerId];
      timer = setTimeout(() => {
        cancel();
        if (
          node.isConnected &&
          !dialog.open &&
          !window.getSelection()?.toString()
        )
          menu(m);
      }, 440);
    };
    node.onpointermove = (e) => {
      if (!origin || e.pointerId !== origin[2]) return;
      const dx = origin[0] - e.clientX,
        dy = Math.abs(e.clientY - origin[1]);
      if ((dy > 20 && dy > Math.abs(dx) * 0.6) || dx < -9) return cancel();
      if (Math.hypot(dx, dy) > 9) clearTimeout(timer);
      if (dx > 12 && dx > dy * 1.6) {
        if (!node.hasPointerCapture?.(e.pointerId)) {
          try {
            node.setPointerCapture?.(e.pointerId);
          } catch {
            /* synthetic input */
          }
        }
        node.classList.add("slide");
      }
      ready = dx >= 54 && dy < 42;
      node.classList.toggle("reply-ready", ready);
    };
    node.onpointerup = (e) => {
      const respond =
        ready &&
        origin?.[2] === e.pointerId &&
        node.isConnected &&
        !dialog.open &&
        !window.getSelection()?.toString();
      cancel();
      if (respond) {
        swipedUntil = Date.now() + 500;
        reply?.();
      }
    };
    node.onpointercancel = node.onpointerleave = cancel;
    node.onlostpointercapture = (e) => {
      // Capturing on the bubble releases the touch target inside it first.
      if (e.target === node) cancel();
    };
    node.oncontextmenu = (e) => {
      cancel();
      if (dialog.open) {
        e.preventDefault();
        return;
      }
      if (window.getSelection()?.toString()) return;
      e.preventDefault();
      menu(m);
    };
    meta.append(more);
    if (m.edited) meta.before(text("small", "Изменено", "msg-edited"));
    if (m.reactions.size) {
      const reactions = div("msg-reactions");
      for (const symbol of new Set(m.reactions.values())) {
        const count = [...m.reactions.values()].filter(
          (s) => s === symbol,
        ).length;
        const b = button(
          symbol + (count > 1 ? " " + count : ""),
          () => react(m, symbol),
          "msg-reaction",
        );
        b.setAttribute(
          "aria-pressed",
          String(m.reactions.get(user.id) === symbol),
        );
        reactions.append(b);
      }
      meta.before(reactions);
    }
  }
  return { bar, project, decorate, visible: () => state.messages };
}
