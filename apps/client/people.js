import { privacyControls } from "./presence.js";
import { parseCards, phoneBook } from "./phonebook.js";
import { t, errorText } from "./ru.js";
import { el, div, text, avatar, button, icon, copy } from "./ui.js";
import { makePortrait } from "./media.js";
import {
  strictMode,
  setStrictMode,
  validPortrait,
  readPortrait,
  protectPortrait,
} from "./vault.js";

// Never match a substring of a telephone number, email or third-party URL.
export function parseNames(raw) {
  const result = new Set();
  const card = /^BEGIN:VCARD\s*$/im.test(raw);
  for (const line of raw.split(/\r?\n/)) {
    let value = line.trim();
    if (card) {
      if (
        !/^(?:X-GYERT:|IMPP:gyert:|URL:https:\/\/gyert\.(?:ru|onrender\.com)\/)/i.test(
          value,
        )
      )
        continue;
      value = value.replace(/^(?:X-GYERT:|IMPP:gyert:|URL:)/i, "");
    }
    for (const token of card ? [value] : value.split(/[\s,;]+/)) {
      const match =
        /^(?:@?|https:\/\/gyert\.(?:ru|onrender\.com)\/(?:u\/)?)(dev|nik|[a-z][a-z0-9]{4,31})$/i.exec(
          token,
        );
      if (match) result.add(match[1].toLowerCase());
    }
  }
  return [...result];
}

