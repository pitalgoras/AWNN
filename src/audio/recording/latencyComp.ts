import type { DeviceLatencyProfile, Phrase, Track } from '../../store/useStore';

/** The delay a take was placed with. Kept with the take: it cannot be found out later. */
export interface TakeLatency {
  setupKey: string;
  setupName: string;
  /** false: the setup was never calibrated and `delayMs` is the browser's guess. */
  measured: boolean;
  delayMs: number;
  /** Fine-tuning in the settings at that time. */
  extraMs: number;
  /** Time the audio engine had stood still since the microphone was opened. */
  stallMs: number;
}

/**
 * Guess for a setup that was never calibrated, from what the browser reports. Often far
 * off: 52 ms for a real 465 ms on a Samsung A14 with Bluetooth earbuds.
 */
export function defaultHWCompMs(outputLatencyMs: number): number {
  return outputLatencyMs === 0 ? 60 : Math.round(outputLatencyMs * 1.25);
}

/**
 * How late sound is recorded with this setup. A measured delay is used as it is.
 * (Past: the change in browser-reported latency since calibrating was added to it.)
 */
export function setupDelay(profile: DeviceLatencyProfile | undefined, outputLatencyMs: number, baseLatencyMs: number): number {
  return profile ? profile.totalRoundtripMs : outputLatencyMs + baseLatencyMs + defaultHWCompMs(outputLatencyMs);
}

/** Where a take belongs (its original position) if its setup's delay is `delayMs`. */
export function placeWithDelay(take: Pick<Phrase, 'originalStartPosition' | 'latency'>, delayMs: number, extraMs: number): number | null {
  if (!take.latency || take.originalStartPosition === undefined) return null;
  return take.originalStartPosition + (take.latency.delayMs + take.latency.extraMs - delayMs - extraMs) / 1000;
}

/** The take recorded last, if it was recorded with this setup and would be placed elsewhere now. */
export function lastTakeToPlace(tracks: Track[], setupKey: string, delayMs: number, extraMs: number): { trackId: string; phraseId: string } | null {
  let last: { trackId: string; take: Phrase } | null = null;
  for (const track of tracks) for (const take of track.phrases) {
    if (take.originalAnchoredFrame && (!last || take.createdAt > last.take.createdAt)) last = { trackId: track.id, take };
  }
  if (!last || last.take.latency?.setupKey !== setupKey) return null;
  const place = placeWithDelay(last.take, delayMs, extraMs);
  if (place === null || Math.abs(place - last.take.originalStartPosition!) < 0.001) return null;
  return { trackId: last.trackId, phraseId: last.take.id };
}
