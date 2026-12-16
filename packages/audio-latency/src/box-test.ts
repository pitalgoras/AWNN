/**
 * Delay of earbuds that can barely hear each other. Both go into a small box and
 * nobody has to keep still or quiet:
 *   1. explore: which kind of sound, and which frequencies, get through?
 *   2. measure: repeat a pattern made of those until one delay stands out;
 *   3. confirm: another pattern must give the same delay.
 * Without agreement there is no result. Latency reported by the browser is not used.
 */
import { ALL_BANDS, buildCode, Detector, KINDS, PERIOD, type Finding, type Kind } from './coded';

export interface SoundSource {
  readonly sampleRate: number;
  /** Loops `code` and passes on the recording of each repetition until `onPeriod` answers true. */
  repeat(code: Float32Array, volume: number, signal: AbortSignal, onPeriod: (period: Float32Array) => Promise<boolean>): Promise<void>;
}

/** One delay with steady hiss, for comparing several in a row. Null if not found within about 20 s. */
export async function quickDelay(source: SoundSource, volume: number, signal: AbortSignal): Promise<Finding | null> {
  const code = buildCode('steady hiss', 1 + Math.floor(Math.random() * 1e6), source.sampleRate);
  const detector = new Detector(code, source.sampleRate);
  let n = -1, found: Finding = { delayMs: 0, confidence: 0 }, sure = false;
  await source.repeat(code, volume, signal, async (period) => {
    if (++n === 0) return false;
    detector.add(period);
    const now = detector.find();
    sure = now.confidence >= SURE && found.confidence >= SURE && Math.abs(now.delayMs - found.delayMs) <= AGREE_MS;
    found = now;
    return sure || n >= 6;
  });
  return sure ? found : null;
}

export interface Explored extends Finding { kind: Kind; bands: number[] }

export interface BoxResult {
  ok: boolean;
  delayMs: number | null;
  /** Difference between the measurement and its confirmation. */
  differenceMs: number | null;
  kind: Kind;
  bands: number[];
  explored: Explored[];
  measured: (Finding & { seconds: number }) | null;
  confirmed: (Finding & { seconds: number }) | null;
}

export interface Progress { stage: 'explore' | 'measure' | 'confirm'; kind: Kind; repetition: number; of: number; confidence: number; needed: number }

const EXPLORE_REPS = 3;
const MAX_REPS = 15; // about 40 s
/** Clear of anything noise reached in simulation (see README). */
export const SURE = 2;
/** A band that hears the pattern by itself. */
const BAND_HEARS = 1.6;
const AGREE_MS = 2;

export async function boxTest(source: SoundSource, volume: number, signal: AbortSignal, onProgress: (p: Progress) => void = () => {}): Promise<BoxResult> {
  const sr = source.sampleRate;
  const seed = 1 + Math.floor(Math.random() * 1e6);

  /** Adds repetitions until `enough`. The first one is skipped: it starts before the sound arrives, or wakes the speaker. */
  const listen = async (code: Float32Array, reps: number, look: (d: Detector, n: number) => boolean) => {
    const detector = new Detector(code, sr);
    let n = -1;
    await source.repeat(code, volume, signal, async (period) => {
      if (++n === 0) return false;
      detector.add(period);
      return look(detector, n) || n >= reps;
    });
    return { detector, seconds: Math.round(((n + 1) * PERIOD) / sr) };
  };

  const explored: Explored[] = [];
  for (const kind of KINDS) {
    onProgress({ stage: 'explore', kind, repetition: 0, of: EXPLORE_REPS, confidence: 0, needed: SURE });
    const { detector } = await listen(buildCode(kind, seed, sr), EXPLORE_REPS, (d, n) => {
      onProgress({ stage: 'explore', kind, repetition: n, of: EXPLORE_REPS, confidence: d.find().confidence, needed: SURE });
      return false;
    });
    // Use the bands that hear the pattern and agree on the delay; if none does, all of them.
    const single = ALL_BANDS.map((b) => detector.find([b]));
    const best = single.reduce((a, b) => (b.confidence > a.confidence ? b : a));
    const agree = ALL_BANDS.filter((b) => single[b].confidence >= BAND_HEARS && Math.abs(single[b].delayMs - best.delayMs) <= AGREE_MS);
    const options = [ALL_BANDS, ...(agree.length ? [agree] : [])].map((bands) => ({ kind, bands, ...detector.find(bands) }));
    explored.push(options.reduce((a, b) => (b.confidence > a.confidence ? b : a)));
  }
  const { kind, bands } = explored.reduce((a, b) => (b.confidence > a.confidence ? b : a));

  const untilSure = async (stage: 'measure' | 'confirm', code: Float32Array) => {
    let found: Finding = { delayMs: 0, confidence: 0 };
    const { seconds } = await listen(code, MAX_REPS, (d, n) => {
      const now = d.find(bands);
      const steady = Math.abs(now.delayMs - found.delayMs) <= AGREE_MS && found.confidence >= SURE;
      found = now;
      onProgress({ stage, kind, repetition: n, of: MAX_REPS, confidence: now.confidence, needed: SURE });
      return steady && now.confidence >= SURE;
    });
    return { ...found, seconds };
  };

  const none: BoxResult = { ok: false, delayMs: null, differenceMs: null, kind, bands, explored, measured: null, confirmed: null };
  const measured = await untilSure('measure', buildCode(kind, seed + 1, sr, bands));
  if (measured.confidence < SURE) return { ...none, measured };
  const confirmed = await untilSure('confirm', buildCode(kind, seed + 2, sr, bands));
  const differenceMs = Math.abs(confirmed.delayMs - measured.delayMs);
  if (confirmed.confidence < SURE || differenceMs > AGREE_MS) return { ...none, measured, confirmed, differenceMs };
  return { ...none, ok: true, delayMs: (measured.delayMs + confirmed.delayMs) / 2, measured, confirmed, differenceMs };
}
