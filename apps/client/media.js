import { normalizePortrait } from "./portrait.js";
import { el, div, button, text, icon } from "./ui.js";
import {
  fileLimit,
  safeName,
  sealSavedFile,
  encryptFile,
  decryptFile,
} from "./vault.js";
import { t } from "./ru.js";

// Never embed arbitrary content, URLs, markup, SVG or PDF in a chat page.
export function mediaType(data) {
  const prefix = String.fromCharCode(...data.slice(0, 16));
  if (prefix.slice(4, 12) === "ftypM4A ") return "audio/mp4";
  if (data[0] === 255 && data[1] === 216 && data[2] === 255)
    return "image/jpeg";
  if (prefix.startsWith("\x89PNG\r\n\x1a\n")) return "image/png";
  if (prefix.startsWith("RIFF") && prefix.slice(8, 12) === "WEBP")
    return "image/webp";
  if (
    prefix.slice(4, 8) === "ftyp" &&
    /^(isom|avc1|mp4[12]|M4V |qt {2}|iso[2456]|iso8|iso9|cmfc|cmfv)/.test(
      prefix.slice(8),
    )
  )
    return "video/mp4";
  if (prefix.startsWith("\x1aE\xdf\xa3")) return "video/webm";
  if (
    prefix.startsWith("ID3") ||
    (data[0] === 255 && [251, 243, 242].includes(data[1]))
  )
    return "audio/mpeg";
  if (prefix.startsWith("OggS")) return "audio/ogg";
  if (prefix.startsWith("RIFF") && prefix.slice(8, 12) === "WAVE")
    return "audio/wav";
  return "";
}
const kindOf = async (file) =>
  mediaType(new Uint8Array(await file.slice(0, 16).arrayBuffer()));
export const sizeLabel = (n) =>
  n >= 1048576
    ? (n / 1048576).toLocaleString("ru-RU", { maximumFractionDigits: 2 }) +
      " МБ"
    : Math.ceil(n / 1024) + " КБ";

async function decodePortrait(file) {
  // Some browsers can decode a photo through <img> but not ImageBitmap.
  if (typeof createImageBitmap === "function") {
    try {
      return await createImageBitmap(file);
    } catch {
      /* Try the native image decoder. */
    }
  }
  const url = URL.createObjectURL(file);
  const image = el("img", { src: url });
  try {
    await image.decode();
    return image;
  } finally {
    URL.revokeObjectURL(url);
  }
}
export async function makePortrait(file, small = false) {
  if (!file.size || file.size > 12 * 1024 * 1024) throw Error("size");
  const head = new Uint8Array(await file.slice(0, 16).arrayBuffer());
  const heic = /^ftyp(?:heic|heix|hevc|hevx|mif1|msf1)/.test(
    String.fromCharCode(...head.slice(4)),
  );
  if (!heic && !mediaType(head).startsWith("image/")) throw Error("format");
  const image = await decodePortrait(file);
  try {
    const side = Math.min(image.width, image.height);
    if (!side || image.width * image.height > 50000000) throw Error();
    const canvas = el("canvas");
    const diameter = small ? 96 : 320;
    canvas.width = canvas.height = diameter;
    const context = canvas.getContext("2d", { alpha: false });
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, diameter, diameter);
    context.drawImage(
      image,
      (image.width - side) / 2,
      (image.height - side) / 2,
      side,
      side,
      0,
      0,
      diameter,
      diameter,
    );
    for (const quality of [0.84, 0.65, 0.46, 0.3]) {
      const jpeg = canvas.toDataURL("image/jpeg", quality);
      if (jpeg.length <= (small ? 7400 : 86500)) return normalizePortrait(jpeg);
    }
    throw Error();
  } finally {
    image.close?.();
  }
}
export async function uploadFile(me, to, item, request) {
  // Keep ciphertext and the original nonce for an identical network retry.
  if (!item.upload || item.attachment) return;
  const { file, shape, thumb } = item.upload;
  item.encrypted ??= await encryptFile(me, to, file);
  const result = await request("dialogs/" + item.chat + "/attachments", {
    client_message_id: item.client_message_id,
    body: item.encrypted.body,
  });
  item.attachment = {
    id: result.id,
    size: file.size,
    name: safeName(file.name),
    hash: item.encrypted.hash,
    shape,
    thumb,
  };
  item.encrypted = null;
}

