class WizardRecorderWorklet extends AudioWorkletProcessor {
  constructor() {
    super();
    this._recording = false;
    this._buffer = [];
    this._targetSamples = 0;
    this._sampleRate = sampleRate;

    this.port.onmessage = (ev) => {
      const msg = ev.data;
      if (msg.type === 'start-record') {
        this._recording = true;
        this._buffer = [];
        this._targetSamples = Math.floor(msg.sampleRate * msg.durationMs / 1000);
        this._sampleRate = msg.sampleRate;
      }
    };
  }

  process(inputs) {
    if (!this._recording) return true;
    const input = inputs[0];
    if (!input || !input[0]) return true;

    const channel = input[0];
    const buf = new Float32Array(channel.length);
    buf.set(channel);
    this._buffer.push(buf);

    const total = this._buffer.reduce((s, c) => s + c.length, 0);
    if (total >= this._targetSamples) {
      this._recording = false;
      const result = new Float32Array(this._targetSamples);
      let offset = 0;
      for (const chunk of this._buffer) {
        const len = Math.min(chunk.length, this._targetSamples - offset);
        result.set(chunk.subarray(0, len), offset);
        offset += len;
        if (offset >= this._targetSamples) break;
      }
      this._buffer = [];
      this.port.postMessage({ type: 'record-data', buffer: result.buffer }, [result.buffer]);
    }

    return true;
  }
}

registerProcessor('wizard-recorder', WizardRecorderWorklet);
