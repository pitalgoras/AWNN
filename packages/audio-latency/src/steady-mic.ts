/**
 * Opens a microphone so that its delay is the same every time.
 *
 * Chromium keeps a queue between the microphone and Web Audio. When the sound route
 * changes, the audio engine stands still while the queue fills, and it never empties
 * again: on a Samsung A14 that left 34 to 179 ms of extra delay after the first
 * opening. Opened again once the route has settled, the same microphone was within 7 ms
 * in every test. (Building only a new connection also drops the extra delay, but then
 * it varied by one 40 ms block.) See docs/webaudio-quirks.
 */
import { openMicrophone, type AudioSetup, type OpenOptions } from './setup';

const SAMPLE_MS = 50;
/** The engine renders in bursts, so its clock is only judged over a stretch of time. */
const WINDOW = 10;
/** Less than this is the clocks' own unrest. */
export const STALL_MS = 12;

/**
 * Notices when the audio engine stood still: its clock falls behind the system's. That
 * is what the queue has gained, up to its size.
 */
export class StallWatch {
  private behind: number[] = [];
  private base: number | null = null;

  /** Call regularly with both clocks, in ms. */
  sample(systemMs: number, engineMs: number) {
    this.behind.push(systemMs - engineMs);
    if (this.behind.length > WINDOW) this.behind.shift();
    if (this.base === null && this.behind.length === WINDOW) this.base = Math.min(...this.behind);
  }

  /** How long the engine has stood still since the start, in ms. 0 until enough is known. */
  get lostMs(): number {
    if (this.base === null) return 0;
    return Math.max(0, Math.min(...this.behind) - this.base);
  }
}

export interface SteadyMic {
  stream: MediaStream;
  source: MediaStreamAudioSourceNode;
  setup: AudioSetup;
  /** The engine stood still since this microphone was opened: the delay has grown. Open it again. */
  hasStalled(): boolean;
  close(): void;
}

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const isAndroid = () => /Android/i.test(navigator.userAgent);

async function openOnce(ctx: AudioContext, options: OpenOptions, connect: (source: MediaStreamAudioSourceNode) => void): Promise<SteadyMic> {
  // Watching starts first: the route may change while the microphone is being opened.
  const watch = new StallWatch();
  const look = () => { if (ctx.state === 'running') watch.sample(performance.now(), ctx.currentTime * 1000); };
  const timer = setInterval(look, SAMPLE_MS);
  try {
    const { stream, setup } = await openMicrophone({ ...options, sampleRate: ctx.sampleRate });
    const source = ctx.createMediaStreamSource(stream);
    connect(source);
    return {
      stream, source, setup,
      hasStalled: () => watch.lostMs > STALL_MS,
      close: () => { clearInterval(timer); source.disconnect(); stream.getTracks().forEach((t) => t.stop()); },
    };
  } catch (e) { clearInterval(timer); throw e; }
}

/** Waits until the reported route has not changed for a second (4 s at most). */
async function routeSettled(ctx: AudioContext) {
  let last = ctx.outputLatency || 0, quiet = 0;
  for (let t = 0; t < 4000 && quiet < 1000; t += 100) {
    await wait(100);
    const now = ctx.outputLatency || 0;
    // Within one route it wanders by about 20 ms.
    if (Math.abs(now - last) > 0.04) { quiet = 0; last = now; } else quiet += 100;
  }
}

/**
 * `connect` is called with each new source, and may be called more than once. Always
 * opens twice on Android, where opening a microphone usually changes the route;
 * elsewhere only if the engine stood still.
 */
export async function openSteadyMicrophone(ctx: AudioContext, options: OpenOptions, connect: (source: MediaStreamAudioSourceNode) => void): Promise<SteadyMic> {
  let mic = await openOnce(ctx, options, connect);
  for (let again = 0; again < 3; again++) {
    await routeSettled(ctx);
    if (!mic.hasStalled() && !(again === 0 && isAndroid())) break;
    mic.close();
    mic = await openOnce(ctx, options, connect);
  }
  return mic;
}
