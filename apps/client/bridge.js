const pgp = await (import.meta.url.startsWith("file:")
  ? import("openpgp")
  : import("./openpgp.mjs"));

// The signed SDP carries a different random OpenPGP session key per direction.
// Bind each media packet to both contributions, including on a replayed offer.
export const newMediaKey = () =>
  btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));
export async function mediaCodec(own, peer) {
  if (!own || !peer || own === peer) throw Error();
  const key = (value) => ({
    data: Uint8Array.from(atob(value), (c) => c.charCodeAt(0)),
    algorithm: "aes256",
    aeadAlgorithm: "gcm",
  });
  const out = key(own),
    incoming = key(peer);
  const binding = new Uint8Array(
    await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode([own, peer].sort().join("")),
    ),
  );
  let sent = 0,
    received = 0;
  return {
    async seal(kind, bytes) {
      const packet = new Uint8Array(37 + bytes.byteLength);
      packet.set(binding);
      new DataView(packet.buffer).setUint32(32, ++sent);
      packet[36] = kind;
      packet.set(new Uint8Array(bytes), 37);
      return pgp.encrypt({
        message: await pgp.createMessage({ binary: packet }),
        sessionKey: out,
        format: "binary",
      });
    },
    async open(buffer) {
      if (buffer.byteLength > 16384) throw Error();
      const message = await pgp.readMessage({
        binaryMessage: new Uint8Array(buffer),
      });
      const [first] = message.packets;
      if (
        message.packets.length !== 1 ||
        !(first instanceof pgp.SymEncryptedIntegrityProtectedDataPacket) ||
        first.version !== 2 ||
        first.aeadAlgorithm !== pgp.enums.aead.gcm ||
        first.cipherAlgorithm !== pgp.enums.symmetric.aes256
      )
        throw Error();
      const { data } = await pgp.decrypt({
        message,
        sessionKeys: incoming,
        format: "binary",
        config: { maxDecompressedMessageSize: 16384 },
      });
      if (data.length < 37 || binding.some((v, i) => v !== data[i]))
        throw Error();
      const order = new DataView(data.buffer, data.byteOffset).getUint32(32);
      if (order <= received) throw Error();
      received = order;
      return { kind: data[36], bytes: data.slice(37) };
    },
  };
}

export function prepareAudio(c) {
  try {
    if (!globalThis.AudioWorkletNode || !globalThis.AudioContext) return;
    c.audio = new AudioContext({ latencyHint: "interactive" });
    c.audio.resume().catch(() => {});
    if (c.audio.audioWorklet) c.ownKey = newMediaKey();
  } catch {
    /* WebRTC remains available. */
  }
}

export function relayMedia(c, { started, heard, failed }) {
  const audio = c.audio;
  let stopped = false,
    ws,
    interval,
    deadline,
    node,
    source,
    playing = 0,
    decoding = false;
  const abort = () => {
    if (!stopped) failed();
  };
  c.stopBridge = () => {
    stopped = true;
    clearInterval(interval);
    clearTimeout(deadline);
    node?.port.close();
    node?.disconnect();
    source?.disconnect();
    ws?.close();
  };
  async function run() {
    const [codec] = await Promise.all([
      mediaCodec(c.ownKey, c.peerKey),
      audio.audioWorklet.addModule("/voice-worklet.js"),
    ]);
    if (stopped) return;
    ws = new WebSocket("wss://" + location.host + "/api/v1/calls/media");
    ws.binaryType = "arraybuffer";
    ws.onopen = () => {
      if (!stopped) ws.send(c.id);
    };
    ws.onerror = abort;
    // The HTTPS end signal can arrive after the peer closes its media socket.
    ws.onclose = () => {
      if (!stopped) setTimeout(abort, 1400);
    };
    let sending = false;
    async function send(kind, data) {
      if (
        stopped ||
        sending ||
        ws.readyState !== 1 ||
        ws.bufferedAmount > 32768
      )
        return;
      sending = true;
      try {
        const bytes = await codec.seal(kind, data);
        if (!stopped && ws.readyState === 1) ws.send(bytes);
      } catch {
        abort();
      } finally {
        sending = false;
      }
    }
    const screen = document.createElement("canvas");
    screen.className = "call-remote call-bridge-video";
    function video() {
      c.remote.replaceWith(screen);
      const cam = document.createElement("canvas");
      const ctx = cam.getContext("2d");
      let busy = false;
      interval = setInterval(() => {
        const { videoWidth: w, videoHeight: h } = c.local;
        if (busy || !w || !h || ws.bufferedAmount > 8192) return;
        const scale = Math.min(1, 320 / Math.max(w, h));
        cam.width = Math.round(w * scale);
        cam.height = Math.round(h * scale);
        if (c.stream.getVideoTracks()[0]?.enabled)
          ctx.drawImage(c.local, 0, 0, cam.width, cam.height);
        busy = true;
        cam.toBlob(
          async (blob) => {
            try {
              if (blob && blob.size < 14000)
                await send(1, await blob.arrayBuffer());
            } finally {
              busy = false;
            }
          },
          "image/jpeg",
          0.49,
        );
      }, 180);
    }
    function start() {
      source = audio.createMediaStreamSource(c.stream);
      node = new AudioWorkletNode(audio, "voice-capture");
      node.port.onmessage = (e) => send(0, e.data);
      node.onprocessorerror = abort;
      source.connect(node).connect(audio.destination);
      if (c.video) video();
      started();
    }
    async function draw(bytes) {
      if (decoding) return;
      decoding = true;
      try {
        const bitmap = await createImageBitmap(
          new Blob([bytes], { type: "image/jpeg" }),
        );
        if (!stopped && bitmap.width <= 320 && bitmap.height <= 320) {
          screen.width = bitmap.width;
          screen.height = bitmap.height;
          screen.getContext("2d").drawImage(bitmap, 0, 0);
          screen.dataset.frame = "true";
        }
        bitmap.close();
      } catch {
        /* Skip a damaged image without interrupting voice. */
      } finally {
        decoding = false;
      }
    }
    let first = true;
    function play(bytes) {
      if (bytes.byteLength !== 1280) throw Error();
      if (first) {
        heard();
        first = false;
      }
      clearTimeout(deadline);
      deadline = setTimeout(abort, 10000);
      if (playing > audio.currentTime + 0.28) return;
      const clip = audio.createBuffer(1, 640, 16000);
      clip.copyToChannel(
        Float32Array.from(
          new Int16Array(bytes.buffer, bytes.byteOffset, 640),
          (n) => n / 32768,
        ),
        0,
      );
      const player = audio.createBufferSource();
      player.buffer = clip;
      player.connect(audio.destination);
      if (playing < audio.currentTime + 0.005)
        playing = audio.currentTime + 0.08;
      player.start(playing);
      playing += clip.duration;
    }
    let ready = false,
      pending = 0,
      queue = Promise.resolve();
    ws.addEventListener("message", (e) => {
      if (stopped) return;
      if (!ready) {
        if (e.data !== "ready") return abort();
        ready = true;
        try {
          start();
        } catch {
          abort();
        }
        return;
      }
      if (++pending > 12) {
        pending--;
        return;
      }
      queue = queue
        .then(async () => {
          if (stopped) return;
          const { kind, bytes } = await codec.open(e.data);
          if (stopped) return;
          if (kind === 0) play(bytes);
          else if (kind === 1 && c.video) void draw(bytes);
          else throw Error();
        })
        .catch(abort)
        .finally(() => pending--);
    });
  }
  run().catch(abort);
}
