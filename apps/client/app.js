import { t, errorText } from "./ru.js";
import { api, listen } from "./transport.js";
import { outbox, merge } from "./state.js";
import {
  el,
  div,
  button,
  text,
  icon,
  mark,
  field,
  theme,
  copy,
  avatar,
  date,
  clock,
  bubble,
} from "./ui.js";

const root = document.querySelector("#root");
let mode = matchMedia("(prefers-color-scheme: dark)").matches
  ? "dark"
  : "light";
try {
  mode = localStorage.getItem("theme") || mode;
} catch {
  /* use system theme */
}
document.documentElement.dataset.theme = mode;
root.removeAttribute("aria-busy");
const alert = () => el("div", { role: "alert", className: "error" });
const notice = () => text("p", t.notice, "notice");
const submit = (label) =>
  el("button", { type: "submit", className: "primary" }, label);
const username = () =>
  field(t.name, {
    autocomplete: "username",
    placeholder: "@username",
    maxLength: 33,
    spellcheck: false,
    autocapitalize: "none",
  });
const clean = (input) => input.value.trim().replace(/^@/, "");
const brand = () =>
  div(
    "brand",
    mark(),
    text("strong", t.title),
    text("small", t.alpha, "badge"),
  );
function card(...children) {
  root.className = "auth";
  root.replaceChildren(
    div("corner", theme()),
    div("card", brand(), ...children),
    text("small", t.rights, "rights"),
  );
}
function auth(register = false, kept = "", reason = "") {
  const name = username();
  name.input.value = kept;
  const pass = field(
    t.password,
    {
      type: "password",
      minLength: 12,
      maxLength: 128,
      autocomplete: register ? "new-password" : "current-password",
    },
    register ? t.passHint : null,
  );
  const invite = field(t.invite, {
    autocomplete: "off",
    spellcheck: false,
    autocapitalize: "none",
    placeholder: t.inviteHint,
  });
  const agree = el("input", { type: "checkbox", required: true });
  const err = alert();
  err.textContent = reason;
  const send = submit(register ? t.register : t.login);
  const form = el(
    "form",
    {},
    name.node,
    register ? text("small", t.nameHint, "hint") : null,
    pass.node,
    register ? invite.node : null,
    register ? el("label", { className: "consent" }, agree, t.consent) : null,
    err,
    send,
  );
  const tabs = div(
    "tabs",
    ...[t.login, t.register].map((label, i) => {
      const btn = button(
        label,
        () => auth(!!i, name.input.value),
        register === !!i ? "selected" : "",
      );
      btn.setAttribute("aria-pressed", String(register === !!i));
      return btn;
    }),
  );
  card(
    tabs,
    register ? notice() : null,
    form,
    text("p", t.unavailable, "subtle"),
  );
  form.onsubmit = async (e) => {
    e.preventDefault();
    const value = clean(name.input);
    err.textContent =
      name.err.textContent =
      pass.err.textContent =
      invite.err.textContent =
        "";
    if (!/^[a-z][a-z0-9]{4,31}$/i.test(value)) {
      name.err.textContent = t.badName;
      return;
    }
    const code = invite.input.value.trim();
    if (register && !/^[\w-]{43}$/.test(code)) {
      invite.err.textContent = t.errors[403];
      return;
    }
    send.disabled = true;
    for (const tab of tabs.children) tab.disabled = true;
    try {
      const user = await api("auth/" + (register ? "register" : "login"), {
        username: value,
        password: pass.input.value,
        ...(register ? { invite: code, testOnly: agree.checked } : {}),
      });
      pass.input.value = invite.input.value = "";
      chat(user);
    } catch (e) {
      const target =
        { 400: name.err, 409: name.err, 401: pass.err, 403: invite.err }[
          e.status
        ] ?? err;
      target.textContent = e.status === 400 ? t.badName : errorText(e);
    } finally {
      send.disabled = false;
      for (const tab of tabs.children) tab.disabled = false;
    }
  };
}
function owner() {
  const key = field(t.ownerKey, { type: "password", autocomplete: "off" });
  const id = field(t.inviteId, { autocomplete: "off", required: false });
  const result = div("codes"),
    err = alert();
  const issue = submit(t.issue),
    revoke = button(t.revoke, () => act(true), "secondary");
  const form = el("form", {}, key.node, issue, id.node, revoke, err, result);
  form.onsubmit = (e) => {
    e.preventDefault();
    act(false);
  };
  async function act(remove) {
    if (!key.input.reportValidity()) return;
    issue.disabled = revoke.disabled = true;
    err.textContent = "";
    try {
      const value = id.input.value.trim();
      const data = await api(
        "owner/" + (remove ? "revoke" : "invites"),
        remove ? { id: value } : {},
        { key: key.input.value.trim() },
      );
      if (remove) {
        for (const node of result.children)
          if (node.id === value) node.remove();
        id.input.value = "";
        result.prepend(text("p", t.revoked));
      } else {
        id.input.value = data.id;
        const code = div(
          "code",
          text("code", data.code),
          copy(data.code),
          text("small", t.inviteId + " · " + data.id),
          text(
            "small",
            t.expires + new Date(data.expires_at).toLocaleString(t.locale),
          ),
        );
        code.id = data.id;
        result.prepend(code);
      }
    } catch (e) {
      err.textContent =
        e.status === 403
          ? t.badOwner
          : e.status === 404
            ? t.noInvite
            : errorText(e);
    } finally {
      issue.disabled = revoke.disabled = false;
    }
  }
  card(
    text("h1", t.owner),
    text("p", t.ownerInfo, "subtle"),
    form,
    el("a", { href: "/" }, t.return),
  );
  window.addEventListener("pagehide", () => {
    key.input.value = "";
    result.replaceChildren();
  });
}