function viewMedia(url, kind, shape, name) {
  if (!kind) return null;
  if (kind === "video/webm" && name === "Голосовое.webm") kind = "audio/webm";
  if (kind.startsWith("image/"))
    return el("img", { src: url, alt: name, className: "full-photo" });
  const video = kind.startsWith("video/");
  const player = el(video ? "video" : "audio", {
    controls: true,
    playsInline: true,
    preload: "metadata",
    src: url,
  });
  if (!video) return player;
  const toggle = button(
    "Воспроизвести",
    async () => {
      if (!player.paused) {
        player.pause();
        return;
      }
      try {
        await player.play();
      } catch {
        toggle.textContent = "Не удалось воспроизвести";
      }
    },
    "secondary video-play",
  );
  player.onplay = () => {
    toggle.textContent = "Пауза";
  };
  player.onpause = () => {
    toggle.textContent = "Воспроизвести";
  };
  return div("media-frame " + shape, player, toggle);
}
function installURL(holder, blob) {
  const url = URL.createObjectURL(blob);
  holder.addEventListener(
    "close",
    () => {
      for (const node of holder.querySelectorAll("video,audio"))
        if (node.src === url) {
          node.pause();
          node.removeAttribute("src");
          node.load();
        }
      URL.revokeObjectURL(url);
    },
    {
      once: true,
    },
  );
  return url;
}
export function attachPicker({ input, dialog, problem }) {
  const selection = div("attachment-selection");
  selection.hidden = true;
  const picker = el("input", {
    type: "file",
    hidden: true,
    className: "pick-file",
  });
  const attach = icon("clip", () => picker.click(), "attach", t.attach);
  let staged = null;
  function clear() {
    staged = null;
    selection.hidden = true;
    selection.replaceChildren();
  }
  async function choose(file, shape = "original") {
    if (!file || dialog.open) return;
    if (!file.size || file.size > fileLimit) {
      problem.textContent = t.fileSize;
      return;
    }
    problem.textContent = "";
    const preview = div("media-preview");
    const confirm = button(
      t.attachConfirm,
      () => {
        staged = { file, shape, thumb };
        selection.replaceChildren(
          thumb ? el("img", { src: thumb, alt: "" }) : null,
          div(
            "summary",
            text("strong", safeName(file.name)),
            text("small", sizeLabel(file.size)),
          ),
          icon("close", clear, "step", t.removeAttachment),
        );
        selection.hidden = false;
        dialog.close();
        input.focus();
      },
      "primary",
    );
    confirm.disabled = true;
    let thumb = null;
    const info = text("small", t.originalHint);
    dialog.replaceChildren(
      div(
        "top",
        text("h2", t.attach),
        icon("close", () => dialog.close()),
      ),
      preview,
      div(
        "file-caption",
        text("strong", safeName(file.name)),
        text("small", sizeLabel(file.size)),
      ),
      info,
      confirm,
    );
    dialog.showModal();
    try {
      const kind = await kindOf(file);
      if (!confirm.isConnected || !dialog.open) return;
      const view = viewMedia(installURL(dialog, file), kind, shape, file.name);
      if (view) preview.append(view);
      else preview.append(text("strong", t.document, "file-mark"));
      if (kind.startsWith("video/") && view.querySelector("video")) {
        const choices = el(
          "fieldset",
          { className: "shapes" },
          el("legend", {}, t.shape),
        );
        const name = text("small", t.shapes[shape]);
        for (const [value, title] of Object.entries(t.shapes)) {
          const radio = el("input", {
            type: "radio",
            name: "shape",
            value,
            ariaLabel: title,
            checked: value === shape,
          });
          radio.onchange = () => {
            if (!radio.checked) return;
            shape = value;
            name.textContent = title;
            view.className = "media-frame " + value;
          };
          choices.append(el("label", { title }, radio, div("sample " + value)));
        }
        preview.after(choices, name);
        info.textContent = t.maskHint;
      }
      if (kind.startsWith("image/"))
        thumb = await makePortrait(file, true).catch(() => null);
      confirm.disabled = false;
    } catch {
      info.textContent = t.fileError;
    }
  }
  picker.onchange = () => {
    const file = picker.files[0];
    picker.value = "";
    choose(file);
  };
  input.onpaste = (e) => {
    const file = e.clipboardData?.files?.[0];
    if (file) {
      e.preventDefault();
      choose(file);
    }
  };
  return { choose, picker, attach, selection, clear, get: () => staged };
}

