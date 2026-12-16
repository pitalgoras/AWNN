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
    // Per-bar tempo: planned feature (docs/FUTURE_ENHANCEMENTS.md), one entry for now.
    this.barTempo = [];
    this.barStartFrame = 0;
    this.exactBeat = 0; // nextBeatFrame before rounding, so that rounding never adds up
    this.next = null; // a new start, waiting for its frame

    this.port.onmessage = (e) => {
      const { type, ...data } = e.data;
      switch (type) {
        case 'CONFIGURE':
          this.framesPerBeat = this.sampleRate * 60 / data.bpm;
          this.nextBeatFrame = this.exactBeat = currentFrame;
          this.next = null;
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
          this.pendingFramesPerBeat = this.sampleRate * 60 / data.bpm;
          break;
        case 'SET_SIGNATURE':
          this.pendingBeatsPerBar = data.beatsPerBar;
          break;
        case 'ENABLE':
          console.log('MW ENABLE: ' + data.enabled);
          this.enabled = data.enabled;
          if (!data.enabled) this.next = null;
          break;
        case 'START_AT':
          this.next = data;
          break;
        case 'RESET':
          this.nextBeatFrame = this.exactBeat = currentFrame;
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
    if (!this.next && (!this.enabled || this.framesPerBeat === 0)) return true;
    const output = outputs[0];
    if (!output || !output[0]) return true;

    const channel = output[0];
    let written = 0;

    while (written < channel.length) {
      const remaining = channel.length - written;
      // Counted from here, not from the start of the block, or clicks come up to 2.7 ms late.
      const here = currentFrame + written;
      if (this.next && here >= this.next.switchFrame) {
        this.nextBeatFrame = this.exactBeat = this.next.nextBeatFrame;
        this.beatIndex = this.next.beatIndex || 0;
        this.beatsPerBar = this.next.beatsPerBar || this.beatsPerBar;
        this.barTempo = this.next.barTempo || [];
        this.barStartFrame = this.next.barStartFrame || 0;
        this.framesPerBeat = this.barTempo[0]?.framesPerBeat || this.framesPerBeat;
        this.pendingFramesPerBeat = this.pendingBeatsPerBar = null;
        this.enabled = true;
        this.next = null;
      }
      const untilSwitch = this.next ? this.next.switchFrame - here : Infinity;
      const samplesUntilBeat = this.enabled && this.framesPerBeat > 0 ? this.nextBeatFrame - here : Infinity;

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

        this.exactBeat += this.framesPerBeat;
        this.nextBeatFrame = Math.round(this.exactBeat);
        this.beatIndex++;
        this.beatCount++;

        this.currentClick = isDownbeat ? this.downbeatSamples : this.offbeatSamples;
        this.currentClickOffset = 0;
        this.currentClickRemaining = this.currentClick ? this.currentClick.length : 0;

        continue;
      }

      const step = Math.min(remaining, samplesUntilBeat, untilSwitch);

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
