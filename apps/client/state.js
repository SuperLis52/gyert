import { delay } from "./transport.js";
export function merge(old, added) {
  const unique = new Map(old.map((m) => [m.id, m]));
  for (const msg of added) unique.set(msg.id, msg);
  return [...unique.values()].sort((a, b) => a.seq - b.seq);
}
export function outbox(request, changed, encrypt, checkRetry) {
  const items = new Map();
  let stopped = false;
  function remove(item) {
    clearTimeout(item.timer);
    items.delete(item.client_message_id);
  }
  async function retry(item) {
    if (stopped || item.busy || !items.has(item.client_message_id)) return;
    clearTimeout(item.timer);
    item.busy = true;
    changed();
    try {
      const { client_message_id } = item;
      if (item.cipher && checkRetry) await checkRetry(item);
      item.cipher ??= await encrypt(item);
      if (stopped) return;
      await request("dialogs/" + item.chat + "/messages", {
        client_message_id,
        body: item.cipher,
        format: "openpgp-v1",
        ...item.extra,
        ...(item.attachment ? { attachment_id: item.attachment.id } : {}),
      });
      remove(item);
      if (!stopped) changed(true);
    } catch (e) {
      if (stopped) return;
      item.busy = false;
      item.status = e.status;
      if (e.message === "unverified") {
        item.reason = "Сначала сверь ключи в настройках чата";
        changed();
        return;
      }
      if (e.status === 413 || e.status === 507 || e.status === 409) {
        item.reason =
          e.status === 409
            ? "Повтор не совпал с исходным сообщением"
            : "Превышен лимит файла или хранилища";
        changed();
        return;
      }
      if (
        e.message === "missing" ||
        e.message === "changed" ||
        e.status === 403 ||
        e.status === 400
      ) {
        item.reason = "Отправка недоступна";
        changed();
        return;
      }
      if (!e.status || e.status >= 500 || e.status === 429)
        item.timer = setTimeout(() => retry(item), delay(item.attempt++));
      changed();
    }
  }
  return {
    add(chat, body, reply, upload, recipient, extra = {}) {
      const item = {
        chat,
        body,
        reply,
        upload,
        recipient,
        extra,
        client_message_id: crypto.randomUUID(),
        attempt: 0,
      };
      items.set(item.client_message_id, item);
      retry(item);
    },
    retry,
    cancel(item) {
      if (!item.busy) {
        remove(item);
        changed();
      }
    },
    list: (chat) => [...items.values()].filter((i) => !chat || chat === i.chat),
    confirm(messages, user) {
      for (const m of messages)
        if (m.sender_id === user) {
          const item = items.get(m.client_message_id);
          if (item?.chat === m.dialog_id) remove(item);
        }
    },
    resume() {
      for (const item of items.values()) if (item.timer) retry(item);
    },
    stop() {
      stopped = true;
      for (const item of items.values()) remove(item);
    },
  };
}
