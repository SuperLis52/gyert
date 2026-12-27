export async function api(
  path,
  body,
  { key, binary = false, method = body ? "POST" : "GET", user } = {},
) {
  const headers = { "X-Gyert": "1" };
  if (body) headers["Content-Type"] = "application/json";
  if (key) headers.Authorization = "Bearer " + key;
  if (user) headers["X-Gyert-User"] = user;
  const res = await fetch("/api/v1/" + path, {
    method,
    headers,
    body: JSON.stringify(body),
    credentials: "same-origin",
    redirect: "error",
    signal: AbortSignal.timeout(
      path.includes("/attachments") ||
        path.startsWith("feed") ||
        path.startsWith("stories") ||
        path === "assistant"
        ? 90000
        : 20000,
    ),
  });
  if (!res.ok) {
    const error = Object.assign(Error(), { status: res.status });
    if (path === "profile" && (res.status === 400 || res.status === 413)) {
      const issue = await res.json().catch(() => null);
      error.field = issue?.field;
    }
    throw error;
  }
  return binary ? res.blob() : res.json();
}
export const delay = (attempt) =>
  Math.min(30000, 1000 * 2 ** Math.min(5, attempt)) *
  (0.8 + Math.random() * 0.4);
export function listen(refresh, status, expired) {
  const socketURL = "wss://" + location.host + "/api/v1/ws";
  let ws,
    attempt = 0,
    timer,
    stopped = false;
  async function reconnect() {
    if (stopped) return;
    try {
      const ready = await fetch("/readyz", {
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.timeout(8000),
      });
      if (!ready.ok || !(await ready.json()).ok) throw Error();
      connect();
    } catch {
      if (!stopped) timer = window.setTimeout(reconnect, delay(attempt++));
    }
  }
  function connect() {
    if (stopped) return;
    window.clearTimeout(timer);
    if (ws && ws.readyState < 2) return;
    status(navigator.onLine ? "connecting" : "offline");
    ws = new WebSocket(socketURL);
    ws.onopen = () => {
      attempt = 0;
      status("");
      refresh({ type: "reconnect" });
    };
    ws.onmessage = (e) => {
      const msg = JSON.parse(e.data);
      if (msg.type === "session.revoked") expired();
      else refresh(msg);
    };
    ws.onclose = ({ code }) => {
      if (stopped) return;
      if (code === 4001) return expired();
      status(navigator.onLine ? "reconnect" : "offline");
      timer = window.setTimeout(reconnect, delay(attempt++));
    };
  }
  function resume() {
    if (!document.hidden) {
      connect();
      refresh();
    }
  }
  function offline() {
    status("offline");
    ws?.close();
  }
  window.addEventListener("online", resume);
  window.addEventListener("offline", offline);
  document.addEventListener("visibilitychange", resume);
  const poll = window.setInterval(() => {
    if (!document.hidden) refresh();
  }, 30000);
  connect();
  return () => {
    stopped = true;
    window.clearTimeout(timer);
    window.clearInterval(poll);
    ws?.close();
    window.removeEventListener("online", resume);
    window.removeEventListener("offline", offline);
    document.removeEventListener("visibilitychange", resume);
  };
}
