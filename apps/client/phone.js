import { button, el, div, text, icon } from "./ui.js";
let promptEvent;
window.addEventListener("beforeinstallprompt", (event) => {
  event.preventDefault();
  promptEvent = event;
});
if (navigator.serviceWorker && window.isSecureContext)
  navigator.serviceWorker.register("/sw.js").catch(() => {});
export function installPanel() {
  if (matchMedia("(display-mode: standalone)").matches || navigator.standalone)
    return null;
  const info = text(
    "small",
    "На iPhone в Safari нажмите «Поделиться» → «На экран Домой». На Android в меню браузера выберите «Установить приложение» или «Добавить на главный экран». Для работы нужна сеть.",
  );
  return el(
    "details",
    { className: "account-group" },
    text("summary", "Gyert на телефоне"),
    info,
    promptEvent
      ? button(
          "Установить",
          async (e) => {
            const event = promptEvent;
            if (!event) return;
            promptEvent = null;
            e.currentTarget.hidden = true;
            try {
              await event.prompt();
              await event.userChoice;
            } catch {
              info.hidden = false;
            }
          },
          "primary",
        )
      : null,
  );
}
function recordingClock(status) {
  let from = 0,
    total = 0;
  const toggle = button("Пауза", () => {}, "secondary pause-record");
  toggle.hidden = true;
  return {
    toggle,
    start(recorder, done, seconds) {
      from = performance.now();
      toggle.hidden = !(recorder.pause && recorder.resume);
      const tick = () => {
        if (recorder.state === "inactive") return;
        const paused = recorder.state === "paused";
        const elapsed = Math.floor(
          (total + (paused ? 0 : performance.now() - from)) / 1000,
        );
        done.disabled = elapsed < 1;
        status.textContent =
          (paused ? "Пауза · " : "● Запись · ") + elapsed + " с";
        if (elapsed >= seconds) done.click();
      };
      toggle.onclick = () => {
        if (recorder.state === "recording") {
          recorder.pause();
          total += performance.now() - from;
          toggle.textContent = "Продолжить";
        } else if (recorder.state === "paused") {
          recorder.resume();
          from = performance.now();
          toggle.textContent = "Пауза";
        }
        tick();
      };
      tick();
      return setInterval(tick, 250);
    },
  };
}
export function voiceButton(dialog, files, problem) {
  const mic = icon(
    "mic",
    async () => {
      if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
        problem.textContent = "Запись не поддерживается браузером";
        return;
      }
      const status = text("strong", "Разрешите доступ к микрофону");
      const watch = recordingClock(status);
      let recorder,
        stream,
        timer,
        keep = false;
      function stop() {
        clearInterval(timer);
        watch.toggle.hidden = true;
        if (recorder && recorder.state !== "inactive") recorder.stop();
        stream?.getTracks().forEach((t) => t.stop());
        window.removeEventListener("pagehide", stop);
      }
      const done = button(
        "Прослушать",
        () => {
          keep = true;
          stop();
        },
        "primary",
      );
      done.disabled = true;
      dialog.replaceChildren(
        div(
          "top",
          text("h2", "Голосовое сообщение"),
          icon("close", () => dialog.close()),
        ),
        status,
        text("small", "До 2 минут. Перед отправкой можно прослушать запись."),
        watch.toggle,
        done,
        button("Отменить", () => dialog.close(), "secondary"),
      );
      dialog.showModal();
      dialog.addEventListener("close", stop, { once: true });
      window.addEventListener("pagehide", stop);
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        if (!status.isConnected || !dialog.open) {
          stop();
          return;
        }
        recorder = new MediaRecorder(stream, { audioBitsPerSecond: 64000 });
        const chunks = [];
        recorder.ondataavailable = (e) => chunks.push(e.data);
        recorder.onstop = () => {
          stop();
          if (!keep || !status.isConnected || !dialog.open) return;
          const type = chunks[0]?.type || recorder.mimeType;
          const file = new File(
            chunks,
            "Голосовое." +
              (type.includes("mp4")
                ? "m4a"
                : type.includes("ogg")
                  ? "ogg"
                  : "webm"),
            { type },
          );
          dialog.close();
          dialog.addEventListener(
            "close",
            () => {
              if (mic.isConnected) files.choose(file);
            },
            { once: true },
          );
        };
        recorder.start();
        timer = watch.start(recorder, done, 120);
      } catch {
        stop();
        status.textContent =
          "Микрофон недоступен. Проверьте разрешения браузера.";
      }
    },
    "attach voice",
    "Голосовое сообщение",
  );
  return mic;
}

