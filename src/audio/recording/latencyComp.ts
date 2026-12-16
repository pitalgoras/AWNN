import type { DeviceLatencyProfile } from '../../store/useStore';

/**
 * Guess for a setup that was never calibrated, from what the browser reports. Often far
 * off: 52 ms for a real 465 ms on a Samsung A14 with Bluetooth earbuds.
 */
export function defaultHWCompMs(outputLatencyMs: number): number {
  return outputLatencyMs === 0 ? 60 : Math.round(outputLatencyMs * 1.25);
}

/**
 * How much earlier a clip belongs than it was captured. A measured delay is used as it
 * is. (Past: the change in browser-reported latency since calibrating was added to it.)
 */
export function latencyCompensation(profile: DeviceLatencyProfile | undefined, outputLatencyMs: number, baseLatencyMs: number, extraLatencyMs: number): number {
  const delay = profile ? profile.totalRoundtripMs : outputLatencyMs + baseLatencyMs + defaultHWCompMs(outputLatencyMs);
  return delay + extraLatencyMs;
}
