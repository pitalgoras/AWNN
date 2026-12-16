/**
 * Finding a known pattern in a recording that is mostly something else: earbuds that
 * barely hear each other while somebody handles the box they are in.
 *
 * The sound repeats one random pattern. Every repetition is added to the previous ones,
 * so the pattern grows and everything else averages out. Loud knocks are levelled
 * first: a knock may spoil the moment it lasts, not the whole measurement.
 */
import { fft } from './analysis';

/** Samples per repetition (about 2.7 s at 48 kHz), longer than any delay looked for. */
export const PERIOD = 131072;
export const MAX_LAG_S = 1.2;
/** Repetitions added sample by sample; beyond that only their strength is, so that slow clock drift does no harm. */
const GROUP = 3;

/** Earbuds may treat these very differently: steady hiss can be removed as noise, bursts look more like speech. */
export const KINDS = ['steady hiss', 'on/off hiss', 'chirps'] as const;
export type Kind = (typeof KINDS)[number];

/** Edges in Hz. Calls pass up to about 3.4 kHz (old) or 7 kHz (modern). */
export const BANDS: readonly (readonly [number, number])[] = [[300, 900], [900, 1800], [1800, 3400], [3400, 7000], [7000, 12000]];
export const ALL_BANDS = BANDS.map((_, i) => i);

function random(seed: number) {
  let s = (seed * 7919) % 2147483647 || 1;
  return () => { s = (s * 48271) % 2147483647; return s / 2147483647; };
}

/** One repetition, loudest sample 1. It loops without a seam. The same seed gives the same sound. */
export function buildCode(kind: Kind, seed: number, sr: number, bands = ALL_BANDS): Float32Array {
  const rnd = random(seed);
  const out = new Float32Array(PERIOD);
  if (kind === 'chirps') {
    const n = Math.round(0.08 * sr), slots = 12;
    for (let s = 0; s < slots; s++) {
      const at = Math.floor(((s + 0.6 * rnd()) * PERIOD) / slots);
      for (const b of bands) {
        const [lo, hi] = BANDS[b], up = rnd() < 0.5, phase0 = 2 * Math.PI * rnd();
        for (let i = 0; i < n; i++) {
          const t = i / sr, from = up ? lo : hi, slope = ((up ? hi - lo : lo - hi) * sr) / n;
          out[(at + i) % PERIOD] += (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n)) * Math.sin(phase0 + 2 * Math.PI * (from * t + (slope * t * t) / 2));
        }
      }
    }
  } else {
    const re = new Float64Array(PERIOD), im = new Float64Array(PERIOD);
    for (const b of bands) {
      const lo = Math.ceil((BANDS[b][0] * PERIOD) / sr), hi = Math.floor((BANDS[b][1] * PERIOD) / sr);
      for (let k = lo; k < hi; k++) {
        const a = 1 / Math.sqrt(hi - lo), p = 2 * Math.PI * rnd(); // every band equally strong
        re[k] = a * Math.cos(p); im[k] = a * Math.sin(p);
      }
    }
    fft(re, im, true);
    out.set(re);
    if (kind === 'on/off hiss') {
      const chips = 52, fade = 0.01 * sr; // about 50 ms each
      const on = Array.from({ length: chips }, () => rnd() < 0.5);
      for (let i = 0; i < PERIOD; i++) {
        const pos = (i * chips) / PERIOD, c = Math.floor(pos), into = ((pos - c) * PERIOD) / chips;
        const was = on[(c + chips - 1) % chips] ? 1 : 0, is = on[c] ? 1 : 0;
        out[i] *= was + (is - was) * Math.min(1, into / fade);
      }
    }
  }
  let max = 0;
  for (const v of out) max = Math.max(max, Math.abs(v));
  return out.map((v) => v / max);
}

/** Evens out loudness over 20 ms stretches. */
function level(x: Float64Array, sr: number) {
  const n = x.length, half = Math.round(0.01 * sr);
  let sum = 0;
  for (let i = -half; i <= half; i++) sum += x[(i + n) % n] ** 2;
  const gain = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    gain[i] = 1 / Math.sqrt(Math.max(sum, 1e-20) / (2 * half + 1));
    sum += x[(i + half + 1) % n] ** 2 - x[(i - half + n) % n] ** 2;
  }
  let power = 0;
  for (let i = 0; i < n; i++) { power += x[i] * x[i]; }
  if (power < 1e-16 * n) { x.fill(0); return; } // silence stays silence
  for (let i = 0; i < n; i++) x[i] *= gain[i];
}