export function fileCard(msg, me, peer, request, dialog, saved = false) {
  const file = msg.attachment;
  const open = button(
    "",
    async () => {
      if (dialog.open) return;
      const state = text("small", t.fileChecking);
      dialog.replaceChildren(
        div(
          "top",
          text("h2", t.attachment),
          icon("close", () => dialog.close()),
        ),
        div(
          "file-caption",
          text("strong", file.name),
          text("small", sizeLabel(file.size)),
        ),
        state,
      );
      dialog.showModal();
      try {
        const { body } = await request(
          saved
            ? "saved/" + file.id + "/file"
            : "dialogs/" + peer.chat + "/attachments/" + file.id,
        );
        const bytes = await decryptFile(me, peer, msg, body);
        if (!state.isConnected || !dialog.open) return;
        const kind = mediaType(bytes);
        if (kind) {
          const url = installURL(dialog, new Blob([bytes], { type: kind }));
          state.before(viewMedia(url, kind, file.shape, file.name));
        }
        state.textContent = t.downloadHint;
        if (!saved && !msg.expires_at) {
          const save = button(
            "В избранное",
            async () => {
              save.disabled = true;
              try {
                const item = await sealSavedFile(
                  me,
                  crypto.randomUUID(),
                  new File([bytes], file.name),
                  peer.chat,
                  file.shape,
                );
                await request("saved", item);
                save.textContent = "Сохранено в Избранном";
              } catch (e) {
                save.textContent =
                  e.status === 413
                    ? "Место закончилось"
                    : "Повторить сохранение";
                save.disabled = false;
              }
            },
            "secondary save-attachment",
          );
          dialog.append(save);
        }
        dialog.append(
          button(
            t.saveFile,
            () => {
              const url = URL.createObjectURL(
                new Blob([bytes], { type: "application/octet-stream" }),
              );
              el("a", {
                href: url,
                download: file.name,
                rel: "noopener",
              }).click();
              setTimeout(() => URL.revokeObjectURL(url), 30000);
            },
            "primary save-file",
          ),
        );
      } catch (e) {
        state.textContent = e.status === 404 ? t.fileMissing : t.fileError;
      }
    },
    "file-card",
  );
  open.append(
    file.thumb
      ? el("img", { src: file.thumb, alt: "" })
      : text("strong", t.document, "file-mark"),
    div(
      "file-caption",
      text("strong", file.name),
      text("small", sizeLabel(file.size) + " · " + t.openFile),
    ),
  );
  if (file.shape === "circle" && /^Кружок\.(mp4|webm|mov)$/i.test(file.name))
    return clip(msg, me, peer, request, open, saved);
  return open;
}

