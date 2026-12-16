import { describe, expect, it } from 'vitest';
import { clipStart, ctxTimeAt, nextBeat, positionAt, punchInWhilePlaying } from './timeline';

const SR = 48000;

describe('timeline base', () => {
  it('converts both ways, also at another playback rate', () => {
    const base = { ctxTime: 10, position: 4, rate: 2 };
    expect(positionAt(base, 11)).toBe(6);
    expect(ctxTimeAt(base, 6)).toBe(11);
  });
});

describe('nextBeat', () => {
  it('clicks exactly when the tracks reach the beat', () => {
    const base = { ctxTime: 10, position: 0 };
    expect(nextBeat(base, 0, 120, 4, SR)).toEqual({ frame: 10 * SR, beatIndex: 0 });
    expect(nextBeat(base, 0.6, 120, 4, SR)).toEqual({ frame: 11 * SR, beatIndex: 2 });
  });

  it('keeps a beat that rounding put just behind', () => {
    const bar = (60 / 130) * 4;
    expect(nextBeat({ ctxTime: 0, position: 0 }, bar + 1e-12, 130, 4, SR).beatIndex).toBe(0);
    expect(nextBeat({ ctxTime: 0, position: 0 }, bar + 1e-12, 130, 4, SR).frame).toBe(Math.round(bar * SR));
  });
});

describe('punchInWhilePlaying', () => {
  it('starts right now', () => {
    expect(punchInWhilePlaying({ ctxTime: 10, position: 0 }, 13)).toEqual({ ctxTime: 13, position: 3 });
  });

  it('waits for a start that is still ahead', () => {
    expect(punchInWhilePlaying({ ctxTime: 10, position: 7 }, 9.8)).toEqual({ ctxTime: 10, position: 7 });
  });

  it('waits for Bar 1 when pressed during the count-in', () => {
    expect(punchInWhilePlaying({ ctxTime: 10, position: -2 }, 10.5)).toEqual({ ctxTime: 12, position: 0 });
  });
});

describe('clipStart', () => {
  it('puts the first sample where it was captured, minus the latency', () => {
    expect(clipStart(4, 10 * SR, 9.5 * SR, SR, 100)).toBeCloseTo(3.4);
  });

  it('does not shift a clip whose head is shorter than requested', () => {
    // Same sound at the same frame, with 0.5 s and 0.1 s of head.
    const long = clipStart(4, 10 * SR, 9.5 * SR, SR, 0) + (10 - 9.5);
    const short = clipStart(4, 10 * SR, 9.9 * SR, SR, 0) + (10 - 9.9);
    expect(short).toBeCloseTo(long);
  });
});