export function createPeople({
  user,
  me,
  request,
  dialog,
  changed,
  openPeer,
  settings,
  trustChanged,
}) {
  let self = { ...user },
    book = new Map(),
    ready = false,
    loading = null,
    again = false,
    summary,
    toast,
    refreshView;
  const deviceKey = "notify:" + user.id;
  const mine = () => self;
  const find = (id, username) => book.get(id) || { id, username };
  const name = (p) => p.alias || p.nickname || "@" + p.username;
  function viewPhoto(p) {
    const src = p.ownPhoto || p.avatar;
    if (!src) return;
    const viewer = el("dialog", {
      className: "photo-viewer",
      ariaLabel: "Фото профиля " + name(p),
    });
    const close = () => viewer.close();
    const image = el("img", { src, alt: name(p) });
    const stage = div("photo-stage", image);
    const zoom = button("Увеличить", () => {
      const large = stage.classList.toggle("zoomed");
      zoom.textContent = large ? "Уместить" : "Увеличить";
      stage.scrollLeft = (stage.scrollWidth - stage.clientWidth) / 2;
      stage.scrollTop = (stage.scrollHeight - stage.clientHeight) / 2;
    });
    image.onclick = () => zoom.click();
    stage.onclick = (event) => {
      if (event.target === stage) close();
    };
    viewer.append(
      div("photo-bar", text("strong", name(p)), zoom, icon("close", close)),
      stage,
    );
    viewer.onclose = () => viewer.remove();
    document.body.append(viewer);
    viewer.showModal();
  }
  function portrait(p) {
    if (!p.ownPhoto && !p.avatar) return face(p);
    const open = button("", () => viewPhoto(p), "open-photo");
    open.setAttribute("aria-label", "Открыть фото профиля");
    open.append(face(p));
    return open;
  }
  function face(p) {
    const src = p.ownPhoto || p.avatar;
    return validPortrait(src)
      ? el("img", { src, alt: "", className: "avatar" })
      : avatar(p.alias || p.nickname || p.username);
  }
  function identity(p) {
    const info = text(
      "small",
      p.username === "nik"
        ? "Разработчик Gyert"
        : "Основатель и разработчик Gyert",
      "developer-info",
    );
    info.hidden = true;
    const badge = button(
      "",
      () => {
        info.hidden = !info.hidden;
        badge.setAttribute("aria-expanded", String(!info.hidden));
      },
      "developer-mark",
    );
    badge.setAttribute("aria-label", "О знаке Gyert");
    badge.setAttribute("aria-expanded", "false");
    badge.append(
      el("img", { src: "/mark.svg", alt: "", width: 24, height: 24 }),
    );
    const dev = ["dev", "nik"].includes(p.username);
    return div(
      "profile-heading",
      portrait(p),
      div(
        "profile-name",
        div("identity-line", text("strong", name(p)), dev ? badge : null),
        dev ? info : null,
        p.alias || p.nickname ? text("small", "@" + p.username) : null,
      ),
      p.bio ? text("p", p.bio) : null,
    );
  }
  async function refresh() {
    do {
      again = false;
      const [profile, rows] = await Promise.all([
        request("profile"),
        request("directory"),
      ]);
      const contacts = new Map();
      for (const p of rows) {
        if (p.private_avatar) {
          const old = book.get(p.id);
          try {
            const local =
              old?.private_avatar === p.private_avatar &&
              old.alias !== undefined
                ? { ownPhoto: old.ownPhoto, alias: old.alias }
                : await readPortrait(me, p.id, p.private_avatar, true);
            Object.assign(p, local);
          } catch {
            /* Ignore an invalid override, preserving the public avatar. */
          }
        }
        contacts.set(p.id, p);
      }
      self = profile;
      user.username = profile.username;
      book = contacts;
      ready = true;
      if (summary?.isConnected) {
        const expanded = summary.querySelector(".share-profile")?.open;
        summary.replaceChildren(...myHeader());
        if (expanded) summary.querySelector(".share-profile").open = true;
      }
      if (dialog.open) refreshView?.();
      changed();
    } while (again);
  }
  function load() {
    if (loading) again = true;
    else
      loading = refresh().finally(() => {
        loading = null;
      });
    return loading;
  }
  function action(label, fn, cls = "secondary") {
    return button(
      label,
      async (e) => {
        const node = e.currentTarget,
          problem = dialog.querySelector(".people-error");
        if (problem) problem.textContent = "";
        node.disabled = true;
        try {
          await fn(node);
        } catch (error) {
          if (problem)
            problem.textContent =
              error.status === 413 ? t.pictureQuota : errorText(error);
        } finally {
          node.disabled = false;
        }
      },
      cls,
    );
  }
  function view(title, back, ...children) {
    const problem = el("div", {
      role: "alert",
      className: "people-error error",
    });
    const heading = el("h2", { tabIndex: -1 }, title);
    refreshView = null;
    dialog.replaceChildren(
      div(
        "top people-top",
        back ? icon("back", () => back(), "icon", "Назад") : null,
        heading,
        icon("close", () => dialog.close()),
      ),
      ...children.filter((c) => c != null),
      problem,
    );
    if (!dialog.open) dialog.showModal();
    heading.focus({ preventScroll: true });
    dialog.scrollTop = 0;
    return problem;
  }
  function qrButton(p) {
    return action(
      "QR-код",
      async () => {
        const { default: qr } = await (import.meta.url.startsWith("file:")
          ? import("qrcode-generator")
          : import("./qr.mjs"));
        const link = "https://gyert.ru/" + p.username;
        const code = qr(0, "H");
        code.addData(link);
        code.make();
        const n = code.getModuleCount(),
          size = (n + 8) * 12;
        const canvas = el("canvas", {
          width: size,
          height: size,
          ariaLabel: link,
        });
        const ctx = canvas.getContext("2d");
        ctx.fillStyle = "#fff";
        ctx.fillRect(0, 0, size, size);
        ctx.fillStyle = "#080a10";
        for (let y = 0; y < n; y++)
          for (let x = 0; x < n; x++)
            if (code.isDark(y, x))
              ctx.fillRect((x + 4) * 12, (y + 4) * 12, 12, 12);
        // Keep a full four-module quiet zone. The central badge is part of the PNG.
        const logo = el("img", { src: "/mark.svg", alt: "" });
        try {
          await logo.decode();
          const center = size / 2;
          const radius = n >= 37 ? 48 : 36;
          ctx.save();
          ctx.translate(center, center);
          function disk(r, fill) {
            ctx.beginPath();
            ctx.arc(0, 0, r, 0, Math.PI * 2);
            ctx.fillStyle = fill;
            ctx.fill();
          }
          disk(radius + 7, "#fff");
          const ink = ctx.createLinearGradient(
            -radius,
            -radius,
            radius,
            radius,
          );
          ink.addColorStop(0, "#17598c");
          ink.addColorStop(0.55, "#08244d");
          ink.addColorStop(1, "#040e21");
          disk(radius, ink);
          const edge = radius * 0.89;
          ctx.drawImage(logo, -edge, -edge, edge * 2, edge * 2);
          ctx.restore();
        } catch {
          // Keep the original QR usable if the logo is unavailable.
        }
        const card = el("dialog", { className: "qr-screen" });
        const download = el(
          "a",
          {
            download: "Gyert-" + p.username + ".png",
            href: canvas.toDataURL(),
            className: "secondary",
          },
          "Сохранить PNG",
        );
        card.append(
          div(
            "top",
            icon("back", () => card.close()),
            text("h2", "QR-код профиля"),
          ),
          div("qr-card", canvas, text("strong", "@" + p.username)),
          text("small", link),
          copy(link, "Скопировать ссылку"),
          download,
        );
        if (navigator.share)
          card.append(
            button(
              "Поделиться",
              async () => {
                try {
                  await navigator.share({ title: "Gyert", url: link });
                } catch (e) {
                  if (e.name !== "AbortError")
                    card.append(text("small", "Скопируй ссылку вручную."));
                }
              },
              "primary",
            ),
          );
        card.onclose = () => card.remove();
        dialog.append(card);
        card.showModal();
      },
      "qr-open",
    );
  }
  function myHeader() {
    const links = div(
      "account-links",
      copy(location.origin + "/" + self.username, "Ссылка по @имени"),
    );
    if (self.number)
      links.append(
        copy(location.origin + "/id/" + self.number, "Вечная ссылка"),
      );
    return [
      identity(self),
      qrButton(self),
      el(
        "details",
        { className: "share-profile" },
        text("summary", "Ссылки на профиль"),
        links,
        text(
          "small",
          "Ссылка по @имени изменится вместе с юзернеймом. Вечная ссылка останется прежней.",
        ),
      ),
    ];
  }
  function changeUsername() {
    const previous = self.username;
    const input = el("input", {
      name: "username",
      value: previous,
      maxLength: 33,
      autocomplete: "off",
      autocapitalize: "none",
      spellcheck: false,
    });
    const password = el("input", {
      type: "password",
      autocomplete: "current-password",
      maxLength: 128,
    });
    const save = action(
      "Сменить юзернейм",
      async (btn) => {
        const next = input.value.trim().replace(/^@/, "").toLowerCase();
        if (!/^[a-z][a-z0-9]{4,31}$/.test(next)) {
          problem.textContent = t.badName;
          return;
        }
        if (next === previous) {
          problem.textContent = "Выбери другое имя.";
          return;
        }
        if (previous !== self.username) {
          problem.textContent =
            "Имя изменилось на другом устройстве. Открой настройки заново.";
          return;
        }
        try {
          await request("profile/username", {
            username: next,
            password: password.value,
          });
        } catch (error) {
          problem.textContent =
            {
              400: "Имя недоступно. Проверь написание.",
              403: "Проверь пароль аккаунта.",
              409: "Это имя уже занято. Выбери другое.",
            }[error.status] || errorText(error);
          return;
        } finally {
          password.value = "";
        }
        self.username = user.username = next;
        await load();
        if (btn.isConnected && dialog.open) settings();
      },
      "primary save-username",
    );
    const problem = view(
      "Юзернейм",
      settings,
      el(
        "label",
        {},
        "Уникальное имя для входа и поиска",
        input,
        text("small", "От 5 до 32 латинских букв и цифр. Начни с буквы."),
      ),
      text(
        "small",
        "После смены входи по новому имени. Прежнее имя и ссылку по нему сможет занять другой человек. Ник, вечная ссылка и чаты сохранятся.",
      ),
      el("label", {}, "Текущий пароль", password),
      save,
    );
    dialog.addEventListener(
      "close",
      () => {
        password.value = "";
      },
      { once: true },
    );
  }
  function dashboard() {
    summary = div("profile-summary", ...myHeader());
    const sections = [
      ["profile", t.myData, () => edit(), "edit-profile"],
      ["search", "Сменить юзернейм", changeUsername, "edit-username"],
      ["contacts", t.contacts, () => contacts(), "edit-contacts"],
      ["privacy", t.privacy, () => preferences(false), "edit-privacy"],
      [
        "notifications",
        t.notifications,
        () => preferences(true),
        "edit-notifications",
      ],
    ];
    return div(
      "people-menu",
      summary,
      ...sections
        .filter(
          (section) =>
            section[3] !== "edit-username" || self.username !== "dev",
        )
        .map(([key, label, fn, cls]) => {
          const btn = icon(
            key,
            async () => {
              if (!ready) {
                try {
                  await load();
                } catch (e) {
                  summary.textContent = errorText(e);
                  return;
                }
              }
              if (btn.isConnected && dialog.open) fn();
            },
            "people-link " + cls,
            label,
          );
          const value = cls === "edit-username" ? "@" + self.username : "";
          btn.append(text("span", label));
          if (value) btn.append(text("small", value, "people-value"));
          btn.append(el("span", { ariaHidden: "true" }, "›"));
          return btn;
        }),
    );
  }
  async function patch(previous, values) {
    const changes = Object.fromEntries(
      Object.entries(values).filter(([k, v]) => previous[k] !== v),
    );
    if (Object.keys(changes).length) {
      await request("profile", changes);
      await load();
    }
  }
  function nicknameSwitch(checked) {
    const input = el("input", {
      name: "public_nickname",
      type: "checkbox",
      role: "switch",
      checked,
    });
    return {
      input,
      node: el(
        "label",
        { className: "people-switch" },
        "Показывать ник всем в Gyert",
        input,
      ),
    };
  }
  function edit(peer, back = settings) {
    const p = peer || self,
      original = peer ? p.ownPhoto : p.avatar;
    let photo = original;
    const picture = div("portrait-preview", face(p));
    const picker = el("input", {
      type: "file",
      className: "photo-input",
      hidden: true,
      accept:
        "image/jpeg,image/png,image/webp,image/heic,image/heif,.heic,.heif",
    });
    const choose = button(t.choosePhoto, () => picker.click(), "secondary");
    const nickname = el("input", {
      name: "nickname",
      value: p.nickname || "",
      placeholder: "Как тебя называть?",
    });
    const alias = el("input", {
      name: "alias",
      value: p.alias || "",
      maxLength: 48,
      placeholder: p.nickname || "@" + p.username,
      autocomplete: "off",
    });
    const shareName = nicknameSwitch(
      Boolean(p.public_nickname) || (!p.nickname && p.visibility !== "nobody"),
    );
    const visibility = el(
      "select",
      { ariaLabel: t.visibleTo },
      ...["everyone", "contacts", "nobody"].map((v) =>
        el(
          "option",
          { value: v, selected: v === p.visibility },
          v === "contacts" ? "Мои контакты" : t[v],
        ),
      ),
    );
    const bio = el("textarea", {
      name: "bio",
      rows: 5,
      className: "profile-bio",
      value: p.bio || "",
    });
    const count = text("small", "", "bio-count");
    const length = (value) => [...value.normalize("NFC").trim()].length;
    const updateCount = () => {
      const n = length(bio.value);
      count.textContent =
        n > 160 ? "Сократи описание на " + (n - 160) + " симв." : n + " / 160";
      bio.setAttribute("aria-invalid", String(n > 160));
    };
    bio.oninput = updateCount;
    updateCount();
    function showIssue(message, input) {
      problem.textContent = message;
      if (input) input.focus({ preventScroll: true });
      problem.scrollIntoView({ block: "nearest" });
    }
    async function saveAccount(btn, withPhoto) {
      const about = bio.value.replace(/\r\n?/g, "\n").replaceAll("\t", " ");
      if (length(nickname.value) > 48)
        return showIssue("Сократи ник до 48 символов.", nickname);
      if (length(about) > 160)
        return showIssue("В описании можно оставить до 160 символов.", bio);
      if (/[\p{Cc}\p{Bidi_Control}]/u.test(nickname.value))
        return showIssue("Убери управляющие символы из ника.", nickname);
      if (/[\p{Cc}\p{Bidi_Control}]/u.test(about.replaceAll("\n", "")))
        return showIssue(
          "В описании есть скрытый управляющий символ. Вставь текст без форматирования.",
          bio,
        );
      save.disabled =
        textOnly.disabled =
        choose.disabled =
        remove.disabled =
          true;
      try {
        await patch(p, {
          ...(withPhoto ? { avatar: photo } : {}),
          nickname: nickname.value,
          public_nickname: shareName.input.checked,
          visibility: visibility.value,
          bio: about,
        });
        if (btn.isConnected && dialog.open) back();
      } catch (e) {
        if (!btn.isConnected || !dialog.open) return;
        if (e.field === "avatar" || (e.status === 413 && withPhoto)) {
          textOnly.hidden = false;
          showIssue(
            "Не удалось сохранить фото. Выбери другое или сохрани текст без замены фото.",
          );
        } else if (e.field === "bio")
          showIssue(
            "Проверь описание. Допустимо до 160 символов и обычные переносы строк.",
            bio,
          );
        else if (e.field === "nickname")
          showIssue(
            "Проверь ник. Допустимо до 48 символов без переноса строки.",
            nickname,
          );
        else if (e.status === 400) {
          textOnly.hidden = photo === original;
          showIssue("Изменения профиля не приняты. Текст остался в редакторе.");
        } else throw e;
      } finally {
        save.disabled =
          textOnly.disabled =
          choose.disabled =
          remove.disabled =
            false;
      }
    }
    const textOnly = action(
      "Сохранить без замены фото",
      (btn) => saveAccount(btn, false),
      "secondary save-text-only",
    );
    textOnly.hidden = true;
    const remove = button(
      peer ? t.removePrivate : t.removePhoto,
      () => {
        photo = null;
        preview();
      },
      "danger",
    );
    remove.hidden = !original;
    function preview() {
      textOnly.hidden = true;
      problem.textContent = "";
      picture.replaceChildren(
        face({
          ...p,
          ownPhoto: null,
          avatar: photo || (peer ? p.avatar : null),
        }),
      );
      remove.hidden = !photo;
    }
    const save = action(
      t.save,
      async (btn) => {
        if (peer) {
          const custom = alias.value
            .trim()
            .replace(/[\p{Cc}\p{Bidi_Control}]/gu, "");
          const private_avatar =
            photo || custom
              ? await protectPortrait(me, p.id, photo || null, custom)
              : null;
          await request("contacts", { peer_id: p.id, private_avatar });
          await load();
        } else return saveAccount(btn, true);
        if (btn.isConnected && dialog.open) back();
      },
      "primary save-profile",
    );
    const problem = view(
      peer ? "Изменить контакт" : t.myData,
      back,
      picture,
      picker,
      choose,
      remove,
      text("small", t.pictureHint),
      ...(peer
        ? [
            el(
              "label",
              {},
              "Имя в контактах",
              alias,
              text(
                "small",
                "Видно только тебе. Очисти поле, чтобы вернуть имя из профиля.",
              ),
            ),
            !p.contact
              ? text("small", "При сохранении собеседник добавится в контакты.")
              : null,
          ]
        : [
            el(
              "label",
              {},
              t.nickname,
              nickname,
              text(
                "small",
                "Это имя в чатах. Ник может совпадать с чужим. Для поиска и входа используй @" +
                  p.username +
                  ".",
              ),
            ),
            shareName.node,
            el("label", {}, t.visibleTo, visibility),
            el(
              "label",
              { className: "bio-editor" },
              div("bio-heading", text("span", t.bio), count),
              bio,
            ),
            p.username === "dev"
              ? button(
                  "Идея для описания",
                  () => {
                    if (
                      !bio.value.trim() ||
                      window.confirm("Заменить черновик описания?")
                    ) {
                      bio.value =
                        "Создаю Gyert. Люблю, когда расстояние между людьми — одно касание.";
                      updateCount();
                      bio.focus();
                    }
                  },
                  "secondary suggest-bio",
                )
              : null,
          ]),
      save,
      peer ? null : textOnly,
    );
    picker.onchange = async () => {
      const file = picker.files[0];
      if (!file) return;
      problem.textContent = "";
      picker.value = "";
      save.disabled = choose.disabled = remove.disabled = true;
      try {
        photo = await makePortrait(file);
        preview();
      } catch {
        showIssue(
          file.size > 12 * 1024 * 1024
            ? "Фото больше 12 МБ. Выбери файл поменьше."
            : t.pictureError,
        );
      } finally {
        save.disabled = choose.disabled = remove.disabled = false;
      }
    };
  }
  const deviceEnabled = () => {
    try {
      return (
        localStorage.getItem(deviceKey) === "yes" &&
        Notification.permission === "granted"
      );
    } catch {
      return false;
    }
  };
  function preferences(notify) {
    const strict = el("input", {
      type: "checkbox",
      role: "switch",
      disabled: true,
      className: "strict-mode",
    });
    if (!notify)
      strictMode(me)
        .then((value) => {
          strict.checked = value;
          strict.disabled = false;
        })
        .catch(() => {
          warning.textContent = "Не удалось проверить настройки устройства";
        });

    const p = self,
      inputs = [];
    const shareName = nicknameSwitch(Boolean(p.public_nickname));
    if (!notify)
      inputs.push({
        name: "public_nickname",
        get value() {
          return shareName.input.checked;
        },
      });
    function options(key, label, values) {
      const rail = div("audience");
      const field = el(
        "fieldset",
        { className: "preference" },
        text("legend", label),
        rail,
      );
      const entry = { name: key, value: p[key] };
      inputs.push(entry);
      for (const [value, caption] of values) {
        const radio = el("input", {
          type: "radio",
          name: key,
          value,
          checked: value === p[key],
        });
        radio.onchange = () => {
          if (radio.checked) entry.value = value;
        };
        rail.append(el("label", {}, radio, text("span", caption)));
      }
      return field;
    }
    const device = el("input", {
      type: "checkbox",
      checked: deviceEnabled(),
      role: "switch",
    });
    const warning = text("small", "", "error");
    device.onchange = async () => {
      warning.textContent = "";
      device.disabled = true;
      try {
        if (
          device.checked &&
          (await Notification.requestPermission()) !== "granted"
        )
          throw Error();
        localStorage.setItem(deviceKey, device.checked ? "yes" : "no");
      } catch {
        device.checked = deviceEnabled();
        warning.textContent = t.browserUnavailable;
      } finally {
        device.disabled = false;
      }
    };
    const audience = [
      ["everyone", t.everyone],
      ["contacts", t.onlyPeople],
    ];
    const fields = notify
      ? [
          options("notify", t.notifyFor, [
            ["all", t.everyone],
            ["contacts", t.onlyPeople],
            ["none", t.nobody],
          ]),
          "Notification" in window
            ? el(
                "label",
                { className: "people-switch" },
                t.deviceNotify,
                device,
              )
            : text("small", t.browserUnavailable),
          warning,
          text("small", t.notifyNote),
        ]
      : [
          shareName.node,
          options("visibility", t.visibleTo, [
            ...audience,
            ["nobody", t.nobody],
          ]),
          portraitAccess(),
          options("allow_messages", t.allowedFrom, audience),
          text("small", t.privacyNote),
          privacyControls(request),
          el(
            "label",
            { className: "people-switch" },
            "Отправлять только после сверки ключей",
            strict,
          ),
          text(
            "small",
            "На этом устройстве. Для личных сообщений и файлов. Сверка доступна по нажатию на имя в чате. На новом устройстве включи режим заново.",
          ),
          warning,
        ];
    view(
      notify ? t.notifications : t.privacy,
      settings,
      ...fields,
      action(
        t.save,
        async (btn) => {
          if (!notify && !strict.disabled) {
            await setStrictMode(me, strict.checked);
            trustChanged();
          }
          await patch(
            p,
            Object.fromEntries(
              inputs.map((input) => [input.name, input.value]),
            ),
          );
          if (btn.isConnected && dialog.open) settings();
        },
        "primary save-profile",
      ),
    );
  }
  function portraitAccess(person) {
    const node = div("portrait-access");
    async function read() {
      const rows = await request("profile/portraits");
      const targets = person ? [person] : rows;
      node.replaceChildren();
      for (const row of targets) {
        const viewer = row.viewer || row.id;
        const enabled = rows.some((x) => x.viewer === viewer);
        node.append(
          action(
            enabled
              ? "Отозвать доступ к фото · @" + row.username
              : "Показывать моё фото · @" + row.username,
            async () => {
              await request("profile/portraits", { viewer, enabled: !enabled });
              await read();
            },
            "secondary",
          ),
        );
      }
      if (targets.length)
        node.prepend(
          text(
            "small",
            "Исключения для режима «Мои контакты». Видно только фото, без описания. Правила блокировки сохраняются.",
          ),
        );
    }
    read().catch(() => {
      node.textContent = "Не удалось загрузить исключения для фото.";
    });
    return node;
  }
  function person(peer, verifyCallback) {
    const p = find(peer.id, peer.username);
    const again = () => person(peer, verifyCallback);
    const toggle = action(
      p.contact ? t.eraseContact : t.addContact,
      async (btn) => {
        if (p.contact) {
          if (!window.confirm(t.removePerson)) return;
          await request("contacts/" + p.id, {}, { method: "DELETE" });
        } else await request("contacts", { peer_id: p.id });
        await load();
        if (btn.isConnected && dialog.open) again();
      },
      p.contact ? "danger remove-contact" : "secondary add-contact",
    );
    view(
      verifyCallback ? "Настройки чата" : "Профиль",
      verifyCallback ? null : contacts,
      identity(p),
      qrButton(p),

      verifyCallback
        ? button(
            "Сверить ключи",
            () => {
              dialog.close();
              verifyCallback();
            },
            "secondary verify-key",
          )
        : action(
            t.goChat,
            async (btn) => {
              await openPeer(p);
              if (btn.isConnected) dialog.close();
            },
            "primary",
          ),
      toggle,
      self.visibility === "contacts" && !p.contact ? portraitAccess(p) : null,
      button(
        "Изменить контакт",
        () => edit(p, again),
        "secondary private-photo",
      ),
    );
  }
  function contacts(message = "") {
    const input = el("input", {
      type: "search",
      className: "contact-search",
      placeholder: "Поиск по нику или @имени",
      ariaLabel: t.contacts,
    });
    const list = div("people-list");
    const render = () => {
      const query = input.value.trim().toLowerCase();
      const matches = [...book.values()]
        .filter(
          (p) =>
            p.contact &&
            (name(p) + " " + (p.nickname || "") + " @" + p.username)
              .toLowerCase()
              .includes(query),
        )
        .sort((a, b) =>
          (a.alias || a.nickname || a.username).localeCompare(
            b.alias || b.nickname || b.username,
            t.locale,
            { sensitivity: "base" },
          ),
        );
      const nodes = [];
      let previous;
      for (const p of matches) {
        const initial =
          Array.from(
            (p.alias || p.nickname || p.username).trim(),
          )[0]?.toLocaleUpperCase(t.locale) || "#";
        const group = /^\p{Letter}$/u.test(initial) ? initial : "#";
        if (group !== previous) {
          nodes.push(text("h3", group, "people-letter"));
          previous = group;
        }
        const entry = button("", () => person(p), "people-entry");
        entry.append(
          face(p),
          div(
            "profile-name",
            text("strong", name(p)),
            p.alias || p.nickname ? text("small", "@" + p.username) : null,
          ),
          el("span", { ariaHidden: "true" }, "›"),
        );
        nodes.push(entry);
      }
      list.replaceChildren(...nodes);
      if (!matches.length)
        list.append(
          div(
            "people-empty",
            text(
              "strong",
              query ? "Никого не нашли" : "Здесь появятся контакты",
            ),
            text(
              "small",
              query ? "Попробуй другой ник или @имя." : t.emptyPeople,
            ),
          ),
        );
    };
    input.oninput = render;
    const problem = view(
      t.contacts,
      settings,
      input,
      button(t.addPeople, () => add(), "secondary import-names"),
      button(
        "Телефонная книга",
        () => phoneBook({ view, back: contacts, me, request }),
        "secondary phone-book",
      ),
      typeof message === "string" && message ? text("p", message) : null,
      list,
    );
    refreshView = () => {
      if (input.isConnected) render();
    };
    render();
    if (!ready)
      load()
        .then(render)
        .catch((e) => {
          problem.textContent = errorText(e);
        });
  }
  function add(initial = "") {
    const input = el("textarea", {
      rows: 5,
      value: initial,
      maxLength: 2048,
      placeholder: "@username",
    });
    const picker = el("input", {
      type: "file",
      hidden: true,
      accept: ".txt,.vcf,text/vcard,text/plain",
    });
    const problem = view(
      t.addPeople,
      contacts,
      text("small", t.importNames),
      el("label", {}, t.listNames, input),
      picker,
      button(t.importFile, () => picker.click(), "secondary"),
      text("small", t.privateImport),
      button(
        t.review,
        () => {
          const usernames = parseNames(input.value);
          if (!usernames.length || usernames.length > 30) {
            problem.textContent = t.missingNames;
            return;
          }
          view(
            t.review,
            () => add(input.value),
            text("p", usernames.map((u) => "@" + u).join(", ")),
            action(
              t.addPeople,
              async (btn) => {
                const { added } = await request("contacts/import", {
                  usernames,
                });
                await load();
                if (btn.isConnected && dialog.open)
                  contacts(t.added + " · " + added);
              },
              "primary confirm-import",
            ),
          );
        },
        "primary review-names",
      ),
    );
    picker.onchange = async () => {
      const file = picker.files[0];
      if (!file) return;
      picker.value = "";
      try {
        if (file.size > 1024 * 1024) throw Error();
        const raw = await file.text();
        if (!input.isConnected || !dialog.open) return;
        const names = parseNames(raw);
        if (!names.length) {
          const cards = parseCards(raw);
          if (cards.size) {
            phoneBook({ view, back: contacts, me, request, initial: cards });
            return;
          }
        }
        if (!names.length || names.length > 30) {
          problem.textContent = t.missingNames;
          return;
        }
        input.value = names.map((u) => "@" + u).join(" ");
        problem.textContent = "";
      } catch {
        problem.textContent = "Выбери текстовый файл до 1 МБ.";
      }
    };
  }
  function incoming(rows, previous, activeId) {
    if (!ready || self.notify === "none") return;
    const before = new Map(previous.map((p) => [p.id, Number(p.unread)]));
    const row = rows.find(
      (p) =>
        !p.blocked &&
        (p.id !== activeId || document.hidden) &&
        Number(p.unread) > (before.get(p.id) || 0) &&
        (self.notify === "all" || book.get(p.peer_id)?.contact),
    );
    if (!row) return;
    if (document.hidden && deviceEnabled()) {
      try {
        const notice = new Notification(t.title, {
          body: t.incoming,
          tag: "gyert",
        });
        notice.onclick = () => {
          window.focus();
          notice.close();
        };
      } catch {
        /* Some mobile browsers require a service worker. */
      }
    }
    toast?.remove();
    const note = button(
      t.incoming,
      async () => {
        try {
          await openPeer(find(row.peer_id, row.username));
          note.remove();
        } catch (e) {
          note.textContent = errorText(e);
        }
      },
      "people-toast",
    );
    note.setAttribute("aria-live", "polite");
    dialog.parentElement?.append(note);
    toast = note;
    setTimeout(() => note.remove(), 5000);
  }
  return {
    load,
    face,
    viewPhoto,
    name,
    find,
    mine,
    dashboard,
    identity,
    openPeer,
    contacts,
    person,
    incoming,
  };
}
