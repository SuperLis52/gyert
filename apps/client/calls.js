import { prepareAudio, relayMedia } from "./bridge.js";
import { button, div, el, text } from "./ui.js";
import { contact, requireTrust } from "./vault.js";
const pgp = await (import.meta.url.startsWith("file:")
  ? import("openpgp")
  : import("./openpgp.mjs"));
const notice =
  "Оставьте Gyert открытым. При прямой связи собеседник и STUN Google могут узнать ваш IP. Если прямой связи нет, зашифрованные данные могут пройти через TURN или сервер Gyert.";

export async function packCall(me, to, id, description, video, mediaKey) {
  const text = JSON.stringify([
    "gyert-call-v1",
    to.chat,
    me.id,
    to.peer,
    id,
    description.type,
    Date.now(),
    video,
    description.sdp,
    ...(mediaKey ? [mediaKey] : []),
  ]);
  return pgp.encrypt({
    message: await pgp.createMessage({ text }),
    signingKeys: me.secret,
    encryptionKeys: [me.pub, to.pub],
  });
}
export async function unpackCall(me, to, event) {
  const { data, signatures } = await pgp.decrypt({
    message: await pgp.readMessage({ armoredMessage: event.body }),
    verificationKeys: to.pub,
    decryptionKeys: me.secret,
    expectSigned: true,
    config: { maxDecompressedMessageSize: 32768 },
  });
  if (signatures.length !== 1) throw Error();
  await signatures[0].verified;
  const [tag, chat, sender, recipient, id, type, at, video, sdp, mediaKey] =
    JSON.parse(data);
  if (
    tag !== "gyert-call-v1" ||
    (mediaKey !== undefined &&
      (typeof mediaKey !== "string" ||
        !/^([A-Za-z0-9+/]{43})=$/.test(mediaKey))) ||
    chat !== to.chat ||
    sender !== to.peer ||
    recipient !== me.id ||
    id !== event.id ||
    type !== event.action ||
    !Number.isSafeInteger(at) ||
    Math.abs(Date.now() - at) > 120000 ||
    typeof video !== "boolean" ||
    typeof sdp !== "string" ||
    /^m=application/m.test(sdp) ||
    (!video && /^m=video/m.test(sdp))
  )
    throw Error();
  return {
    video,
    ...(mediaKey ? { mediaKey } : {}),
    description: { type, sdp },
  };
}

function dialButton(video, fn) {
  const b = button("", fn, video ? "call-video" : "call-audio");
  b.title = video ? "Видеозвонок" : "Аудиозвонок";
  b.setAttribute("aria-label", b.title);
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  const path = document.createElementNS(svg.namespaceURI, "path");
  path.setAttribute(
    "d",
    video
      ? "M5 5h9a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a3 3 0 0 1-3-3V8a3 3 0 0 1 3-3Zm11 5 6-4v12l-6-4"
      : "M8 3H4Q2 3 3 8c2 7 6 11 13 13q5 1 5-1v-5l-5-2-2 3q-5-2-6-6l3-2Z",
  );
  svg.append(path);
  b.append(svg);
  return b;
}
const release = (stream) =>
  stream?.getTracks().forEach((track) => track.stop());
const statusFor = (e) =>
  e.message === "unverified" || e.message === "changed"
    ? "Сначала сверьте ключи в настройках чата."
    : e.status === 409
      ? "Линия занята."
      : e.status === 403
        ? "Звонок запрещён настройками приватности."
        : e.name === "NotAllowedError"
          ? "Разрешите доступ в настройках браузера."
          : e.name === "NotFoundError"
            ? "Устройство не найдено. Проверьте микрофон и камеру."
            : "Не удалось установить соединение.";
