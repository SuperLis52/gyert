import { div, text, el } from "./ui.js";

export function createPresence({ request }) {
  let enabled = false,
    stopped = false,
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
    if (
      stopped ||
      pending ||
      !enabled ||
      document.hidden ||
      !target?.node.isConnected
    )
      return;
    pending = true;
    const version = revision;
    try {
      const value = await request("dialogs/" + target.chat + "/presence");
      if (!stopped && enabled && version === revision && target === view)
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
  async function load(toggle, error) {
    const version = revision;
    try {
      const data = await request("presence");
      if (stopped || version !== revision) return;
      enabled = data.enabled;
      if (toggle) {
        toggle.checked = enabled;
        toggle.disabled = false;
      }
      if (enabled) refresh();
      else if (view) render(view.node, null);
    } catch {
      if (error) error.textContent = "Не удалось проверить видимость.";
    }
  }
  function setting() {
    const toggle = el("input", {
      type: "checkbox",
      role: "switch",
      className: "presence-toggle",
      disabled: true,
    });
    const error = text("small", "", "error");
    toggle.onchange = async () => {
      ++revision;
      toggle.disabled = true;
      error.textContent = "";
      try {
        const data = await request("presence", { enabled: toggle.checked });
        enabled = data.enabled;
        if (!enabled && view) render(view.node, null);
        if (enabled) refresh();
      } catch {
        error.textContent =
          "Не удалось подтвердить изменение. Проверьте настройку повторно.";
      } finally {
        toggle.checked = enabled;
        toggle.disabled = false;
      }
    };
    load(toggle, error);
    return div(
      "people-menu",
      el(
        "label",
        { className: "people-switch" },
        "Показывать статус «В сети»",
        toggle,
      ),
      text(
        "small",
        "На 24 часа для этого сеанса или до перезапуска сервера. Статус подключения и время выхода увидят взаимные контакты, которые тоже включили показ.",
      ),
      error,
    );
  }
  const timer = setInterval(refresh, 20000);
  document.addEventListener("visibilitychange", refresh);
  load();
  return {
    label,
    invalidate() {
      ++revision;
      if (view) render(view.node, null);
      refresh();
    },
    setting,
    stop() {
      stopped = true;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    },
  };
}

// Both controls are independent of the session's optional online grant.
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
        : "Скрытие взаимное. Для отдельных людей открой настройки чата. После включения показа собеседник снова увидит, до какого сообщения ты дочитал.",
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
