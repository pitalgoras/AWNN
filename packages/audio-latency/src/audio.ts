/**
 * Sound output and microphone. Opens both the way AWNN does: a default AudioContext
 * created before the microphone, and the microphone through openMicrophone(), which
 * AWNN's RecordingEngine uses too, so that what is measured here also holds in the app.
 */
import { buildDelayProbe, buildSteadySound, buildToneProbe, buildWakeTone, MAX_DELAY_S, measureDelay, tonesHeard, type DelayResult } from './analysis';
import type { Hints, RestartSource } from './restart-test';
import { PERIOD } from './coded';
import { RECORDER_NAME, RECORDER_SOURCE } from './recorder-worklet';
import { openMicrophone, type AudioSetup } from './setup';
import { openSteadyMicrophone, StallWatch } from './steady-mic';

export interface MicChoice {
  /** Undefined: let the browser choose. */
  deviceId?: string;
  label: string;
  /** Echo cancellation, noise suppression and gain control. */
  processing: boolean;
}

export const sleep = (ms: number, signal?: AbortSignal) => new Promise<void>((resolve, reject) => {
  const stop = () => { clearTimeout(timer); reject(new Error('stopped')); };
  const timer = setTimeout(() => { signal?.removeEventListener('abort', stop); resolve(); }, ms);
  if (signal?.aborted) stop(); else signal?.addEventListener('abort', stop, { once: true });
});

function within<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
  return Promise.race([promise, new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`${what} did not respond`)), ms))]);
}

/** Microphones the browser offers. Names only show once the microphone was allowed. */
export async function listMics(): Promise<MediaDeviceInfo[]> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  stream.getTracks().forEach((t) => t.stop());
  const all = await navigator.mediaDevices.enumerateDevices();
  return all.filter((d) => d.kind === 'audioinput' && d.deviceId && d.deviceId !== 'default' && d.deviceId !== 'communications');
}

export class Bench implements RestartSource {
  private recordingId = 0;
  /** Follows the engine's clock all along; `mark` is its state when the connection was made. */
  private watch = new StallWatch();
  private mark = 0;
  private timer: ReturnType<typeof setInterval> | null = null;
  private steady: { close(): void } | null = null;
  private recorder!: AudioWorkletNode;
  private source: MediaStreamAudioSourceNode | null = null;
  private stream: MediaStream | null = null;
  /** What the open microphone belongs to. */
  setup: AudioSetup | null = null;
  private constructor(readonly ctx: AudioContext) {}

  /** Call from a tap. */
  static async open(): Promise<Bench> {
    const bench = new Bench(new AudioContext());
    try {
      await within(bench.ctx.resume(), 5000, 'Audio output');
      const url = URL.createObjectURL(new Blob([RECORDER_SOURCE], { type: 'text/javascript' }));
      await bench.ctx.audioWorklet.addModule(url).finally(() => URL.revokeObjectURL(url));
    } catch (e) { await bench.close(); throw e; }
    bench.recorder = new AudioWorkletNode(bench.ctx, RECORDER_NAME, { numberOfInputs: 1, numberOfOutputs: 1, channelCount: 1 });
    bench.recorder.port.start();
    bench.recorder.connect(bench.ctx.destination); // silent, keeps it running
    bench.timer = setInterval(() => bench.watch.sample(performance.now(), bench.ctx.currentTime * 1000), 50);
    return bench;
  }

  /** Opens the microphone as AWNN does for recording. */
  async openMicSteadily(choice: MicChoice) {
    this.closeMic();
    const mic = await openSteadyMicrophone(this.ctx, { processing: choice.processing, deviceId: choice.deviceId, asDefault: !choice.deviceId }, (source) => source.connect(this.recorder));
    this.stream = mic.stream;
    this.source = mic.source;
    this.setup = mic.setup;
    this.steady = mic;
    this.mark = this.watch.lostMs;
  }

  async openMic(choice: MicChoice) {
    this.closeMic();
    const { stream, setup } = await openMicrophone({ processing: choice.processing, sampleRate: this.ctx.sampleRate, deviceId: choice.deviceId, asDefault: !choice.deviceId });
    this.stream = stream;
    this.setup = setup;
    this.reconnect();
    const track = this.stream.getAudioTracks()[0];
    const s = track.getSettings();
    return {
      label: track.label,
      sampleRate: s.sampleRate,
      channels: s.channelCount,
      echoCancellation: s.echoCancellation,
      noiseSuppression: s.noiseSuppression,
      autoGainControl: s.autoGainControl,
    };
  }

  reconnect() {
    if (!this.stream) return;
    this.source?.disconnect();
    this.source = this.ctx.createMediaStreamSource(this.stream);
    this.source.connect(this.recorder);
    this.mark = this.watch.lostMs;
  }

