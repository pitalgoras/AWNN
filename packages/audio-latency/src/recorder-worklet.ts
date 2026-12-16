/**
 * Recorder: from `startFrame` on, posts the microphone in blocks until told to stop.
 * Kept as text so that it needs no download, no bundler and no path in the host app.
 */
export const RECORDER_NAME = 'audio-latency-recorder';
export const RECORDER_SOURCE = `
class Recorder extends AudioWorkletProcessor {
  constructor() {
    super();
    this.startFrame = Infinity;
    this.block = new Float32Array(4096);
    this.filled = 0;
    this.id = 0;
    this.port.onmessage = ({ data }) => { this.startFrame = data.startFrame; this.id = data.id; this.filled = 0; };
  }
  process(inputs) {
    if (currentFrame < this.startFrame) return true;
    // No input (microphone not delivering yet) counts as silence, so time never shifts.
    const input = inputs[0] && inputs[0][0];
    for (let i = 0; i < 128; i++) this.block[this.filled + i] = input ? input[i] : 0;
    this.filled += 128;
    if (this.filled === this.block.length) {
      this.port.postMessage({ id: this.id, samples: this.block }, [this.block.buffer]);
      this.block = new Float32Array(4096);
      this.filled = 0;
    }
    return true;
  }
}
registerProcessor('${RECORDER_NAME}', Recorder);`;
