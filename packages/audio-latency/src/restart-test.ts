/**
 * What moves the delay? Measures it again after doing nothing, after rebuilding only the
 * connection to the microphone, after reopening the microphone, and after starting the
 * audio engine afresh.
 *
 * Why: on a Samsung A14 the delay was steady within 0.3 ms while the microphone stayed
 * open, and 130 to 180 ms shorter after reopening it. Suspect: the queue between the
 * microphone and Web Audio. In Chromium (webaudio_media_stream_audio_sink.cc) a full queue
 * drops new sound and stays full, so one stall of the output, as when Android changes the
 * route just after the microphone opens, would leave a lasting delay. A new connection
 * starts with an empty queue.
 */
import { quickDelay, type SoundSource } from './box-test';

/** What the browser reports, in ms. Recorded to look for a link with the delay, never used as one. */
export interface Hints { output: number; inputBuffer?: number; inputLatency?: number; stoodStill?: number }

export interface RestartSource extends SoundSource {
  hints(): Hints;
  /** Rebuilds the connection from the open microphone to the audio engine. */
  reconnect(): void;
  close(): Promise<void>;
}

export const RESTART_STEPS = [
  ['engine', 'First measurement'],
  ['nothing', 'Again, without touching anything'],
  ['connection', 'Connection rebuilt, microphone left open'],
  ['nothing', 'Again, without touching anything'],
  ['microphone', 'Microphone reopened'],
  ['connection', 'Connection rebuilt, microphone left open'],
  ['engine', 'Audio engine restarted'],
  ['connection', 'Connection rebuilt, microphone left open'],
  ['microphone', 'Microphone reopened'],
  ['connection', 'Connection rebuilt, microphone left open'],
] as const;
export type RestartKind = (typeof RESTART_STEPS)[number][0];

export interface RestartReading { after: RestartKind; delayMs: number | null; confidence: number; hints: Hints }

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
      if (after === 'connection') source!.reconnect();
      else if (after !== 'nothing') await openMic(source!);
      if (after !== 'nothing') await settle(1500);
      const found = await quickDelay(source!, volume, signal);
      readings.push({ after, delayMs: found && Math.round(found.delayMs * 100) / 100, confidence: found ? Math.round(found.confidence * 10) / 10 : 0, hints: source!.hints() });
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

/** Delays measured right after rebuilding the connection: if these agree, rebuilding is the cure. */
export function afterConnection(readings: RestartReading[]): { lowest: number; highest: number } | null {
  const d = readings.filter((r) => r.after === 'connection' && r.delayMs !== null).map((r) => r.delayMs!);
  return d.length > 1 ? { lowest: Math.min(...d), highest: Math.max(...d) } : null;
}