export function createCalls({ me, root, request, label, face }) {
  let current,
    stopped = false;
  const device = crypto.randomUUID();
  const recent = [];
  function history(row, dialog) {
    const records = recent.filter((entry) => entry.chat === row.id);
    if (!records.length) return el("span", { hidden: true });
    const details = el(
      "details",
      { className: "account-group recent-calls" },
      text("summary", "Звонки на этой вкладке · " + records.length),
    );
    for (const entry of records) {
      const date = new Date(entry.at).toLocaleTimeString("ru-RU", {
        hour: "2-digit",
        minute: "2-digit",
      });
      const kind = entry.video ? "Видео" : "Аудио";
      const again = button(
        "Перезвонить",
        () => {
          dialog.close();
          outgoing(row, entry.video);
        },
        "call-again",
      );
      details.append(
        div(
          "recent-call",
          div(
            "",
            text("strong", entry.status),
            text(
              "small",
              kind +
                " · " +
                date +
                (entry.duration ? " · " + entry.duration : ""),
            ),
          ),
          again,
        ),
      );
    }
    details.append(
      button(
        "Очистить список",
        () => {
          for (let i = recent.length - 1; i >= 0; i--)
            if (recent[i].chat === row.id) recent.splice(i, 1);
          details.remove();
        },
        "secondary",
      ),
    );
    return details;
  }
  const send = (c, action, body) =>
    request("dialogs/" + c.chat + "/call", { id: c.id, action, body, device });
  const live = (c) => !stopped && current === c;
  function finish(c, reason, notify = true) {
    if (current !== c) return;
    current = null;
    if (!stopped && c.displayed && (c.incoming || c.routed) && !c.otherDevice) {
      const seconds = c.since ? Math.floor((Date.now() - c.since) / 1000) : 0;
      const duration = c.since
        ? Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0")
        : "";
      const status = c.since
        ? c.incoming
          ? "Входящий"
          : "Исходящий"
        : c.accepted
          ? "Не удалось связаться"
          : c.incoming
            ? c.declined
              ? "Отклонённый"
              : "Пропущенный"
            : "Без ответа";
      recent.unshift({
        chat: c.chat,
        at: c.at,
        video: c.video,
        status,
        duration,
      });
      if (recent.length > 50) recent.pop();
    }
    clearTimeout(c.recoverTimer);
    clearTimeout(c.timeout);
    clearInterval(c.ping);
    clearInterval(c.clock);
    clearTimeout(c.fallback);
    c.stopBridge?.();
    c.audio?.close().catch(() => {});
    c.local && (c.local.srcObject = null);
    c.remote && (c.remote.srcObject = null);
    release(c.stream);
    c.pc?.close();
    c.box.close();
    c.box.remove();
    if (notify && c.routed) send(c, "end").catch(() => {});
    if (reason && !stopped) {
      const msg = button(reason, () => msg.remove(), "call-toast");
      msg.setAttribute("role", "status");
      root.append(msg);
      setTimeout(() => msg.remove(), 5500);
    }
  }
  const leave = () => {
    if (current) finish(current);
  };
  window.addEventListener("pagehide", leave);

  function make(id, chat, peer, name, incoming) {
    const box = el("dialog", { className: "call-sheet" });
    const status = text("p", "Подготовка…", "call-state");
    const c = { id, chat, peer, name, incoming, box, status, routed: incoming };
    current = c;
    root.append(box);
    box.oncancel = (e) => {
      e.preventDefault();
      finish(c);
    };
    c.timeout = setTimeout(
      () => finish(c, "Нет ответа"),
      incoming ? 40000 : 60000,
    );
    return c;
  }
  function capable() {
    return (
      typeof RTCPeerConnection !== "undefined" &&
      !!navigator.mediaDevices?.getUserMedia
    );
  }
  async function prepare(c, start) {
    start.disabled = true;
    if (!capable()) {
      c.status.textContent =
        "Откройте Gyert в Safari или Chrome через HTTPS. Этот браузер не поддерживает звонки.";
      return;
    }
    try {
      if (!c.key) c.key = await contact(me, c.chat, request, c.peer);
      await requireTrust(me, c.key);
      if (!live(c)) return;
      c.status.textContent = "";
      start.disabled = false;
    } catch (error) {
      c.status.textContent = statusFor(error);
    }
  }
  function prompt(c) {
    c.displayed = true;
    c.at = Date.now();
    const title = c.video ? "Видеозвонок" : "Аудиозвонок";
    const start = button(
      c.incoming ? "Принять" : "Позвонить",
      () => startCall(c),
      c.incoming ? "primary call-accept" : "primary call-start",
    );
    const cancel = button(
      c.incoming ? "Отклонить" : "Отмена",
      () => {
        c.declined = true;
        finish(c);
      },
      c.incoming ? "secondary call-reject" : "secondary call-end",
    );
    c.box.replaceChildren(
      text("small", c.incoming ? "Входящий звонок" : "Gyert"),
      text("h2", title),
      face(c.peer, c.name),
      text("strong", label(c.peer, c.name)),
      text("small", notice),
      text(
        "small",
        c.video
          ? "Будут включены камера и микрофон."
          : "Будет включён микрофон.",
      ),
      c.status,
      div("call-actions", cancel, start),
    );
    c.box.showModal();
    prepare(c, start);
  }
  function outgoing(row, video) {
    if (stopped || current) return;
    const c = make(
      crypto.randomUUID(),
      row.id,
      row.peer_id,
      row.username,
      false,
    );
    c.video = video;
    prompt(c);
  }
  function controls(c) {
    c.status.textContent = "Доступ к устройствам…";
    const end = button("Завершить", () => finish(c), "call-end");
    c.remote = el(c.video ? "video" : "audio", {
      autoplay: true,
      playsInline: true,
      className: "call-remote",
    });
    c.local = el("video", {
      muted: true,
      autoplay: true,
      playsInline: true,
      hidden: !c.video,
      className: "call-local",
    });
    c.remote.setAttribute("playsinline", "");
    c.local.setAttribute("playsinline", "");
    c.local.defaultMuted = true;
    c.detail = text("small", "", "call-detail");
    const play = (c.play = button(
      "Включить звук",
      () =>
        c.bridged
          ? c.audio.resume().catch(() => {})
          : c.remote.play().catch(() => {}),
      "secondary",
    ));
    play.hidden = true;
    c.remote.onplaying = () => {
      play.hidden = true;
    };
    c.remote.onpause = () => {
      if (live(c) && !c.bridged) play.hidden = false;
    };
    c.remote.onloadedmetadata = () =>
      c.remote.play().catch(() => {
        play.hidden = false;
      });
    c.backup = button(
      "Нет связи? Перейти через Gyert",
      () => fallback(c),
      "call-backup",
    );
    c.backup.hidden = true;
    const flip = button(
      "Сменить камеру",
      async () => {
        const old = c.stream?.getVideoTracks()[0];
        if (!old || !old.enabled) return;
        flip.disabled = true;
        const back = old.getSettings().facingMode !== "environment";
        let next;
        try {
          const stream = await navigator.mediaDevices.getUserMedia({
            video: {
              facingMode: { exact: back ? "environment" : "user" },
              width: { ideal: 640 },
              height: { ideal: 480 },
            },
          });
          next = stream.getVideoTracks()[0];
          if (!live(c)) return release(stream);
          const sender = c.pc.getSenders().find((s) => s.track === old);
          if (!c.bridged) await sender.replaceTrack(next);
          if (!live(c)) return release(stream);
          next.enabled = old.enabled;
          next.onended = old.onended;
          c.stream.removeTrack(old);
          old.stop();
          c.stream.addTrack(next);
          c.local.srcObject = c.stream;
          c.local.style.transform = back ? "none" : "scaleX(-1)";
          c.local.play().catch(() => {});
        } catch {
          next?.stop();
          flip.textContent = "Другая камера недоступна";
        } finally {
          flip.disabled = false;
        }
      },
      "call-flip",
    );
    const toggle = (kind, title) => {
      const btn = button(
        title,
        () => {
          const track = c.stream?.getTracks().find((t) => t.kind === kind);
          if (!track) return;
          track.enabled = !track.enabled;
          if (kind === "video") flip.disabled = !track.enabled;
          btn.setAttribute("aria-pressed", String(track.enabled));
          btn.textContent = title + (track.enabled ? "" : " выкл.");
        },
        kind === "audio" ? "call-mute" : "call-camera",
      );
      btn.setAttribute("aria-pressed", "true");
      return btn;
    };
    c.box.replaceChildren(
      ...(c.video ? [] : [face(c.peer, c.name)]),
      text("strong", label(c.peer, c.name)),
      c.status,
      c.detail,
      div("call-stage", c.remote, c.local),
      play,
      div(
        "call-actions",
        toggle("audio", "Микрофон"),
        c.video ? toggle("video", "Камера") : null,
        end,
      ),
      ...(c.video ? [flip] : []),
      c.backup,
    );
  }
  async function route(c) {
    try {
      const stats = await c.pc.getStats();
      const list = [...stats.values()];
      const selected = list.find(
        (i) => i.type === "transport" && i.selectedCandidatePairId,
      )?.selectedCandidatePairId;
      const pair =
        stats.get(selected) ||
        list.find(
          (i) =>
            i.type === "candidate-pair" &&
            i.nominated &&
            i.state === "succeeded",
        );
      if (!pair || !live(c) || c.bridged) return;
      const candidates = [
        stats.get(pair.localCandidateId),
        stats.get(pair.remoteCandidateId),
      ];
      if (candidates.every((i) => i?.candidateType))
        c.detail.textContent = candidates.some(
          (i) => i.candidateType === "relay",
        )
          ? "Через ретранслятор TURN"
          : "Прямое соединение";
    } catch {
      /* Network statistics are not exposed by every browser. */
    }
  }
  function connected(c) {
    clearTimeout(c.fallback);
    if (!c.bridged) route(c);
    clearTimeout(c.timeout);
    if (!c.clock) {
      const since = (c.since = Date.now());
      c.clock = setInterval(() => {
        if (!c.status.classList.contains("call-connected")) return;
        const sec = Math.floor((Date.now() - since) / 1000);
        c.status.textContent =
          Math.floor(sec / 60) + ":" + String(sec % 60).padStart(2, "0");
      }, 1000);
    }
    c.status.classList.add("call-connected");
    c.status.textContent = "На связи";
  }
  function heartbeat(c) {
    let misses = 0;
    c.ping = setInterval(async () => {
      try {
        await send(c, "ping");
        misses = 0;
      } catch (e) {
        if (e.status || ++misses >= 2) finish(c, "Связь прервана", false);
      }
    }, 12000);
  }
  async function recoverAnswer(c) {
    if (!live(c) || c.incoming || !c.routed || c.answered || c.polling) return;
    clearTimeout(c.recoverTimer);
    c.polling = true;
    try {
      const { answer } = await request("calls/answer", { id: c.id });
      if (answer && live(c) && !c.answered) await receive(answer);
    } catch (e) {
      if (!c.answered && (e.status === 404 || e.status === 403))
        finish(c, "Звонок завершён", false);
    } finally {
      c.polling = false;
      if (live(c) && !c.answered)
        c.recoverTimer = setTimeout(() => recoverAnswer(c), 3000);
    }
  }
  function fallback(c) {
    if (!live(c) || c.stopBridge || !c.peerKey || !c.ownKey || !c.accepted)
      return;
    clearTimeout(c.fallback);
    c.backup.hidden = true;
    c.detail.textContent = "Подключаем резервную связь…";
    let switched = false;
    const timeout = setTimeout(failed, 15000);
    function failed() {
      clearTimeout(timeout);
      if (!live(c)) return;
      c.stopBridge?.();
      if (!switched && c.status.classList.contains("call-connected")) {
        c.detail.textContent =
          "Резервная связь недоступна. Остались на WebRTC.";
        return;
      }
      finish(c, "Связь прервана. Попробуйте другую сеть.");
    }
    relayMedia(c, {
      started() {
        switched = c.bridged = true;
        clearTimeout(c.timeout);
        c.pc.close();
        c.remote.srcObject = null;
        c.status.classList.remove("call-connected");
        c.status.textContent = "Ждём звук…";
        c.detail.textContent = c.video
          ? "Через Gyert · видео низкого разрешения"
          : "Через Gyert";
        const update = () => {
          c.play.hidden = c.audio.state === "running";
        };
        c.audio.onstatechange = update;
        update();
        c.audio.resume().catch(() => {});
      },
      heard() {
        clearTimeout(timeout);
        connected(c);
      },
      failed,
    });
  }
  function connecting(c) {
    c.accepted = true;
    if (c.ownKey && c.peerKey) {
      c.backup.hidden = false;
      if (c.requested || c.failed) return fallback(c);
      if (!c.clock)
        c.fallback = setTimeout(() => fallback(c), c.relay ? 9000 : 6000);
    }
    if (c.clock) return;
    clearTimeout(c.timeout);
    c.status.textContent = "Соединяем…";
    c.detail.textContent = c.relay
      ? "Проверяем прямую связь и TURN…"
      : "Проверяем прямую связь…";
    c.timeout = setTimeout(
      () =>
        finish(
          c,
          "Нет связи. Обновите Gyert на обоих устройствах и повторите звонок.",
        ),
      25000,
    );
  }
  async function startCall(c) {
    controls(c);
    if (!c.incoming || c.peerKey) prepareAudio(c);
    try {
      // Keep getUserMedia directly on the Accept/Call gesture for mobile Safari.
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: true,
        video: c.video
          ? {
              facingMode: "user",
              width: { ideal: 640 },
              height: { ideal: 480 },
            }
          : false,
      });
      if (!live(c)) {
        release(stream);
        return;
      }
      c.stream = stream;
      if (c.video) {
        c.local.srcObject = stream;
        c.local.play().catch(() => {});
      }
      c.status.textContent = "Соединяем…";
      const { relay, unavailable } = await request(
        "dialogs/" + c.chat + "/ice",
        {
          id: c.id,
        },
      );
      await requireTrust(me, c.key);
      if (!live(c)) return;
      c.relay = Boolean(relay);
      const iceServers = location.hostname.includes(".")
        ? [
            {
              urls: [
                "stun:stun.l.google.com:19302",
                "stun:stun1.l.google.com:19302",
              ],
            },
          ]
        : [];
      if (relay) iceServers.push(relay);
      c.detail.textContent = relay
        ? "Ищем прямой или резервный маршрут…"
        : unavailable
          ? "Ретранслятор временно недоступен. Ищем прямой маршрут…"
          : "Ищем прямой маршрут…";
      const pc = (c.pc = new RTCPeerConnection({
        iceServers,
        bundlePolicy: "max-bundle",
      }));
      function stateChanged() {
        if (!live(c) || c.bridged) return;
        const state = pc.connectionState || pc.iceConnectionState;
        if (state === "connected" || state === "completed") connected(c);
        if (state === "failed" || pc.iceConnectionState === "failed") {
          c.failed = true;
          if (c.accepted && c.ownKey && c.peerKey) fallback(c);
          else if (c.accepted)
            finish(
              c,
              "Сеть не пропускает звонок. Обновите Gyert на обоих устройствах.",
            );
        }
        if (state === "disconnected") {
          c.status.classList.remove("call-connected");
          c.status.textContent = "Восстанавливаем связь…";
          clearTimeout(c.timeout);
          clearTimeout(c.fallback);
          c.fallback = setTimeout(() => fallback(c), 3200);
          c.timeout = setTimeout(() => finish(c, "Связь прервана"), 20000);
        }
      }
      pc.onconnectionstatechange = stateChanged;
      pc.oniceconnectionstatechange = stateChanged;
      pc.onicecandidateerror = () => {
        if (!c.clock && live(c) && !c.stopBridge)
          c.detail.textContent =
            "Один из сетевых маршрутов недоступен. Проверяем другие…";
      };
      const remote = new MediaStream();
      pc.ontrack = ({ track }) => {
        if (!live(c)) return;
        remote.addTrack(track);
        if (!c.remote.srcObject) c.remote.srcObject = remote;
      };
      for (const track of stream.getTracks()) {
        track.onended = () => finish(c, "Камера или микрофон отключены");
      }
      for (const track of stream.getTracks()) pc.addTrack(track, stream);
      if (c.incoming) await pc.setRemoteDescription(c.offer);
      await pc.setLocalDescription(
        c.incoming ? await pc.createAnswer() : await pc.createOffer(),
      );
      // Batch ICE candidates in the signed description. No trickle over the socket.
      if (pc.iceGatheringState !== "complete")
        await new Promise((resolve) => {
          const timer = setTimeout(resolve, relay ? 6500 : 3000);
          pc.onicegatheringstatechange = () => {
            if (pc.iceGatheringState === "complete") {
              clearTimeout(timer);
              resolve();
            }
          };
        });
      if (!live(c)) return;
      const body = await packCall(
        me,
        c.key,
        c.id,
        pc.localDescription,
        c.video,
        c.ownKey,
      );
      if (!live(c)) return;

      if (!c.incoming) {
        c.status.textContent = "Вызов…";
        c.detail.textContent =
          "Ждём ответа. У собеседника должен быть открыт Gyert.";
      }
      await send(c, c.incoming ? "answer" : "offer", body);
      if (!live(c)) {
        send(c, "end").catch(() => {});
        return;
      }
      c.routed = true;
      if (c.incoming) {
        connecting(c);
        heartbeat(c);
      } else if (!c.answered) {
        clearTimeout(c.timeout);
        c.timeout = setTimeout(() => finish(c, "Нет ответа"), 45000);
        c.recoverTimer = setTimeout(() => recoverAnswer(c), 2600);
      }
    } catch (e) {
      finish(c, statusFor(e), e.status !== 409);
    }
  }
  async function receive(event) {
    if (stopped) return;
    let c = current;
    try {
      if (event.action === "offer") {
        if (current) return;
        c = make(event.id, event.chat, event.sender, event.username, true);
        c.key = await contact(me, c.chat, request, c.peer);
        const signal = await unpackCall(me, c.key, event);
        await requireTrust(me, c.key);
        if (!live(c)) return;
        c.offer = signal.description;
        c.peerKey = signal.mediaKey;
        c.video = signal.video;
        prompt(c);
        return;
      }
      if (!c || c.id !== event.id || c.chat !== event.chat) return;
      if (event.action === "bridge") {
        c.requested = true;
        fallback(c);
        return;
      }
      if (event.action === "taken" && event.device !== device)
        c.otherDevice = true;
      if (
        event.action === "end" ||
        (event.action === "taken" && event.device !== device)
      )
        return finish(c, "Звонок завершён", false);
      if (
        event.action === "answer" &&
        !c.incoming &&
        event.sender === c.peer &&
        c.pc &&
        !c.answered
      ) {
        c.answered = true;
        clearTimeout(c.recoverTimer);
        const { description, video, mediaKey } = await unpackCall(
          me,
          c.key,
          event,
        );
        if (video !== c.video) throw Error();
        if (!live(c)) return;
        c.peerKey = mediaKey;
        connecting(c);
        heartbeat(c);
        try {
          await c.pc.setRemoteDescription(description);
        } catch (e) {
          if (!c.peerKey || !c.ownKey) throw e;
          fallback(c);
        }
      }
    } catch (e) {
      if (c) finish(c, statusFor(e), !c.incoming);
    }
  }
  return {
    history,
    buttons: (row) =>
      div(
        "call-buttons",
        dialButton(false, () => outgoing(row, false)),
        dialButton(true, () => outgoing(row, true)),
      ),
    receive,
    async resume() {
      if (stopped) return;
      if (current) return recoverAnswer(current);
      try {
        const { offer } = await request("calls/incoming");
        if (offer && !current && !stopped) await receive(offer);
      } catch {
        /* Regular incoming calls still use the socket. */
      }
    },
    stop() {
      stopped = true;
      recent.length = 0;
      leave();
      window.removeEventListener("pagehide", leave);
    },
  };
}
