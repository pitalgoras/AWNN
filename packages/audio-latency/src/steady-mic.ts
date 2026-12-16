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
  /** The engine stood still since this microphone was opened: the delay has grown. */
  hasStalled(): boolean;
  /**
   * How much the delay has grown, in ms, or null if that cannot be told: the queue may be
   * full, and then it grew by less than the engine stood still. Open the microphone again.
   */
  extraMs(): number | null;
  close(): void;
}

/**
 * What a stall has added to the delay. Chromium's queue holds six reads, and a stall adds
 * its own length until it is full; half of its room is taken as certain.
 */
export function extraDelay(lostMs: number, blockMs: number | undefined, batchMs: number): number | null {
  if (lostMs <= STALL_MS) return 0;
  const block = blockMs || 10;
  const room = 6 * Math.max(1, Math.ceil(batchMs / block)) * block;
  return lostMs <= room / 2 ? lostMs : null;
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
      extraMs: () => {
        const settings = stream.getAudioTracks()[0]?.getSettings() as (MediaTrackSettings & { latency?: number }) | undefined;
        return extraDelay(watch.lostMs, settings?.latency && settings.latency * 1000, (ctx.baseLatency || 0) * 1000);
      },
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
