import { describe, expect, it } from 'vitest';
import type { Phrase, Track } from '../../store/useStore';
import { lastTakeToPlace, placeWithDelay, setupDelay } from './latencyComp';

const profile = { deviceFingerprint: 'x', totalRoundtripMs: 465, captureOutputLatencyMs: 243, captureBaseLatencyMs: 5, extraLatencyMs: 0, lastCalibrated: 0, calibrationMethod: 'visual' as const };

describe('setupDelay', () => {
  it('uses a measured delay as it is, whatever the browser reports', () => {
    for (const reported of [0, 17, 21, 243]) expect(setupDelay(profile, reported, 5)).toBe(465);
  });
  it('guesses only without a measurement', () => {
    expect(setupDelay(undefined, 21, 5)).toBe(52);
    expect(setupDelay(undefined, 0, 10)).toBe(70);
  });
});

describe('placing the last take after calibrating', () => {
  const take = (id: string, createdAt: number, more: Partial<Phrase> = {}): Phrase => ({
    id, url: '', headLength: 0.5, duration: 4, createdAt, startPosition: 3, originalStartPosition: 3, originalAnchoredFrame: 1000,
    latency: { setupKey: 'a14', setupName: 'Earbuds', measured: false, delayMs: 52, extraMs: 0, stallMs: 30 }, ...more });
  const tracks = (...phrases: Phrase[]) => [{ id: 't', phrases } as unknown as Track];

  it('moves it by what the guess was wrong, and keeps the stall', () => {
    expect(placeWithDelay(take('x', 1), 465, 0)).toBeCloseTo(3 - 0.413, 9);
    expect(placeWithDelay(take('x', 1), 465, 10)).toBeCloseTo(3 - 0.423, 9);
  });
  it('goes back to where it was sung, whatever the user moved', () =>
    expect(placeWithDelay(take('x', 1, { startPosition: 2.6 }), 465, 0)).toBeCloseTo(2.587, 9));
  it('finds only the last take, and only of this setup', () => {
    expect(lastTakeToPlace(tracks(take('b', 2), take('a', 1)), 'a14', 465, 0)?.phraseId).toBe('b');
    expect(lastTakeToPlace(tracks(take('b', 2)), 'other', 465, 0)).toBeNull();
    expect(lastTakeToPlace(tracks(take('old', 3, { latency: undefined }), take('a', 1)), 'a14', 465, 0)).toBeNull();
    expect(lastTakeToPlace(tracks(take('a', 1), take('import', 5, { originalAnchoredFrame: undefined })), 'a14', 465, 0)?.phraseId).toBe('a');
  });
  it('does not ask when nothing would change', () => expect(lastTakeToPlace(tracks(take('a', 1)), 'a14', 52, 0)).toBeNull());
});
