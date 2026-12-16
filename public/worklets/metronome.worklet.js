class MetronomeWorklet extends AudioWorkletProcessor {
  constructor() {
    super();
    this.framesPerBeat = 0;
    this.pendingFramesPerBeat = null;
    this.beatsPerBar = 4;
    this.pendingBeatsPerBar = null;
    this.sampleRate = 44100;
    this.enabled = false;
    this.downbeatSamples = null;
    this.offbeatSamples = null;
    this.nextBeatFrame = 0;
    this.beatIndex = 0;
    this.beatCount = 0;
    this.currentClick = null;
    this.currentClickOffset = 0;
    this.currentClickRemaining = 0;
    this.barTempo = [];
    this.barStartFrame = 0;

    this.port.onmessage = (e) => {
      const { type, ...data } = e.data;
      switch (type) {
        case 'CONFIGURE':
          this.framesPerBeat = Math.round(this.sampleRate * 60 / data.bpm);
          this.nextBeatFrame = currentFrame;
          this.beatsPerBar = data.beatsPerBar || 4;
          this.beatIndex = 0;
          this.beatCount = 0;
          this.sampleRate = data.sampleRate || this.sampleRate;
          this.enabled = data.enabled !== false;
          this.currentClick = null;
          this.currentClickOffset = 0;
          this.currentClickRemaining = 0;
          break;
        case 'SET_TEMPO':
          this.pendingFramesPerBeat = Math.round(this.sampleRate * 60 / data.bpm);
          break;
        case 'SET_SIGNATURE':
          this.pendingBeatsPerBar = data.beatsPerBar;
          break;
        case 'ENABLE':
          console.log('MW ENABLE: ' + data.enabled);
          this.enabled = data.enabled;
          break;
        case 'START_AT':
          this.barTempo = data.barTempo || [];
          this.barStartFrame = data.barStartFrame || 0;
          this.nextBeatFrame = data.nextBeatFrame;
          this.beatIndex = data.beatIndex || 0;
          if (data.beatsPerBar !== undefined) this.beatsPerBar = data.beatsPerBar;
          this.enabled = true;
          break;
        case 'RESET':
          this.nextBeatFrame = currentFrame;
          this.beatIndex = this.framesPerBeat > 0 ? Math.round(currentFrame / this.framesPerBeat) % this.beatsPerBar : 0;
          this.currentClick = null;
          this.currentClickOffset = 0;
          this.currentClickRemaining = 0;
          break;
        case 'SET_CLICK_SOUNDS':
          this.downbeatSamples = data.downbeat;
          this.offbeatSamples = data.offbeat;
          break;
        case 'STATUS':
          this.port.postMessage({
            type: 'STATUS_REPLY',
            currentFrame: currentFrame,
            nextBeatFrame: this.nextBeatFrame,
            framesPerBeat: this.framesPerBeat,
            sampleRate: this.sampleRate,
            enabled: this.enabled,
            beatIndex: this.beatIndex,
            beatCount: this.beatCount,
            beatsPerBar: this.beatsPerBar,
            barStartFrame: this.barStartFrame,
            barTempoCount: this.barTempo.length,
            hasClicks: this.downbeatSamples != null && this.offbeatSamples != null,
          });
          break;
      }
    };
  }

  process(inputs, outputs) {
    if (!this.enabled || this.framesPerBeat === 0) return true;
    const output = outputs[0];
    if (!output || !output[0]) return true;

    const channel = output[0];
    let written = 0;

    while (written < channel.length) {
      const remaining = channel.length - written;
      // Counted from here, not from the start of the block, or clicks come up to 2.7 ms late.
      const samplesUntilBeat = this.nextBeatFrame - (currentFrame + written);

      if (samplesUntilBeat <= 0) {
        const isDownbeat = this.beatIndex % this.beatsPerBar === 0;

        // Bar crossing: apply per-bar tempo from barTempo array
        if (this.barStartFrame > 0 && this.barTempo.length > 0) {
          const barIndex = Math.floor(this.beatIndex / this.beatsPerBar);
          if (barIndex < this.barTempo.length) {
            this.framesPerBeat = this.barTempo[barIndex].framesPerBeat;
          }
        }

        if (isDownbeat && this.pendingBeatsPerBar != null) {
          this.beatsPerBar = this.pendingBeatsPerBar;
          this.pendingBeatsPerBar = null;
          this.beatIndex = 0;
        }

        if (this.pendingFramesPerBeat != null) {
          this.framesPerBeat = this.pendingFramesPerBeat;
          this.pendingFramesPerBeat = null;
        }

        this.nextBeatFrame += this.framesPerBeat;
        this.beatIndex++;
        this.beatCount++;

        this.currentClick = isDownbeat ? this.downbeatSamples : this.offbeatSamples;
        this.currentClickOffset = 0;
        this.currentClickRemaining = this.currentClick ? this.currentClick.length : 0;

        continue;
      }

      const step = Math.min(remaining, samplesUntilBeat);

      if (this.currentClickRemaining > 0) {
        const placeLen = Math.min(this.currentClickRemaining, step);
        const src = this.currentClick;
        const off = this.currentClickOffset;
        for (let j = 0; j < placeLen; j++) {
          channel[written + j] += src[off + j];
        }
        this.currentClickOffset += placeLen;
        this.currentClickRemaining -= placeLen;
      }

      written += step;
    }

    return true;
  }
}

registerProcessor('metronome-processor', MetronomeWorklet);
