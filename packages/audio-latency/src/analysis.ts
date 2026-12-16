/**
 * Signal analysis for the device check. Pure functions; the checks in cases.ts run
 * both in vitest and on the phone itself.
 *
 * The probe stays inside 700-3300 Hz, so it also gets through Bluetooth call audio
 * (8 kHz sampling). A tone before it wakes the earbuds and opens their noise gate.
 */

const CHIRP_S = 0.06;
const CHIRP_FROM_HZ = 700;
const CHIRP_TO_HZ = 3300;
/** Irregular, so that only one delay lines all the chirps up. */
const CHIRP_AT_S = [0, 0.26, 0.57, 0.81, 1.18, 1.46];
/** Bluetooth speakers sleep when idle and swallow roughly the first 0.5 s of sound. */
const WAKE_S = 1.5;
const WAKE_GAP_S = 0.25;
const TAIL_S = 0.1;
/** Longest delay looked for. */
export const MAX_DELAY_S = 1.2;

/** How well one chirp must match (0-1) to count as heard. Noise alone stays near 0.2. */
const MIN_MATCH = 0.35;
const MIN_CHIRPS = 4;
const AGREE_MS = 2;

export interface DelayResult {
  ok: boolean;
  /** Median delay over the chirps that agree. */
  delayMs: number;
  /** Largest distance from the median among them. */
  spreadMs: number;
  heard: number;
  total: number;
  /** Typical match of the chirps, 0-1, also when not heard: tells faint from absent. */
  match: number;
}

/** A chirp and its 90° partner, so a match does not depend on phase. */
function chirpPair(sr: number): [Float32Array, Float32Array] {
  const n = Math.round(CHIRP_S * sr);
  const sin = new Float32Array(n);
  const cos = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const phase = 2 * Math.PI * (CHIRP_FROM_HZ * t + ((CHIRP_TO_HZ - CHIRP_FROM_HZ) * t * t) / (2 * CHIRP_S));
    const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1));
    sin[i] = w * Math.sin(phase);
    cos[i] = w * Math.cos(phase);
  }
  return [sin, cos];
}

const chirpOffsets = (sr: number) => CHIRP_AT_S.map((t) => Math.round((WAKE_S + WAKE_GAP_S + t) * sr));

/** A plain tone that wakes the speaker. What follows it is heard from its start. */
export function buildWakeTone(sr: number, amplitude: number): Float32Array {
  const wake = Math.round(WAKE_S * sr);
  const out = new Float32Array(wake);
  const fade = Math.round(0.05 * sr);
  for (let i = 0; i < wake; i++) {
    const env = Math.min(1, i / fade, (wake - i) / fade);
    out[i] = 0.5 * amplitude * env * Math.sin((2 * Math.PI * 440 * i) / sr);
  }
  return out;
}

export function buildDelayProbe(sr: number, amplitude: number): Float32Array {
  const offsets = chirpOffsets(sr);
  const [chirp] = chirpPair(sr);
  const out = new Float32Array(offsets[offsets.length - 1] + chirp.length + Math.round(TAIL_S * sr));
  out.set(buildWakeTone(sr, amplitude));
  for (const at of offsets) for (let i = 0; i < chirp.length; i++) out[at + i] = amplitude * chirp[i];
  return out;
}

/** In-place radix-2 FFT. `inverse` does not scale. */
export function fft(re: Float64Array, im: Float64Array, inverse = false) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  // One table of twiddles, and blocks in memory order: phones are slow otherwise.
  const cos = new Float64Array(n >> 1), sin = new Float64Array(n >> 1);
  for (let k = 0; k < n >> 1; k++) {
    cos[k] = Math.cos((2 * Math.PI * k) / n);
    sin[k] = (inverse ? 1 : -1) * Math.sin((2 * Math.PI * k) / n);
  }
  for (let half = 1, step = n >> 1; half < n; half <<= 1, step >>= 1) {
    for (let start = 0; start < n; start += 2 * half) {
      for (let k = 0, t = 0; k < half; k++, t += step) {
        const a = start + k, b = a + half;
        const xr = re[b] * cos[t] - im[b] * sin[t], xi = re[b] * sin[t] + im[b] * cos[t];
        re[b] = re[a] - xr; im[b] = im[a] - xi;
        re[a] += xr; im[a] += xi;
      }
    }
  }
}

