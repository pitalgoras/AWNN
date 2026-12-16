/**
 * Unit checks without a test framework, so the same list runs in vitest
 * (cases.test.ts) and on the phone (Self-check on the page). A case throws to fail.
 */
import { buildDelayProbe, buildToneProbe, describeReach, measureDelay, micFromTaps, tonesHeard, TONES_HZ } from './analysis';
import { boxTest, type SoundSource } from './box-test';
import { KINDS, PERIOD, type Kind } from './coded';
import { afterConnection, largestChange, type RestartKind } from './restart-test';

export interface Case { name: string; run: () => void | Promise<void> }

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
    name: 'measures a very faint microphone',
    run: () => finds(record(buildDelayProbe(SR, 0.3), 240, 0.003, 0.0005), 240, 0.2),
  },
  {
    name: 'tells which microphone hears taps, however faint',
    run: () => {
      same(micFromTaps({ quiet: 0.001, phone: 0.009, headphones: 0.002 }), 'phone');
      same(micFromTaps({ quiet: 0.01, phone: 0.02, headphones: 0.3 }), 'headphones');
      same(micFromTaps({ quiet: 0.001, phone: 0.009, headphones: 0.0056 }), 'unclear');
      same(micFromTaps({ quiet: 0.005, phone: 0.009, headphones: null }), 'none'); // broken phone microphone
      same(micFromTaps({ quiet: 0, phone: 0, headphones: 0 }), 'none');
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
    name: 'restart test: says which step moved the delay',
    run: () => {
      const r = (after: RestartKind, delayMs: number | null) => ({ after, delayMs, confidence: 9, hints: { output: 0 } });
      same(largestChange([r('engine', 611), r('nothing', 611), r('microphone', 484), r('microphone', 486), r('engine', null), r('microphone', 500)]), { nothing: 0, microphone: 127 });
      same(afterConnection([r('engine', 611), r('connection', 465), r('microphone', 484), r('connection', 466)]), { lowest: 465, highest: 466 });
      same(afterConnection([r('engine', 611), r('connection', 465)]), null);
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
    name: 'box test: finds earbuds far below the noise of handling them',
    run: async () => {
      const r = await simulatedBox({ delayMs: 283, below: 24, hears: () => 1 });
      if (!r.ok) throw new Error(`not found (${r.measured?.confidence.toFixed(2)})`);
      near(r.delayMs!, 283, 1, 'delay');
    },
  },
];

/** Too slow for a phone: vitest only. */
export const SLOW_CASES: Case[] = [
  {
    name: 'box test: gives no number when nothing gets through',
    run: async () => same((await simulatedBox({ delayMs: 283, below: 24, hears: () => 0 })).ok, false),
  },
  {
    name: 'box test: changes to bursts when the earbuds remove steady hiss',
    run: async () => {
      const r = await simulatedBox({ delayMs: 412, below: 16, hears: (kind) => (kind === 'steady hiss' ? 0 : 1) });
      same(r.kind !== 'steady hiss', true);
      same(r.ok, true);
      near(r.delayMs!, 412, 1, 'delay');
    },
  },
  {
    name: 'box test: refuses a delay that moved between measuring and confirming',
    run: async () => same((await simulatedBox({ delayMs: 300, below: 10, hears: () => 1, jumpMs: 40 })).ok, false),
  },
];

/** Rustling and knocks while somebody handles the box. Loudness 1 on average. */
function handling(rnd: () => number): Float32Array {
  const x = new Float32Array(PERIOD);
  let low = 0, power = 0;
  for (let i = 0; i < PERIOD; i++) { low = 0.97 * low + (rnd() * 2 - 1); x[i] = 0.12 * low; }
  for (let k = 0; k < 14; k++) {
    const at = Math.floor(rnd() * (PERIOD - 7200)), loud = Math.exp(0.1 + 1.4 * rnd()), decay = 30 + 90 * rnd();
    const tones = [0, 1, 2].map(() => 2 * Math.PI * (150 + 3800 * rnd()));
    for (let i = 0; i < 7200; i++) for (const w of tones) x[at + i] += 0.5 * loud * Math.exp((-i / SR) * decay) * Math.sin((w * i) / SR);
  }
  for (const v of x) power += v * v;
  const scale = 1 / Math.sqrt(power / PERIOD);
  return x.map((v) => v * scale);
}

/** Runs the real box test on an imaginary pair of earbuds, `below` dB under the handling noise. */
function simulatedBox({ delayMs, below, hears, jumpMs = 0 }: { delayMs: number; below: number; hears: (kind: Kind) => number; jumpMs?: number }) {
  let seed = 4242;
  const rnd = () => { seed = (seed * 48271) % 2147483647; return seed / 2147483647; };
  const source: SoundSource = {
    sampleRate: SR,
    async repeat(code, _volume, signal, onPeriod) {
      let power = 0;
      for (const v of code) power += v * v;
      // One sound per kind while exploring, then the measurement and its confirmation.
      const turn = ++sounds;
      const gain = (turn <= KINDS.length ? hears(KINDS[turn - 1]) : Math.max(...KINDS.map(hears))) * 10 ** (-below / 20) / Math.sqrt(power / PERIOD);
      const lag = Math.round(((delayMs + (turn === KINDS.length + 2 ? jumpMs : 0)) / 1000) * SR);
      for (let done = false; !done && !signal.aborted;) {
        const rec = handling(rnd);
        for (let i = 0; i < PERIOD; i++) rec[i] += gain * code[(i - lag + PERIOD) % PERIOD];
        done = await onPeriod(rec);
      }
    },
  };
  let sounds = 0;
  return boxTest(source, 1, new AbortController().signal);
}