  hints(): Hints {
    const track = this.stream?.getAudioTracks()[0] as (MediaStreamTrack & { stats?: { averageLatency?: number; latency?: number } }) | undefined;
    const ms = (v: unknown, unit = 1) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v * unit * 10) / 10 : undefined);
    const settings = track?.getSettings() as (MediaTrackSettings & { latency?: number }) | undefined;
    return { output: this.claims().output, stoodStill: Math.round((this.watch.lostMs - this.mark) * 10) / 10, inputBuffer: ms(settings?.latency, 1000), inputLatency: ms(track?.stats?.averageLatency ?? track?.stats?.latency) };
  }

  closeMic() {
    this.steady?.close();
    this.steady = null;
    this.source?.disconnect();
    this.stream?.getTracks().forEach((t) => t.stop());
    this.source = this.stream = null;
  }

  async close() {
    if (this.timer) clearInterval(this.timer);
    this.closeMic();
    await this.ctx.close().catch(() => undefined);
  }

  /** What the browser claims, in ms. */
  claims() {
    return { output: Math.round((this.ctx.outputLatency || 0) * 1000), base: Math.round((this.ctx.baseLatency || 0) * 1000) };
  }

  get sampleRate() { return this.ctx.sampleRate; }

  /** Posts the microphone from `startFrame` on, block by block, until the returned function is called. */
  private listenFrom(startFrame: number, onBlock: (samples: Float32Array) => void): () => void {
    const id = ++this.recordingId;
    const { port } = this.recorder;
    const onMessage = (e: MessageEvent) => { if (e.data.id === id) onBlock(e.data.samples); };
    port.addEventListener('message', onMessage);
    port.postMessage({ id, startFrame });
    return () => {
      port.removeEventListener('message', onMessage);
      if (this.recordingId === id) port.postMessage({ id, startFrame: Infinity });
    };
  }

  private nextStart() { return Math.ceil(((this.ctx.currentTime + 0.25) * this.sampleRate) / 128) * 128; }

  private player(sound: Float32Array, to: AudioNode, volume = 1) {
    const buffer = this.ctx.createBuffer(1, sound.length, this.sampleRate);
    buffer.getChannelData(0).set(sound);
    const source = this.ctx.createBufferSource();
    const gain = this.ctx.createGain();
    gain.gain.value = volume;
    source.buffer = buffer;
    source.connect(gain).connect(to);
    return { source, stop: () => { try { source.stop(); } catch { /* not started */ } gain.disconnect(); } };
  }

  /**
   * Plays `sound` (or nothing) and records from the same frame on. `loop` feeds the
   * sound straight into the recorder instead of the speakers.
   */
  private async record(seconds: number, sound?: Float32Array, loop = false): Promise<Float32Array> {
    const start = this.nextStart();
    const out = new Float32Array(Math.round(seconds * this.sampleRate));
    const player = sound ? this.player(sound, loop ? this.recorder : this.ctx.destination) : null;
    player?.source.start(start / this.sampleRate);
    let have = 0, stop = () => {};
    try {
      await within(new Promise<void>((resolve) => {
        stop = this.listenFrom(start, (samples) => {
          if (have >= out.length) return;
          out.set(samples.subarray(0, out.length - have), have);
          have += samples.length;
          if (have >= out.length) resolve();
        });
      }), seconds * 1000 + 4000, 'The recorder');
      return out;
    } finally { stop(); player?.stop(); }
  }

  /** Loops one repetition of a coded sound and hands over the recording, one repetition at a time. */
  async repeat(code: Float32Array, volume: number, signal: AbortSignal, onPeriod: (period: Float32Array) => Promise<boolean>): Promise<void> {
    const start = this.nextStart();
    const player = this.player(code, this.ctx.destination, volume);
    player.source.loop = true;
    player.source.start(start / this.sampleRate);
    const ready: Float32Array[] = [];
    let filling = new Float32Array(PERIOD), have = 0, last = performance.now();
    const stop = this.listenFrom(start, (samples) => { // PERIOD is a whole number of blocks
      filling.set(samples, have);
      have += samples.length;
      last = performance.now();
      if (have === PERIOD) { ready.push(filling); filling = new Float32Array(PERIOD); have = 0; }
    });
    try {
      for (;;) {
        while (!ready.length) {
          if (performance.now() - last > 5000) throw new Error('The recorder stopped responding');
          await sleep(50, signal);
        }
        if (await onPeriod(ready.shift()!)) return;
        await sleep(0, signal);
      }
    } finally { stop(); player.stop(); }
  }

  /**
   * Plays a steady hiss and reports how far it rises above the quiet in the same band,
   * in dB, until stopped. Measures the quiet first (about 1 s).
   */
  async meter(volume: number, signal: AbortSignal): Promise<{ read(): number; setVolume(v: number): void; stop(): void }> {
    const { ctx } = this;
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 2048;
    analyser.smoothingTimeConstant = 0.6;
    this.source?.connect(analyser);
    const bins = new Float32Array(analyser.frequencyBinCount);
    const hz = ctx.sampleRate / analyser.fftSize;
    const band = () => {
      analyser.getFloatFrequencyData(bins);
      let sum = 0, n = 0;
      for (let k = Math.ceil(700 / hz); k * hz < 3300; k++, n++) sum += 10 ** (Math.max(-200, bins[k]) / 10);
      return 10 * Math.log10(sum / n);
    };
    await sleep(500, signal);
    const quiet: number[] = [];
    for (let i = 0; i < 8; i++) { await sleep(70, signal); quiet.push(band()); }
    const floor = quiet.sort((a, b) => a - b)[4];
    const sound = buildSteadySound(ctx.sampleRate, 1);
    const buffer = ctx.createBuffer(1, sound.length, ctx.sampleRate);
    buffer.getChannelData(0).set(sound);
    const player = ctx.createBufferSource();
    const gain = ctx.createGain();
    gain.gain.value = volume;
    player.buffer = buffer;
    player.loop = true;
    player.connect(gain).connect(ctx.destination);
    player.start();
    return {
      read: () => band() - floor,
      setVolume: (v) => { gain.gain.value = v; },
      stop: () => { player.stop(); gain.disconnect(); analyser.disconnect(); this.source?.disconnect(analyser); },
    };
  }

  async delay(volume: number, loop = false): Promise<DelayResult & { level: number }> {
    const probe = buildDelayProbe(this.ctx.sampleRate, volume);
    const seconds = probe.length / this.ctx.sampleRate + (loop ? 0 : MAX_DELAY_S);
    const frames = await this.record(seconds, probe, loop);
    return { ...measureDelay(frames, this.ctx.sampleRate), level: peak(frames) };
  }

  async tones(volume: number, delayMs: number): Promise<number[]> {
    const probe = buildToneProbe(this.ctx.sampleRate, volume);
    const frames = await this.record(probe.length / this.ctx.sampleRate + delayMs / 1000 + 0.2, probe);
    return tonesHeard(frames, this.ctx.sampleRate, delayMs);
  }

  /** Loudest moment while listening. */
  async listen(seconds: number): Promise<number> { return peak(await this.record(seconds)); }

  /** A short tune with bright cymbals: phone-call quality is obvious on it. */
  async music(volume: number, signal: AbortSignal) {
    const { ctx } = this;
    const sr = ctx.sampleRate;
    const n = Math.round(3 * sr);
    // Wake the speaker first, or the tune would lose its start only the first time.
    const wake = buildWakeTone(sr, volume);
    const lead = wake.length + Math.round(0.3 * sr);
    const buffer = ctx.createBuffer(1, lead + n, sr);
    buffer.getChannelData(0).set(wake);
    const x = buffer.getChannelData(0).subarray(lead);
    const notes = [261.6, 329.6, 392, 523.3, 392, 329.6];
    for (let i = 0; i < n; i++) {
      const t = i / sr, step = Math.min(5, Math.floor(t * 2)), u = t - step / 2;
      for (let h = 1; h <= 8; h++) x[i] += (Math.sin(2 * Math.PI * notes[step] * h * u) / h) * 0.25 * Math.exp(-4 * u) * Math.min(1, u * 200);
      x[i] += (Math.random() * 2 - 1) * 0.25 * Math.exp(-((t * 4) % 1) * 12);
      x[i] *= volume * Math.min(1, (n - i) / (0.05 * sr));
    }
    const player = ctx.createBufferSource();
    player.buffer = buffer;
    player.connect(ctx.destination);
    player.start(ctx.currentTime + 0.3);
    try { await sleep(((lead + n) / sr) * 1000 + 900, signal); } finally { player.disconnect(); }
  }

  /**
   * Keeps the output awake with a sound far too quiet to hear and calls `look` several
   * times a second. For watching what the browser reports while the microphone is closed.
   */
  async idle(seconds: number, signal: AbortSignal, look: () => void) {
    const player = this.player(buildSteadySound(this.sampleRate, 1), this.ctx.destination, 0.0003);
    player.source.loop = true;
    player.source.start();
    try {
      for (let t = 0; t < seconds; t += 0.25) { await sleep(250, signal); look(); }
    } finally { player.stop(); }
  }

  /** Audio clock against the system clock over `seconds`: difference in ms. */
  async clockDrift(seconds: number, signal?: AbortSignal): Promise<number> {
    const a0 = this.ctx.currentTime, p0 = performance.now();
    await sleep(seconds * 1000, signal);
    return (this.ctx.currentTime - a0) * 1000 - (performance.now() - p0);
  }
}

function peak(x: Float32Array): number {
  let max = 0;
  for (const v of x) if (Math.abs(v) > max) max = Math.abs(v);
  return max;
}