/**
 * Delay from the probe being scheduled to it arriving in the recording.
 * `recording[0]` is the frame at which the probe was scheduled to start.
 */
export function measureDelay(recording: Float32Array, sr: number): DelayResult {
  const offsets = chirpOffsets(sr);
  const total = offsets.length;
  const none: DelayResult = { ok: false, delayMs: 0, spreadMs: 0, heard: 0, total, match: 0 };
  const [sin, cos] = chirpPair(sr);
  const len = sin.length;
  const maxLag = Math.round(MAX_DELAY_S * sr);

  let size = 1;
  while (size < Math.max(recording.length, offsets[total - 1] + len + maxLag)) size <<= 1;
  const hz = sr / size;
  const inBand = (k: number) => k * hz > CHIRP_FROM_HZ - 200 && k * hz < CHIRP_TO_HZ + 200;

  // Keep only the probe's band of the recording (rumble and hiss out).
  const re = new Float64Array(size), im = new Float64Array(size);
  re.set(recording);
  fft(re, im);
  for (let k = 0; k < size; k++) if (!inBand(Math.min(k, size - k))) re[k] = im[k] = 0;
  const band = re.slice(), bandIm = im.slice();
  fft(band, bandIm, true);
  for (let i = 0; i < size; i++) band[i] /= size;

  // Coarse delay: match the whole train. Positive frequencies only, so that the
  // magnitude is the envelope of the match and not its oscillation.
  const tr = new Float64Array(size), ti = new Float64Array(size);
  for (const at of offsets) for (let i = 0; i < len; i++) tr[at + i] = sin[i];
  fft(tr, ti);
  for (let k = 0; k < size; k++) {
    if (k > size / 2) { re[k] = im[k] = 0; continue; }
    const r = re[k] * tr[k] + im[k] * ti[k], i = im[k] * tr[k] - re[k] * ti[k];
    re[k] = r; im[k] = i;
  }
  fft(re, im, true);
  let coarse = 0, best = 0;
  for (let lag = 0; lag <= maxLag; lag++) {
    const m = re[lag] * re[lag] + im[lag] * im[lag];
    if (m > best) { best = m; coarse = lag; }
  }
  if (best === 0) return none;

  // Each chirp on its own, close to the coarse delay.
  const reach = Math.round(0.01 * sr);
  let norm = 0;
  for (let i = 0; i < len; i++) norm += sin[i] * sin[i];
  const lags: number[] = [], matches: number[] = [];
  for (const at of offsets) {
    let top = 0, topLag = 0;
    for (let lag = Math.max(0, coarse - reach); lag <= coarse + reach; lag++) {
      let s = 0, c = 0, e = 0;
      for (let i = 0; i < len; i++) {
        const x = band[at + lag + i] || 0;
        s += x * sin[i]; c += x * cos[i]; e += x * x;
      }
      const match = e > 1e-12 ? Math.sqrt((s * s + c * c) / (e * norm)) : 0;
      if (match > top) { top = match; topLag = lag; }
    }
    matches.push(top);
    if (top >= MIN_MATCH) lags.push((topLag / sr) * 1000);
  }
  const median = (v: number[]) => [...v].sort((a, b) => a - b)[v.length >> 1];
  none.match = median(matches);
  if (lags.length === 0) return none;
  const middle = median(lags);
  const agree = lags.filter((l) => Math.abs(l - middle) <= AGREE_MS);
  if (agree.length < MIN_CHIRPS) return { ...none, heard: agree.length };
  const delayMs = median(agree);
  return { ok: true, delayMs, spreadMs: Math.max(...agree.map((l) => Math.abs(l - delayMs))), heard: agree.length, total, match: none.match };
}

