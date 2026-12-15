/**
 * Audio for the device check. Opens everything the way AWNN does: a default
 * AudioContext created before the microphone, and the same microphone constraints as
 * RecordingEngine, so that what is measured here also holds in the app.
 */
import { buildDelayProbe, buildToneProbe, buildWakeTone, MAX_DELAY_S, measureDelay, tonesHeard, type DelayResult } from './analysis';

export interface MicChoice {
  /** Undefined: let the browser choose, as AWNN does today. */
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

function constraints({ deviceId, processing }: MicChoice, sampleRate: number): MediaTrackConstraints {
  const device = deviceId ? { deviceId: { exact: deviceId } } : {};
  if (processing) return { ...device, echoCancellation: true, noiseSuppression: true, autoGainControl: true };
  if (/Chrome/.test(navigator.userAgent)) {
    return { ...device, echoCancellation: { exact: false }, noiseSuppression: { exact: false }, autoGainControl: { exact: false } };
  }
  return { ...device, echoCancellation: false, noiseSuppression: false, autoGainControl: false, sampleRate };
}

/** Microphones the browser offers. Names only show once the microphone was allowed. */
export async function listMics(): Promise<MediaDeviceInfo[]> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  stream.getTracks().forEach((t) => t.stop());
  const all = await navigator.mediaDevices.enumerateDevices();
  return all.filter((d) => d.kind === 'audioinput' && d.deviceId && d.deviceId !== 'default' && d.deviceId !== 'communications');
}

export class Bench {
  private recorder!: AudioWorkletNode;
  private source: MediaStreamAudioSourceNode | null = null;
  private stream: MediaStream | null = null;
  private constructor(readonly ctx: AudioContext) {}

  /** Call from a tap. */
  static async open(): Promise<Bench> {
    const bench = new Bench(new AudioContext());
    await within(bench.ctx.resume(), 3000, 'Audio output');
    await bench.ctx.audioWorklet.addModule('/worklets/calibration-test.worklet.js');
    bench.recorder = new AudioWorkletNode(bench.ctx, 'test-recorder', { numberOfInputs: 1, numberOfOutputs: 1, channelCount: 1 });
    bench.recorder.port.start();
    bench.recorder.connect(bench.ctx.destination); // silent, keeps it running
    return bench;
  }

  async openMic(choice: MicChoice) {
    this.closeMic();
    this.stream = await navigator.mediaDevices.getUserMedia({ audio: constraints(choice, this.ctx.sampleRate) });
    this.source = this.ctx.createMediaStreamSource(this.stream);
    this.source.connect(this.recorder);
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

  closeMic() {
    this.source?.disconnect();
    this.stream?.getTracks().forEach((t) => t.stop());
    this.source = this.stream = null;
  }

  async close() {
    this.closeMic();
    await this.ctx.close().catch(() => undefined);
  }

  /** What the browser claims, in ms. */
  claims() {
    return { output: Math.round((this.ctx.outputLatency || 0) * 1000), base: Math.round((this.ctx.baseLatency || 0) * 1000) };
  }

  /**
   * Plays `sound` (or nothing) and records from the same frame on. `loop` feeds the
   * sound straight into the recorder instead of the speakers.
   */
  private async record(seconds: number, sound?: Float32Array, loop = false): Promise<Float32Array> {
    const { ctx, recorder } = this;
    const sr = ctx.sampleRate;
    const start = Math.ceil(((ctx.currentTime + 0.25) * sr) / 128) * 128;
    const duration = Math.round(seconds * sr);
    const result = new Promise<{ frames: Float32Array; actualStartFrame: number }>((resolve) => {
      const onMessage = (e: MessageEvent) => {
        if (e.data.type !== 'RESULT') return;
        recorder.port.removeEventListener('message', onMessage);
        resolve(e.data);
      };
      recorder.port.addEventListener('message', onMessage);
    });
    recorder.port.postMessage({ type: 'RESET' });
    recorder.port.postMessage({ type: 'START', startFrame: start, duration });
    let player: AudioBufferSourceNode | null = null;
    if (sound) {
      const buffer = ctx.createBuffer(1, sound.length, sr);
      buffer.getChannelData(0).set(sound);
      player = ctx.createBufferSource();
      player.buffer = buffer;
      player.connect(loop ? recorder : ctx.destination);
      player.start(start / sr);
    } else if (loop) throw new Error('nothing to loop');
    try {
      const { frames, actualStartFrame } = await within(result, seconds * 1000 + 4000, 'The microphone');
      if (actualStartFrame !== start) throw new Error(`recording began ${actualStartFrame - start} samples late`);
      if (!loop && frames.length < duration) throw new Error(`the microphone skipped ${Math.round(((duration - frames.length) / sr) * 1000)} ms`);
      return frames;
    } finally {
      player?.disconnect();
    }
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
