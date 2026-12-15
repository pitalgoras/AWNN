/**
 * Unit checks without a test framework, so the same list runs in vitest
 * (cases.test.ts) and on the phone (Self-check on the page). A case throws to fail.
 */
import { clipStart, ctxTimeAt, nextBeat, positionAt, punchInWhilePlaying } from '../../src/audio/time/timeline';
import { buildDelayProbe, buildToneProbe, describeReach, measureDelay, tonesHeard, TONES_HZ } from './analysis';

export interface Case { name: string; run: () => void }

function near(actual: number, expected: number, within: number, what = 'value') {
  if (!(Math.abs(actual - expected) <= within)) throw new Error(`${what}: ${actual}, expected ${expected} ±${within}`);
}
function same(actual: unknown, expected: unknown) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error(`${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`);
}

const SR = 48000;

/** Repeatable noise. */
function noise(n: number, level: number, seed = 1) {
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) { seed = (seed * 48271) % 2147483647; out[i] = level * ((seed / 2147483647) * 2 - 1); }
  return out;
}
/** What a microphone would record: the probe, late and quiet, in a noisy room. */
function record(probe: Float32Array, delayMs: number, gain: number, noiseLevel: number, sr = SR) {
  const out = noise(Math.round(sr * 5), noiseLevel);
  const d = Math.round((delayMs / 1000) * sr);
  for (let i = 0; i < probe.length && i + d < out.length; i++) out[i + d] += gain * probe[i];
  return out;
}
function finds(recording: Float32Array, delayMs: number, within: number, sr = SR) {
  const r = measureDelay(recording, sr);
  if (!r.ok) throw new Error(`not heard (${r.heard} of ${r.total})`);
  near(r.delayMs, delayMs, within, 'delay');
}

export const CASES: Case[] = [
  ...[[12, 48000], [180, 48000], [310, 44100], [900, 48000]].map(([ms, sr]) => ({
    name: `measures a delay of ${ms} ms at ${sr / 1000} kHz`,
    run: () => finds(record(buildDelayProbe(sr, 0.3), ms, 0.1, 0.005, sr), ms, 0.1, sr),
  })),
  {
    name: 'is not fooled by an echo',
    run: () => {
      const probe = buildDelayProbe(SR, 0.3);
      const echo = record(probe, 235, 0.05, 0);
      finds(record(probe, 200, 0.1, 0.002).map((v, i) => v + echo[i]), 200, 0.5);
    },
  },
  ...[500, 1200].map((ms) => ({
    name: `copes with a speaker that sleeps through the first ${ms} ms`,
    run: () => {
      const probe = buildDelayProbe(SR, 0.3);
      probe.fill(0, 0, Math.round((ms / 1000) * SR));
      finds(record(probe, 320, 0.1, 0.002), 320, 0.1);
    },
  })),
  {
    name: 'copes with a Bluetooth gate that cuts the start of sounds',
    run: () => {
      const probe = buildDelayProbe(SR, 0.3);
      const gated = probe.slice();
      let silent = 960;
      for (let i = 0; i < probe.length; i++) {
        if (probe[i] === 0) { silent++; continue; }
        if (silent > 900) gated.fill(0, i, i + 960); // 20 ms
        silent = 0;
      }
      finds(record(gated, 250, 0.1, 0.002), 250, 1);
    },
  },
  {
    name: 'reports "not heard" in noise and in silence',
    run: () => {
      for (const seed of [1, 2, 3]) same(measureDelay(noise(SR * 4, 0.1, seed), SR).ok, false);
      same(measureDelay(new Float32Array(SR * 4), SR).ok, false);
    },
  },
  {
    name: 'refuses a sound that was mostly removed',
    run: () => {
      const probe = buildDelayProbe(SR, 0.3);
      probe.fill(0, Math.round(SR * 2.3)); // after the second chirp
      same(measureDelay(record(probe, 150, 0.1, 0.003), SR).ok, false);
    },
  },
  {
    name: 'recognises full sound and phone-call sound',
    run: () => {
      same(tonesHeard(record(buildToneProbe(SR, 0.3), 200, 0.1, 0.003), SR, 200), TONES_HZ);
      same(tonesHeard(noise(SR * 4, 0.05), SR, 200), []);
      same([[], [500, 3000], [500, 6500], TONES_HZ].map((t) => describeReach(t).split(': ').pop()), ['no tones heard', 'like an old phone call', 'like a modern call', 'full sound']);
    },
  },
  {
    name: 'timeline: clicks fall exactly on the tracks\' beats',
    run: () => {
      const base = { ctxTime: 10, position: 0 };
      same(nextBeat(base, 0, 120, 4, SR), { frame: 10 * SR, beatIndex: 0 });
      same(nextBeat(base, 0.6, 120, 4, SR), { frame: 11 * SR, beatIndex: 2 });
      near(ctxTimeAt(base, positionAt(base, 12.34)), 12.34, 1e-9);
    },
  },
  {
    name: 'timeline: a clip lands where it was captured',
    run: () => {
      same(punchInWhilePlaying({ ctxTime: 10, position: -2 }, 10.5), { ctxTime: 12, position: 0 });
      near(clipStart(4, 10 * SR, 9.5 * SR, SR, 100), 3.4, 1e-9);
      near(clipStart(4, 10 * SR, 9.9 * SR, SR, 0) + 0.1, clipStart(4, 10 * SR, 9.5 * SR, SR, 0) + 0.5, 1e-9);
    },
  },
];