/** Steady hiss in the probe's band that loops without a seam, for finding the right spot. */
export function buildSteadySound(sr: number, amplitude: number): Float32Array {
  const out = new Float32Array(sr); // whole Hz in one second: no seam
  const tones = 40;
  for (let k = 0; k < tones; k++) {
    const f = Math.round(CHIRP_FROM_HZ + ((CHIRP_TO_HZ - CHIRP_FROM_HZ) * k) / (tones - 1));
    const phase = k * k * 2.4; // spreads the peaks
    for (let i = 0; i < sr; i++) out[i] += Math.sin((2 * Math.PI * f * i) / sr + phase);
  }
  const max = out.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
  return out.map((v) => (v * amplitude) / max);
}

export interface Taps { quiet: number; phone: number; headphones: number | null }

/**
 * Which microphone hears the taps. Levels are compared with the quiet before them, not
 * with a fixed limit: unprocessed phone microphones can be very faint. 'none': it
 * heard neither, as with a broken or muted microphone.
 */
export function micFromTaps({ quiet, phone, headphones }: Taps): 'phone' | 'headphones' | 'unclear' | 'none' {
  const heard = (v: number) => v > 3 * quiet && v > 1e-4;
  if (!heard(phone) && !heard(headphones ?? 0)) return 'none';
  if (headphones === null) return 'phone';
  if (heard(phone) && phone > 2 * headphones) return 'phone';
  if (heard(headphones) && headphones > 2 * phone) return 'headphones';
  return 'unclear';
}

/* ── How high the sound reaches ──────────────────────── */

export const TONES_HZ = [500, 1000, 2000, 3000, 5000, 6500, 10000, 13000];
const TONE_S = 0.15;
const TONE_STEP_S = 0.22;

export function buildToneProbe(sr: number, amplitude: number): Float32Array {
  const wake = Math.round((WAKE_S + WAKE_GAP_S) * sr);
  const out = new Float32Array(wake + Math.round(TONES_HZ.length * TONE_STEP_S * sr));
  const n = Math.round(TONE_S * sr);
  const fade = Math.round(0.01 * sr);
  out.set(buildWakeTone(sr, amplitude));
  TONES_HZ.forEach((f, k) => {
    const at = wake + Math.round(k * TONE_STEP_S * sr);
    for (let i = 0; i < n; i++) out[at + i] = amplitude * Math.min(1, i / fade, (n - i) / fade) * Math.sin((2 * Math.PI * f * i) / sr);
  });
  return out;
}

function power(x: Float32Array, from: number, n: number, f: number, sr: number): number {
  let s = 0, c = 0;
  for (let i = 0; i < n; i++) {
    const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1)); // keep loud neighbours out
    const v = (x[from + i] || 0) * w;
    s += v * Math.sin((2 * Math.PI * f * i) / sr);
    c += v * Math.cos((2 * Math.PI * f * i) / sr);
  }
  return (s * s + c * c) / (n * n);
}

/** Which of TONES_HZ arrived, at least 12 dB above that frequency's level in the other tones' turns. */
export function tonesHeard(recording: Float32Array, sr: number, delayMs: number): number[] {
  const n = Math.round(TONE_S * 0.8 * sr);
  const start = (k: number) => Math.round((WAKE_S + WAKE_GAP_S + k * TONE_STEP_S + TONE_S * 0.1 + delayMs / 1000) * sr);
  return TONES_HZ.filter((f, k) => {
    const others = TONES_HZ.map((_, j) => power(recording, start(j), n, f, sr)).filter((_, j) => j !== k).sort((a, b) => a - b);
    return power(recording, start(k), n, f, sr) > Math.max(1e-12, 16 * others[others.length >> 1]);
  });
}

/** What the tones say about the path. Only a hint: a poor seal also loses high tones. */
export function describeReach(heard: number[]): string {
  const top = Math.max(0, ...heard);
  if (top === 0) return 'no tones heard';
  if (top < 5000) return `up to ${top / 1000} kHz: like an old phone call`;
  if (top < 10000) return `up to ${top / 1000} kHz: like a modern call`;
  return `up to ${top / 1000} kHz: full sound`;
}