export function circleButton(dialog, files, sendClip) {
  const camera = icon("camera", open, "attach video-note", "Записать кружок");
  async function open() {
    const preview = el("video", {
      className: "note-preview",
      playsInline: true,
      muted: true,
      autoplay: true,
    });
    const status = text("strong", "Разрешите камеру и микрофон");
    const watch = recordingClock(status);
    const native = el("input", {
      type: "file",
      accept: "video/*",
      hidden: true,
    });
    native.setAttribute("capture", "user");
    const fallback = button(
      "Открыть камеру телефона",
      () => native.click(),
      "secondary",
    );
    fallback.hidden = true;
    let stream,
      recorder,
      timer,
      keep = false,
      cancelled = false;
    const chunks = [];
    function stop() {
      clearInterval(timer);
      watch.toggle.hidden = true;
      if (recorder && recorder.state !== "inactive") recorder.stop();
      stream?.getTracks().forEach((t) => t.stop());
      preview.srcObject = null;
    }
    function cancel() {
      cancelled = true;
      stop();
      window.removeEventListener("pagehide", cancel);
    }
    function choose(file, direct = false) {
      if (cancelled || !dialog.open || !status.isConnected) return;
      dialog.addEventListener(
        "close",
        () => {
          if (!camera.isConnected) return;
          const type = file.type.split(";")[0].toLowerCase();
          const ext = {
            "video/mp4": "mp4",
            "video/webm": "webm",
            "video/quicktime": "mov",
          }[type];
          const clip = ext ? new File([file], "Кружок." + ext, { type }) : file;
          if (!direct || !ext || !sendClip(clip)) files.choose(clip, "circle");
        },
        { once: true },
      );
      dialog.close();
    }
    native.onchange = () => {
      if (native.files[0]) choose(native.files[0]);
    };
    function fail(message) {
      keep = false;
      stop();
      preview.hidden = true;
      done.hidden = true;
      fallback.hidden = false;
      status.textContent = message;
    }
    let direct = false;
    const done = button(
      "Отправить кружок",
      (event) => {
        direct = event.isTrusted;
        keep = true;
        done.disabled = true;
        stop();
      },
      "primary",
    );
    done.disabled = true;
    dialog.replaceChildren(
      div(
        "top",
        text("h2", "Видеосообщение"),
        icon("close", () => dialog.close()),
      ),
      preview,
      status,
      text(
        "small",
        "До 45 секунд и 5 МБ. Круг меняет только вид сообщения. Получатель сможет открыть весь кадр.",
      ),
      watch.toggle,
      done,
      native,
      fallback,
      button("Отменить", () => dialog.close(), "secondary"),
    );
    dialog.showModal();
    dialog.addEventListener("close", cancel, { once: true });
    window.addEventListener("pagehide", cancel);
    try {
      if (!window.MediaRecorder || !navigator.mediaDevices?.getUserMedia) {
        fail("Используйте камеру телефона или прикрепите готовое видео.");
        return;
      }
      stream = await navigator.mediaDevices.getUserMedia({
        audio: true,
        video: {
          facingMode: { ideal: "user" },
          width: { ideal: 480 },
          height: { ideal: 480 },
          frameRate: { ideal: 24 },
        },
      });
      if (cancelled || !status.isConnected || !dialog.open) {
        stop();
        return;
      }
      preview.srcObject = stream;
      await preview.play();
      if (cancelled || !dialog.open || !status.isConnected) {
        stop();
        return;
      }
      const mimeType = [
        "video/mp4",
        "video/webm;codecs=vp8,opus",
        "video/webm",
      ].find((t) => MediaRecorder.isTypeSupported?.(t));
      recorder = new MediaRecorder(stream, {
        ...(mimeType ? { mimeType } : {}),
        videoBitsPerSecond: 640000,
        audioBitsPerSecond: 48000,
      });
      let bytes = 0;
      recorder.ondataavailable = ({ data }) => {
        if (!data.size) return;
        chunks.push(data);
        bytes += data.size;
        if (bytes >= 4500000 && recorder.state === "recording") done.click();
      };
      recorder.onerror = () =>
        fail("Ошибка записи. Попробуйте камеру телефона.");
      recorder.onstop = () => {
        stop();
        if (cancelled) return;
        if (!keep || !bytes || bytes > 5 * 1024 * 1024) {
          fail(
            bytes > 5 * 1024 * 1024
              ? "Запись больше 5 МБ. Запишите короче."
              : "Запись прервалась. Попробуйте ещё раз.",
          );
          return;
        }
        const type = (chunks[0].type || recorder.mimeType).split(";")[0];
        choose(
          new File(
            chunks,
            "Кружок." + (type === "video/mp4" ? "mp4" : "webm"),
            { type },
          ),
          direct,
        );
      };
      recorder.start(1000);
      timer = watch.start(recorder, done, 45);
    } catch (e) {
      fail(
        e.name === "NotAllowedError"
          ? "Разрешите камеру и микрофон в настройках сайта."
          : "Камера недоступна. Закройте другие приложения с камерой или запишите видео на телефоне.",
      );
    }
  }
  return camera;
}