// A detached message must never retain decrypted media or continue playing.
globalThis.customElements?.define(
  "gyert-clip",
  class extends HTMLElement {
    connectedCallback() {
      this.activate?.();
    }
    disconnectedCallback() {
      this.dispose?.();
    }
  },
);
function clip(msg, me, peer, request, open, saved) {
  const host = el("gyert-clip");
  const video = el("video", {
    muted: true,
    loop: true,
    playsInline: true,
    preload: "metadata",
  });
  video.defaultMuted = true;
  const label = text("span", "▶", "clip-state");
  const ring = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  ring.setAttribute("viewBox", "0 0 100 100");
  const circle = document.createElementNS(ring.namespaceURI, "circle");
  for (const [k, v] of Object.entries({
    cx: 50,
    cy: 50,
    r: 48,
    pathLength: 100,
    "stroke-dasharray": 100,
    "stroke-dashoffset": 100,
  }))
    circle.setAttribute(k, v);
  ring.append(circle);
  let url,
    busy = null,
    visible = false,
    expanded = false;
  function reset() {
    expanded = false;
    host.classList.remove("listening");
    video.muted = true;
    video.loop = true;
    video.pause();
    label.textContent = "▶";
  }
  const play = button(
    "",
    async () => {
      if (!url) {
        await load();
        if (!url) return;
      }
      if (expanded && !video.paused) {
        video.pause();
        return;
      }
      for (const other of document.querySelectorAll("gyert-clip.listening"))
        if (other !== host) other.reset();
      if (!expanded) {
        video.currentTime = 0;
        expanded = true;
        host.classList.add("listening");
      }
      video.loop = false;
      video.muted = false;
      await video.play().catch(() => {
        label.textContent = "▶";
      });
    },
    "clip-play",
  );
  play.setAttribute("aria-label", "Воспроизвести кружок");
  play.append(video, ring, label);
  video.ontimeupdate = () => {
    if (Number.isFinite(video.duration) && video.duration > 0)
      circle.setAttribute(
        "stroke-dashoffset",
        String(100 - (100 * video.currentTime) / video.duration),
      );
  };
  video.onplaying = () => {
    label.textContent = video.muted ? "Без звука" : "Ⅱ";
  };
  video.onpause = () => {
    label.textContent = "▶";
  };
  video.onended = reset;
  function fallback() {
    reset();
    if (url) URL.revokeObjectURL(url);
    url = null;
    video.removeAttribute("src");
    play.onclick = () => open.click();
    play.setAttribute("aria-label", "Открыть видеосообщение");
    label.textContent = "Открыть видео";
  }
  video.onerror = () => {
    if (url) fallback();
  };
  function load() {
    if (url) return;
    return (busy ??= fetchClip());
  }
  async function fetchClip() {
    label.textContent = "…";
    try {
      const { body } = await request(
        saved
          ? "saved/" + msg.attachment.id + "/file"
          : "dialogs/" + peer.chat + "/attachments/" + msg.attachment.id,
      );
      if (!host.isConnected) return;
      const bytes = await decryptFile(me, peer, msg, body);
      if (!host.isConnected) return;
      const type = mediaType(bytes);
      if (!type.startsWith("video/") || !video.canPlayType(type))
        return fallback();
      url = URL.createObjectURL(new Blob([bytes], { type }));
      video.src = url;
      play.setAttribute("aria-label", "Воспроизвести кружок");
      label.textContent = "▶";
    } catch {
      if (host.isConnected) {
        label.textContent = "Повторить";
        play.setAttribute("aria-label", "Загрузить кружок ещё раз");
      }
    } finally {
      busy = null;
    }
  }
  const auto =
    !navigator.connection?.saveData &&
    !matchMedia("(prefers-reduced-motion: reduce)").matches;
  const observer = new IntersectionObserver(
    async ([entry]) => {
      visible = entry.isIntersecting && entry.intersectionRatio >= 0.45;
      if (!visible) {
        reset();
        return;
      }
      if (!auto || expanded || msg.attachment.size > 1500000) return;
      await load();
      if (url && visible && !expanded && host.isConnected)
        video.play().catch(() => {});
    },
    { threshold: [0, 0.45] },
  );
  host.activate = () => observer.observe(host);
  host.reset = reset;
  host.dispose = () => {
    observer.disconnect();
    reset();
    if (url) URL.revokeObjectURL(url);
    url = null;
    video.removeAttribute("src");
    video.load();
  };
  host.append(play);
  return host;
}
