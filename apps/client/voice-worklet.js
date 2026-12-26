/* global AudioWorkletProcessor, sampleRate, registerProcessor */
// 40 ms mono PCM, averaged over native source samples. Output stays silent.
class VoiceCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.samples = new Int16Array(640);
    this.index = this.phase = this.sum = this.count = 0;
  }
  process(inputs) {
    const input = inputs[0]?.[0];
    if (!input) return true;
    for (const value of input) {
      this.sum += value;
      this.count++;
      this.phase += 16000;
      if (this.phase < sampleRate) continue;
      this.phase -= sampleRate;
      this.samples[this.index++] =
        32767 * Math.min(1, Math.max(-1, this.sum / this.count));
      this.count = this.sum = 0;
      if (this.index === 640) {
        this.port.postMessage(this.samples.buffer, [this.samples.buffer]);
        this.samples = new Int16Array(640);
        this.index = 0;
      }
    }
    return true;
  }
}
registerProcessor("voice-capture", VoiceCapture);
