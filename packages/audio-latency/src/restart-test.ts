/**
 * Does the delay survive a restart? Measures it again after doing nothing, after closing
 * and reopening the microphone, and after starting the audio engine afresh.
 * (Why: on a Samsung A14 the delay was steady within 0.3 ms while the microphone stayed
 * open, and 130 to 180 ms different after reopening it.)
 */
import { quickDelay, type SoundSource } from './box-test';

export interface RestartSource extends SoundSource {
  /** What the browser reports, in ms. Recorded as a hint only. */
  claims(): { output: number };
  close(): Promise<void>;
}

export const RESTART_STEPS = [
  ['engine', 'First measurement'],
  ['nothing', 'Again, without touching anything'],
  ['microphone', 'Microphone reopened'],
  ['microphone', 'Microphone reopened'],
  ['microphone', 'Microphone reopened'],
  ['nothing', 'Again, without touching anything'],
  ['engine', 'Audio engine restarted'],
  ['microphone', 'Microphone reopened'],
  ['engine', 'Audio engine restarted'],
  ['microphone', 'Microphone reopened'],
] as const;
export type RestartKind = (typeof RESTART_STEPS)[number][0];

export interface RestartReading { after: RestartKind; delayMs: number | null; confidence: number; claimed: number }

export async function restartTest(
  openEngine: () => Promise<RestartSource>, openMic: (source: RestartSource) => Promise<unknown>,
  volume: number, signal: AbortSignal, settle: (ms: number) => Promise<void>,
  onStep: (index: number, readings: RestartReading[]) => void, readings: RestartReading[] = [],
): Promise<RestartReading[]> {
  let source: RestartSource | null = null;
  try {
    for (const [index, [after]] of RESTART_STEPS.entries()) {
      onStep(index, readings);
      if (after === 'engine') { await source?.close(); source = await openEngine(); }
      if (after !== 'nothing') { await openMic(source!); await settle(1500); }
      const found = await quickDelay(source!, volume, signal);
      readings.push({ after, delayMs: found && Math.round(found.delayMs * 100) / 100, confidence: found ? Math.round(found.confidence * 10) / 10 : 0, claimed: source!.claims().output });
    }
    return readings;
  } finally { await source?.close(); }
}

/** Largest change from one reading to the next, for each kind of step. */
export function largestChange(readings: RestartReading[]): Partial<Record<RestartKind, number>> {
  const out: Partial<Record<RestartKind, number>> = {};
  for (let i = 1; i < readings.length; i++) {
    const a = readings[i - 1].delayMs, b = readings[i].delayMs;
    if (a !== null && b !== null) out[readings[i].after] = Math.max(out[readings[i].after] ?? 0, Math.abs(b - a));
  }
  return out;
}