export interface Finding {
  delayMs: number;
  /** Strength of the best delay against the next best elsewhere. Noise alone stays close to 1. */
  confidence: number;
}

interface Spectrum { re: Float64Array; im: Float64Array }

export class Detector {
  private readonly ref: Spectrum;
  private groups: Spectrum[] = [];
  private current: Spectrum | null = null;
  private inCurrent = 0;
  private readonly edges: [number, number][];

  constructor(code: Float32Array, private readonly sr: number) {
    this.ref = { re: new Float64Array(code), im: new Float64Array(PERIOD) };
    fft(this.ref.re, this.ref.im);
    this.edges = BANDS.map(([lo, hi]) => [Math.ceil((lo * PERIOD) / sr), Math.min(PERIOD / 2, Math.floor((hi * PERIOD) / sr))]);
  }

  /** Adds one repetition: PERIOD samples, starting a whole number of periods after the sound was scheduled. */
  add(period: Float32Array) {
    const re = new Float64Array(period), im = new Float64Array(PERIOD);
    fft(re, im);
    this.current ??= { re: new Float64Array(PERIOD), im: new Float64Array(PERIOD) };
    for (const [lo, hi] of this.edges) {
      const a = new Float64Array(PERIOD), b = new Float64Array(PERIOD);
      for (let k = lo; k < hi; k++) { a[k] = re[k]; b[k] = im[k]; a[PERIOD - k] = re[k]; b[PERIOD - k] = -im[k]; }
      fft(a, b, true);
      level(a, this.sr);
      b.fill(0);
      fft(a, b);
      for (let k = lo; k < hi; k++) { this.current.re[k] += a[k]; this.current.im[k] += b[k]; }
    }
    if (++this.inCurrent === GROUP) { this.groups.push(this.match(this.current)); this.current = null; this.inCurrent = 0; }
  }

  /** Cross-spectrum with the pattern, flattened so that no single frequency dominates. */
  private match(x: Spectrum): Spectrum {
    const out: Spectrum = { re: new Float64Array(PERIOD), im: new Float64Array(PERIOD) };
    for (const [lo, hi] of this.edges) {
      let mean = 0, refMean = 0;
      for (let k = lo; k < hi; k++) { mean += Math.hypot(x.re[k], x.im[k]); refMean += Math.hypot(this.ref.re[k], this.ref.im[k]); }
      mean /= hi - lo; refMean /= hi - lo;
      if (mean === 0 || refMean === 0) continue;
      for (let k = lo; k < hi; k++) {
        const g = 1 / (Math.max(Math.hypot(x.re[k], x.im[k]), 0.3 * mean) * refMean);
        out.re[k] = g * (x.re[k] * this.ref.re[k] + x.im[k] * this.ref.im[k]);
        out.im[k] = g * (x.im[k] * this.ref.re[k] - x.re[k] * this.ref.im[k]);
      }
    }
    return out;
  }

  /** Best delay so far, using only these bands. */
  find(bands = ALL_BANDS): Finding {
    const maxLag = Math.round(MAX_LAG_S * this.sr);
    const power = new Float64Array(maxLag + 1);
    const all = this.current ? [...this.groups, this.match(this.current)] : this.groups;
    for (const s of all) {
      const re = new Float64Array(PERIOD), im = new Float64Array(PERIOD);
      for (const b of bands) {
        const [lo, hi] = this.edges[b];
        re.set(s.re.subarray(lo, hi), lo);
        im.set(s.im.subarray(lo, hi), lo);
      }
      fft(re, im, true);
      for (let i = 0; i <= maxLag; i++) power[i] += re[i] * re[i] + im[i] * im[i];
    }
    let lag = 0;
    for (let i = 1; i <= maxLag; i++) if (power[i] > power[lag]) lag = i;
    const apart = Math.round(0.012 * this.sr); // the same sound, echoes of the box included
    let next = 0;
    for (let i = 0; i <= maxLag; i++) if (Math.abs(i - lag) > apart && power[i] > next) next = power[i];
    return { delayMs: (lag / this.sr) * 1000, confidence: next > 0 ? Math.sqrt(power[lag] / next) : 0 };
  }
}
