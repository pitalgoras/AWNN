import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/** Runs the real worklet file and returns the frames where clicks start. */
function clicks(messages: { at: number; data: object }[], frames: number) {
  const source = readFileSync('public/worklets/metronome.worklet.js', 'utf8');
  const scope = { currentFrame: 0 };
  let Worklet!: new () => { port: { onmessage: (e: { data: object }) => void }; process: (i: unknown, o: Float32Array[][]) => boolean };
  class Base { port = { postMessage: () => undefined, onmessage: () => undefined }; }
  new Function('scope', 'AudioWorkletProcessor', 'registerProcessor', 'sampleRate', 'console', `with (scope) { ${source} }`)(
    scope, Base, (_: string, c: typeof Worklet) => { Worklet = c; }, 48000, { log: () => undefined });
  const node = new Worklet();
  const send = (data: object) => node.port.onmessage({ data });
  send({ type: 'SET_CLICK_SOUNDS', downbeat: new Float32Array([1]), offbeat: new Float32Array([0.5]) });
  const found: { frame: number; down: boolean }[] = [];
  const waiting = [...messages];
  for (; scope.currentFrame < frames; scope.currentFrame += 128) {
    while (waiting.length && waiting[0].at <= scope.currentFrame) send(waiting.shift()!.data);
    const out = new Float32Array(128);
    node.process([], [[out]]);
    out.forEach((v, i) => { if (v) found.push({ frame: scope.currentFrame + i, down: v === 1 }); });
  }
  return found;
}
const bar = (bpm: number) => ({ bpm, framesPerBeat: 48000 * 60 / bpm });
const start = (frame: number, barTempo: object[], beatIndex = 0) =>
  ({ type: 'START_AT', nextBeatFrame: frame, beatIndex, beatsPerBar: 4, barTempo, barStartFrame: frame, switchFrame: frame });

describe('metronome worklet', () => {
  // Planned feature: keep it working, although the app sends one entry for now.
  it('plays each bar at its own tempo and stays at the last one', () => {
    const found = clicks([{ at: 0, data: start(1000, [bar(120), bar(60), bar(240)]) }], 500000);
    const gaps = found.slice(1).map((c, i) => c.frame - found[i].frame);
    expect(found[0].frame).toBe(1000);
    expect(gaps.slice(0, 14)).toEqual([...Array(4).fill(24000), ...Array(4).fill(48000), ...Array(6).fill(12000)]);
    expect(found.slice(0, 9).map((c) => c.down)).toEqual([true, false, false, false, true, false, false, false, true]);
  });

  it('does not add up rounding at odd tempos', () => {
    const { framesPerBeat } = bar(127);
    clicks([{ at: 0, data: start(1000, [bar(127)]) }], 48000 * 60).forEach((c, i) =>
      expect(Math.abs(c.frame - 1000 - i * framesPerBeat)).toBeLessThanOrEqual(0.51));
  });

  it('goes on clicking until a new start, then follows that one', () => {
    const found = clicks([{ at: 0, data: start(0, [bar(120)]) }, { at: 60000, data: start(80000, [bar(60)], 2) }], 200000);
    expect(found.map((c) => c.frame)).toEqual([0, 24000, 48000, 72000, 80000, 128000, 176000]);
    expect(found.map((c) => c.down)).toEqual([true, false, false, false, false, false, true]);
  });
});