function chat(user) {
  root.className = "shell";
  const list = div("list"),
    network = el("small", { role: "status" }),
    err = alert(),
    search = el("input", {
      placeholder: t.search,
      autocomplete: "off",
      maxLength: 33,
      spellcheck: false,
      autocapitalize: "none",
      required: true,
    });
  search.setAttribute("aria-label", t.search);
  const find = icon("search", null, "icon", t.find);
  find.type = "submit";
  const searchBox = el("form", { className: "search" }, search, find);
  const found = div("found");
  const side = el(
    "aside",
    {},
    div(
      "top",
      mark(),
      text("h1", t.chats),
      icon("newChat", () => {
        search.focus();
        search.select();
      }),
    ),
    searchBox,
    found,
    network,
    err,
    list,
    div(
      "self",
      button("@" + user.username, profile, "selfname"),
      theme(),
      icon("profile", profile),
    ),
  );
  const panel = el("section", { className: "panel" });
  const dialog = el("dialog");
  root.replaceChildren(side, panel, dialog);
  let active = null,
    chats = [],
    closed = false,
    stop = () => {},
    busy = false,
    again = false,
    savedScroll = 0,
    searchId = 0;
  const drafts = new Map();
  const queue = outbox(request, (sent) => {
    active?.pending();
    if (sent) refresh();
  });
  async function request(path, data, opts) {
    if (closed) throw Error();
    try {
      return await api(path, data, { ...opts, user: user.id });
    } catch (e) {
      if (e.status === 401) exit(t.again);
      throw e;
    }
  }
  function exit(reason = "") {
    if (closed) return;
    closed = true;
    active = null;
    stop();
    queue.stop();
    drafts.clear();
    window.removeEventListener("online", queue.resume);
    window.removeEventListener("beforeunload", leave);
    window.removeEventListener("popstate", back);
    document.removeEventListener("visibilitychange", seen);
    history.replaceState(null, "", "/");
    auth(false, "", reason);
  }
  function leave(e) {
    if (queue.list().length) {
      e.preventDefault();
      e.returnValue = true;
    }
  }
  function seen() {
    if (!document.hidden) active?.read();
  }
  function profile() {
    const sessions = div("sessions"),
      problem = alert();
    async function load() {
      try {
        const rows = await request("sessions");
        sessions.replaceChildren(
          ...rows.map((s) =>
            div(
              "session",
              text("small", date(s.created_at) + " · " + clock(s.created_at)),
              s.current
                ? text("small", t.current)
                : button(
                    t.end,
                    async () => {
                      try {
                        await request(
                          "sessions/" + s.id,
                          {},
                          { method: "DELETE" },
                        );
                        await load();
                      } catch (e) {
                        problem.textContent = errorText(e);
                      }
                    },
                    "secondary",
                  ),
            ),
          ),
        );
      } catch (e) {
        problem.textContent = errorText(e);
      }
    }
    dialog.replaceChildren(
      div(
        "top",
        text("h2", t.profile),
        icon("close", () => dialog.close()),
      ),
      avatar(user.username),
      text("h3", "@" + user.username),
      copy(location.origin + "/" + user.username, t.copyLink),
      text("h3", t.sessions),
      sessions,
      problem,
      button(
        t.logout,
        async () => {
          if (queue.list().length && !confirm(t.pending)) return;
          try {
            await request("auth/logout", {});
            exit();
          } catch (e) {
            problem.textContent = errorText(e);
          }
        },
        "secondary danger",
      ),
    );
    dialog.showModal();
    load();
  }
  function back() {
    active = null;
    root.classList.remove("opened");
    panel.replaceChildren(
      div("welcome", mark(), text("h2", t.select), text("p", t.intro)),
    );
    drawList();
    list.scrollTop = savedScroll;
  }
  function drawList() {
    const pos = list.scrollTop;
    list.replaceChildren(
      ...chats.map((row) => {
        const line = button(
          "",
          () => open(row),
          "row" + (active?.id === row.id ? " chosen" : ""),
        );
        const time =
          date(row.updated_at) === date(Date.now())
            ? clock(row.updated_at)
            : new Date(row.updated_at).toLocaleDateString(t.locale, {
                day: "numeric",
                month: "short",
              });
        line.append(
          avatar(row.username),
          div(
            "summary",
            text("strong", "@" + row.username),
            text("span", row.preview ?? t.noMessages),
          ),
          div(
            "meta",
            text("small", time),
            row.unread ? text("b", String(row.unread)) : null,
          ),
        );
        return line;
      }),
    );
    if (!chats.length) list.append(text("p", t.empty, "subtle"));
    list.scrollTop = pos;
  }
  search.oninput = () => {
    searchId++;
    found.replaceChildren();
  };
  searchBox.onsubmit = async (e) => {
    e.preventDefault();
    const id = ++searchId;
    found.replaceChildren();
    try {
      const peer = await request("users/lookup", { username: clean(search) });
      if (id !== searchId) return;
      const start = button(
        t.start,
        async () => {
          start.disabled = true;
          try {
            const row = await request("dialogs", { peer_id: peer.id });
            if (closed || id !== searchId) return;
            search.value = "";
            found.replaceChildren();
            open({ ...row, username: peer.username });
          } catch (e) {
            err.textContent = errorText(e);
            start.disabled = false;
          }
        },
        "secondary",
      );
      found.append(div("match", text("strong", "@" + peer.username), start));
    } catch (e) {
      if (id === searchId)
        found.append(
          text("p", e.status === 400 ? t.badName : errorText(e), "error"),
        );
    }
  };
  async function refresh() {
    if (closed) return;
    if (busy) {
      again = true;
      return;
    }
    busy = true;
    try {
      const rows = await request("dialogs");
      if (closed) return;
      chats = rows;
      drawList();
      err.textContent = "";
      const current = active;
      if (current)
        await current.sync(rows.find((row) => row.id === current.id)?.last_seq);
    } catch (e) {
      err.textContent = errorText(e);
      if (active) active.problem.textContent = errorText(e);
    } finally {
      busy = false;
      if (again) {
        again = false;
        refresh();
      }
    }
  }
  function open(row) {
    if (!active) {
      savedScroll = list.scrollTop;
      history.pushState({ chat: true }, "", "/");
    }
    const id = row.id,
      path = "dialogs/" + id;
    const head = div(
      "top",
      icon("back", () => history.back()),
      avatar(row.username),
      text("strong", "@" + row.username),
    );
    const problem = alert(),
      historyBox = div("history"),
      messages = div("messages"),
      pendingBox = div("messages");
    const more = button(t.history, older, "secondary older");
    const down = button(
      t.newer,
      () => {
        scrollEnd();
        read();
      },
      "jump",
    );
    down.hidden = more.hidden = true;
    historyBox.append(more, messages, pendingBox);
    const input = el("textarea", {
      placeholder: t.message,
      rows: 1,
      value: drafts.get(id) ?? "",
    });
    input.setAttribute("aria-label", t.message);
    const send = icon("send", null, "primary round");
    send.type = "submit";
    const form = el("form", { className: "composer" }, input, send);
    let rows = [],
      loaded = false,
      reading = 0,
      loading = false;
    const current = { id, pending, read, sync, problem };
    active = current;
    root.classList.add("opened");
    panel.replaceChildren(head, notice(), historyBox, down, problem, form);
    function nearEnd() {
      return (
        historyBox.scrollHeight -
          historyBox.scrollTop -
          historyBox.clientHeight <
        48
      );
    }
    function scrollEnd() {
      historyBox.scrollTop = historyBox.scrollHeight;
      down.hidden = true;
    }
    async function read() {
      if (active !== current || document.hidden || !nearEnd() || !rows.length)
        return;
      const seq = rows.at(-1).seq;
      if (reading >= seq) return;
      reading = seq;
      try {
        await request(path + "/read", { seq });
      } catch (e) {
        reading = 0;
        problem.textContent = errorText(e);
      }
    }
    historyBox.onscroll = () => {
      down.hidden = nearEnd();
      read();
    };
    function draw() {
      const nodes = [];
      let day;
      for (const msg of rows) {
        const stamp = date(msg.created_at);
        if (day !== stamp) {
          day = stamp;
          nodes.push(
            text("small", day === date(Date.now()) ? t.today : day, "day"),
          );
        }
        nodes.push(bubble(msg, user.id));
      }
      if (!rows.length) nodes.push(text("p", t.noMessages, "day"));
      messages.replaceChildren(...nodes);
      more.hidden = !rows.length || rows[0].seq === 1;
    }
    function pending() {
      pendingBox.replaceChildren(
        ...queue
          .list(id)
          .map((item) =>
            div(
              "bubble mine pending",
              text("span", item.body),
              text("small", item.busy ? t.waiting : t.failed),
              item.busy
                ? null
                : button(t.retry, () => queue.retry(item), "secondary"),
            ),
          ),
      );
    }
    async function sync(last) {
      if (active !== current) return;
      problem.textContent = "";
      if (loaded && last === rows.at(-1)?.seq) {
        read();
        return;
      }
      do {
        const cursor = rows.at(-1)?.seq;
        const data = await request(
          path + "/messages" + (cursor ? "?after=" + cursor : ""),
        );
        if (current !== active) return;
        const follow = !loaded || nearEnd();
        queue.confirm(data, user.id);
        rows = merge(rows, data);
        loaded = true;
        draw();
        pending();
        if (follow) scrollEnd();
        else down.hidden = false;
        if (!data.length || rows.at(-1).seq >= last) break;
      } while (active === current);
      read();
    }
    async function older() {
      if (loading || !rows.length) return;
      loading = true;
      more.disabled = true;
      try {
        const data = await request(path + "/messages?before=" + rows[0].seq);
        const previous = historyBox.scrollHeight,
          top = historyBox.scrollTop;
        rows = merge(rows, data);
        draw();
        historyBox.scrollTop = top + historyBox.scrollHeight - previous;
      } catch (e) {
        problem.textContent = errorText(e);
      } finally {
        loading = false;
        more.disabled = false;
      }
    }
    input.oninput = () => {
      drafts.set(id, input.value);
      input.rows = Math.min(5, input.value.split("\n").length);
    };
    input.onkeydown = (e) => {
      if (
        e.key === "Enter" &&
        !e.shiftKey &&
        !e.isComposing &&
        e.keyCode !== 229
      ) {
        e.preventDefault();
        form.requestSubmit();
      }
    };
    form.onsubmit = (e) => {
      e.preventDefault();
      if (!input.value.trim()) return;
      if ([...input.value].length > 4000) {
        problem.textContent = t.tooLong;
        return;
      }
      problem.textContent = "";
      queue.add(id, input.value);
      drafts.delete(id);
      input.value = "";
      input.rows = 1;
      scrollEnd();
      input.focus();
    };
    pending();
    drawList();
    refresh();
    if (matchMedia("(min-width: 761px)").matches) input.focus();
  }
  back();
  window.addEventListener("popstate", back);
  window.addEventListener("online", queue.resume);
  window.addEventListener("beforeunload", leave);
  document.addEventListener("visibilitychange", seen);
  stop = listen(
    refresh,
    (s) => (network.textContent = t[s] ?? ""),
    () => exit(t.again),
  );
  if (location.pathname.length > 1) {
    search.value = location.pathname.slice(1);
    searchBox.requestSubmit();
    history.replaceState(null, "", "/");
  }
  refresh();
}
async function boot() {
  if (location.pathname === "/owner") return owner();
  try {
    chat(await api("me"));
  } catch (e) {
    if (e.status === 401) auth();
    else card(text("p", errorText(e)), button(t.reload, boot, "primary"));
  }
}
window.addEventListener("pageshow", (e) => {
  if (e.persisted) location.reload();
});
boot();
