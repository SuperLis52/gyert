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
export function voiceButton(dialog, files, problem) {
  const mic = icon(
    "mic",
    async () => {
      if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
        problem.textContent = "Запись не поддерживается браузером";
        return;
      }
      const status = text("strong", "Разрешите доступ к микрофону");
      let recorder,
        stream,
        timer,
        keep = false;
      function stop() {
        clearInterval(timer);
        if (recorder?.state === "recording") recorder.stop();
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
        done.disabled = false;
        let elapsed = 0;
        status.textContent = "● Запись · 0 с";
        timer = setInterval(() => {
          status.textContent = "● Запись · " + ++elapsed + " с";
          if (elapsed >= 120) done.click();
        }, 1000);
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
