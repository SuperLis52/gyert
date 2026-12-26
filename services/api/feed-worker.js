// Only in-memory containers. Never resolve external references, decode frames,
// copy arbitrary metadata tags or invoke a shell with user-provided data.
import { parentPort, workerData } from "node:worker_threads";
import {
  Input,
  Output,
  BufferSource,
  BufferTarget,
  Conversion,
  MP4,
  QTFF,
  WEBM,
  Mp4OutputFormat,
  WebMOutputFormat,
} from "mediabunny";

async function normalize() {
  const input = new Input({
    source: new BufferSource(workerData),
    formats: [MP4, QTFF, WEBM],
  });
  try {
    const webm = (await input.getFormat()) === WEBM;
    const video = await input.getPrimaryVideoTrack();
    const audio = await input.getPrimaryAudioTrack();
    if (
      !video ||
      !(webm ? ["vp8", "vp9"] : ["avc"]).includes(await video.getCodec())
    )
      return;
    if (audio && (await audio.getCodec()) !== (webm ? "opus" : "aac")) return;
    const w = await video.getCodedWidth(),
      h = await video.getCodedHeight();
    if (!(w > 0 && h > 0 && w * h <= 3840 * 2160 && Math.max(w, h) <= 4096))
      return;
    const tracks = audio ? [video, audio] : [video];
    const duration = Math.round(1000 * (await input.computeDuration(tracks)));
    if (!(
      duration > 0 &&
      duration <= 60000 &&
      (await video.getFirstTimestampOrNull()) !== null
    ))
      return;
    const target = new BufferTarget();
    const output = new Output({
      format: webm
        ? new WebMOutputFormat()
        : new Mp4OutputFormat({ fastStart: "in-memory" }),
      target,
    });
    const task = await Conversion.init({
      input,
      output,
      tracks: "primary",
      tags: {},
      showWarnings: false,
    });
    if (!task.isValid || task.utilizedTracks.length !== tracks.length) return;
    await task.execute();
    return {
      media: target.buffer,
      mime: webm ? "video/webm" : "video/mp4",
      duration,
    };
  } finally {
    input.dispose();
  }
}
const result = await normalize().catch(() => null);
parentPort.postMessage(result, result ? [result.media] : []);
