import { describe, expect, it } from 'vitest';
import { latencyCompensation } from './latencyComp';

const profile = { deviceFingerprint: 'x', totalRoundtripMs: 465, captureOutputLatencyMs: 243, captureBaseLatencyMs: 5, extraLatencyMs: 0, lastCalibrated: 0, calibrationMethod: 'visual' as const };

describe('latencyCompensation', () => {
  it('uses a measured delay as it is, whatever the browser reports', () => {
    for (const reported of [0, 17, 21, 243]) expect(latencyCompensation(profile, reported, 5, 0)).toBe(465);
  });
  it('adds the manual fine-tuning', () => expect(latencyCompensation(profile, 21, 5, -10)).toBe(455));
  it('guesses only without a measurement', () => {
    expect(latencyCompensation(undefined, 21, 5, 0)).toBe(52);
    expect(latencyCompensation(undefined, 0, 10, 0)).toBe(70);
  });
});
