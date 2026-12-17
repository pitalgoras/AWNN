/**
 * The output delay the browser reports, made steady enough to draw with.
 *
 * On a Samsung A14 (Brave, Chromium 158, Bluetooth earbuds in music mode) `outputLatency`
 * reads about 21 ms for about 960 ms, then about 240 ms for 16 to 50 ms, every second. A
 * playhead that subtracts each reading leaps back 0.2 s for a frame or two once a second
 * (devhistory §AO). With the microphone open the same earbuds report a steady 270 to 290 ms,
 * so the brief high readings look like the real one. Kept: the highest reading of the last
 * two seconds, which always includes one of them. A real change of route still gets through,
 * within two seconds.
 *
 * Still only what the browser reports: a hint, never a measurement (`latencyComp.ts`).
 */

const WINDOW_MS = 2000;
/** The high readings last 16 to 50 ms: sampled more often than that, also when nothing draws. */
const SAMPLE_MS = 10;

/** Keeps the highest of the readings of the last `windowMs`. Pure, for tests. */
export class SteadyLatency {
  private readings: { at: number; value: number }[] = [];

  constructor(private readonly windowMs = WINDOW_MS) {}

  /** Adds a reading (any unit) taken at `atMs` and returns the steady value. */
  add(atMs: number, value: number): number {
    this.readings.push({ at: atMs, value });
    while (this.readings.length > 1 && this.readings[0].at < atMs - this.windowMs) this.readings.shift();
    return this.value;
  }

  get value(): number {
    return this.readings.reduce((top, r) => Math.max(top, r.value), 0);
  }
}

interface Watch { steady: SteadyLatency; timer: ReturnType<typeof setInterval> }
const watches = new WeakMap<BaseAudioContext, Watch>();

const reported = (ctx: BaseAudioContext) => (ctx as AudioContext & { outputLatency?: number }).outputLatency || 0;

/**
 * The steady output delay of `ctx`, in seconds. The first call starts sampling it in the
 * background; it stops when the context is closed.
 */
export function steadyOutputLatency(ctx: BaseAudioContext): number {
  let watch = watches.get(ctx);
  if (!watch) {
    const steady = new SteadyLatency();
    const timer = setInterval(() => {
      if (ctx.state === 'closed') { clearInterval(timer); watches.delete(ctx); return; }
      steady.add(performance.now(), reported(ctx));
    }, SAMPLE_MS);
    watch = { steady, timer };
    watches.set(ctx, watch);
  }
  return watch.steady.add(performance.now(), reported(ctx));
}
