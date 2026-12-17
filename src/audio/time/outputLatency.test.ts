import { describe, expect, it } from 'vitest';
import { SteadyLatency } from './outputLatency';

/** What the A14 reported (devhistory §AO): ~21 ms for ~960 ms, then ~240 ms for ~30 ms. */
function a14(seconds: number, step = 16) {
  const readings: [number, number][] = [];
  for (let t = 0; t < seconds * 1000; t += step) readings.push([t, t % 1000 < 30 ? 0.24 : 0.021]);
  return readings;
}

describe('SteadyLatency', () => {
  it('keeps the high readings that come once a second', () => {
    const steady = new SteadyLatency();
    const values = a14(10).map(([t, v]) => steady.add(t, v));
    expect(new Set(values.slice(1))).toEqual(new Set([0.24]));
  });

  it('never steps back between frames once settled', () => {
    const steady = new SteadyLatency();
    const values = a14(10).map(([t, v]) => steady.add(t, v));
    for (let i = 1; i < values.length; i++) expect(values[i]).toBeGreaterThanOrEqual(values[i - 1]);
  });

  it('follows a real change of route within two seconds', () => {
    const steady = new SteadyLatency();
    for (let t = 0; t < 3000; t += 16) steady.add(t, 0.24);
    let now = 0;
    for (let t = 3000; t < 6000; t += 16) now = steady.add(t, 0.02);
    expect(now).toBe(0.02);
    for (let t = 6000; t < 6100; t += 16) now = steady.add(t, 0.3);
    expect(now).toBe(0.3); // a longer delay at once
  });

  it('is 0 with nothing reported', () => {
    expect(new SteadyLatency().value).toBe(0);
  });
});
