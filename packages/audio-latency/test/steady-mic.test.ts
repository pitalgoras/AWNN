import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { extraDelay, openSteadyMicrophone, StallWatch, STALL_MS } from '../src/steady-mic';

describe('StallWatch', () => {
  /** Runs both clocks for `ms`; the engine moves in bursts of 40 ms, as with Bluetooth. */
  const run = (w: StallWatch, from: number, ms: number, lost: number) => {
    for (let t = from; t < from + ms; t += 50) w.sample(t, Math.floor((t - lost) / 40) * 40);
  };
  it('ignores an engine that only renders in bursts', () => {
    const w = new StallWatch();
    run(w, 0, 60000, 0);
    expect(w.lostMs).toBeLessThan(STALL_MS);
  });
  it('measures how long the engine stood still, and remembers it', () => {
    for (const stall of [34, 78, 125, 179]) {
      const w = new StallWatch();
      run(w, 0, 2000, 0);
      run(w, 2000, 30000, stall);
      expect(Math.abs(w.lostMs - stall)).toBeLessThan(15);
      expect(w.lostMs).toBeGreaterThan(STALL_MS);
    }
  });
});

describe('extraDelay', () => {
  it('is the length of the stall while the queue has room', () => {
    expect(extraDelay(5, 40, 5)).toBe(0);
    expect(extraDelay(100, 40, 5)).toBe(100); // Samsung A14: 40 ms blocks, room for 240
    expect(extraDelay(51, 10, 10.7)).toBe(51); // measured in Chromium on Linux
  });
  it('does not guess once the queue may be full', () => {
    expect(extraDelay(179, 40, 5)).toBeNull();
    expect(extraDelay(100, 10, 10.7)).toBeNull();
    expect(extraDelay(100, undefined, 5)).toBeNull();
  });
});

describe('openSteadyMicrophone', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  /** An engine that stands still `stalls[n]` ms after the nth opening. */
  function device(userAgent: string, stalls: number[]) {
    const opened: { stopped: boolean }[] = [];
    let lost = 0;
    const t0 = performance.now();
    const ctx = {
      state: 'running', sampleRate: 48000, outputLatency: 0.02,
      get currentTime() { return (performance.now() - t0 - lost) / 1000; },
      createMediaStreamSource: () => ({ disconnect: () => undefined }),
    };
    vi.stubGlobal('navigator', {
      userAgent,
      mediaDevices: {
        enumerateDevices: async () => [{ kind: 'audioinput', label: 'Mic', deviceId: 'm', groupId: '' }],
        getUserMedia: async () => {
          const me = { stopped: false };
          const stall = stalls[opened.push(me) - 1] ?? 0;
          if (stall) setTimeout(() => { lost += stall; ctx.outputLatency = ctx.outputLatency > 0.1 ? 0.02 : 0.28; }, 700);
          return { getAudioTracks: () => [{ getSettings: () => ({ deviceId: 'm' }) }], getTracks: () => [{ stop: () => { me.stopped = true; } }] };
        },
      },
    });
    return { ctx: ctx as unknown as AudioContext, opened, stall: (ms: number) => { lost += ms; } };
  }
  async function open(d: ReturnType<typeof device>) {
    const connect = vi.fn();
    const mic = openSteadyMicrophone(d.ctx, { processing: false }, connect);
    await vi.advanceTimersByTimeAsync(20000);
    return { mic: await mic, connect };
  }

  it('opens once on a computer whose engine keeps going', async () => {
    const d = device('Chrome/158', []);
    const { mic, connect } = await open(d);
    expect(d.opened).toHaveLength(1);
    expect(connect).toHaveBeenCalledTimes(1);
    expect(mic.hasStalled()).toBe(false);
  });
  it('opens again after a stall, and leaves only the last one open', async () => {
    const d = device('Chrome/158', [125]);
    const { mic } = await open(d);
    expect(d.opened.map((o) => o.stopped)).toEqual([true, false]);
    expect(mic.hasStalled()).toBe(false);
  });
  it('always opens twice on Android', async () => {
    const d = device('Android 15; Chrome/158', []);
    await open(d);
    expect(d.opened.map((o) => o.stopped)).toEqual([true, false]);
  });
  it('gives up after a few tries rather than never recording', async () => {
    const d = device('Android 15; Chrome/158', [100, 100, 100, 100, 100]);
    const { mic } = await open(d);
    expect(d.opened).toHaveLength(4);
    expect(mic.hasStalled()).toBe(true);
  });
  it('notices a stall later on, and stops watching when closed', async () => {
    const d = device('Chrome/158', []);
    const { mic } = await open(d);
    d.stall(60);
    await vi.advanceTimersByTimeAsync(1000);
    expect(mic.hasStalled()).toBe(true);
    expect(mic.extraMs()).toBeNull(); // 60 ms is more than half of a queue of unknown size
    mic.close();
    expect(d.opened[0].stopped).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });
});
