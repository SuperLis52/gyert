import { div, text, el } from "./ui.js";

export function createPresence({ request }) {
  let stopped = false,
    view,
    pending = false,
    revision = 0;
  function render(node, value) {
    let caption = "";
    if (value?.status === "online") caption = "в сети";
    if (value?.status === "offline" && Number.isFinite(value.last_seen)) {
      const date = new Date(value.last_seen);
      caption =
        "в сети " +
        date.toLocaleString("ru-RU", {
          day: "2-digit",
          month: "2-digit",
          hour: "2-digit",
          minute: "2-digit",
        });
    }
    node.textContent = caption;
    node.hidden = !caption;
  }
  async function refresh() {
    const target = view;
    if (stopped || pending || document.hidden || !target?.node.isConnected)
      return;
    pending = true;
    const version = revision;
    try {
      const value = await request("dialogs/" + target.chat + "/presence");
      if (!stopped && version === revision && target === view)
        render(target.node, value);
    } catch {
      render(target.node, null);
    } finally {
      pending = false;
    }
  }
  function label(chat) {
    if (view?.chat === chat && !view.node.isConnected) return view.node;
    const node = text("small", "", "presence-label");
    node.hidden = true;
    queueMicrotask(() => {
      if (stopped || !node.isConnected) return;
      view = { chat, node };
      refresh();
    });
    return node;
  }
  const timer = setInterval(refresh, 20000);
  document.addEventListener("visibilitychange", refresh);

  return {
    label,
    invalidate() {
      ++revision;
      if (view) render(view.node, null);
      refresh();
    },

    stop() {
      stopped = true;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    },
  };
}

export function privacyControls(request, chat) {
  const path = chat ? "dialogs/" + chat + "/privacy" : "privacy";
  const status = text("small", "", "privacy-state");
  const box = div(
    "people-menu privacy-options",
    text(
      "strong",
      chat ? "Приватность в этом чате" : "Приватность во всех чатах",
    ),
  );
  const switches = new Map();
  function busy(value) {
    for (const input of switches.values()) input.disabled = value;
  }
  function display(data) {
    for (const [key, input] of switches) input.checked = data[key];
    busy(false);
  }
  for (const [field, label] of [
    ["hide_reads", "Скрыть прочтение"],
    ["hide_presence", "Скрыть время и статус в сети"],
  ]) {
    const input = el("input", {
      type: "checkbox",
      role: "switch",
      className: field,
      disabled: true,
    });
    switches.set(field, input);
    box.append(el("label", { className: "people-switch" }, label, input));
    input.onchange = async () => {
      busy(true);
      status.textContent = "Сохраняем…";
      try {
        display(await request(path, { field, hidden: input.checked }));
        status.textContent = "Сохранено на всех устройствах";
      } catch {
        input.checked = !input.checked;
        status.textContent =
          "Не удалось проверить сохранение. Открой настройки заново.";
      }
    };
  }
  status.setAttribute("role", "status");
  box.append(
    text(
      "small",
      chat
        ? "Скрытые сведения недоступны вам обоим. Общее ограничение действует и здесь."
        : "По умолчанию видны отметки прочтения, а взаимным контактам — статус в сети. Если скрыть что-то у себя, эти же сведения станут недоступны и у других. Для исключений открой настройки отдельного чата.",
    ),
    status,
  );
  request(path)
    .then(display)
    .catch(() => {
      status.textContent = "Настройки недоступны. Открой их заново.";
    });
  return box;
}
