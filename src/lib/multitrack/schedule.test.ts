import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import MultiTrack from './multitrack';
import WebAudioPlayer from './webaudio';

vi.mock('wavesurfer.js/dist/draggable.js', () => ({ makeDraggable: () => () => undefined })); // needs a browser

/**
 * Every clip and the shared start point must agree at every moment: one clock, one start.
 * Runs the real transport and the real clip player on a clock moved by hand.
 */
let now = 0;
let latency = 0;
let frames: (() => void)[] = [];

interface Source { when: number; offset: number; stopAt: number; buffer: { duration: number } | null }

function engine(clips: { start: number; duration: number }[]) {
  const ctx = {
    state: 'running', destination: {}, sampleRate: 48000,
    get currentTime() { return now; },
    get outputLatency() { return latency; },
    createGain: () => ({ gain: { value: 1 }, connect: (n: unknown) => n, disconnect: () => undefined }),
  } as unknown as AudioContext;
  const sources: Source[][] = [];
  const audios = clips.map((clip, i) => {
    sources[i] = [];
    const own = Object.create(ctx, {
      createBufferSource: {
        value: () => {
          const s: Source = { when: Infinity, offset: 0, stopAt: Infinity, buffer: null };
          sources[i].push(s);
          return Object.assign(s, {
            playbackRate: { value: 1 }, loop: false, connect: (n: unknown) => n,
            disconnect: () => { s.stopAt = Math.min(s.stopAt, now); },
            start: (when = 0, offset = 0) => { s.when = Math.max(when, now); s.offset = offset; },
            stop: (when = 0) => { s.stopAt = Math.max(when, now); },
          });
        },
      },
    }) as AudioContext;
    const p = new WebAudioPlayer(own, { headLength: 0 });
    p.setBuffer({ duration: clip.duration } as AudioBuffer);
    return p;
  });
  const rendering = { updateCursor: () => undefined, setMainWidth: () => undefined, setContainerOffsets: () => undefined, setRecordingMode: () => undefined };
  const mt = Object.assign(Object.create(MultiTrack.prototype) as MultiTrack, {
    listeners: {}, audioContext: ctx, audios, rendering, options: {}, _isPlaying: false, currentTime: 0, maxDuration: 1000,
    startAudioTime: 0, startMultitrackTime: 0, segments: [], loop: null, moved: new Map(),
    tracks: clips.map((c, i) => ({ id: `c${i}`, startPosition: c.start, draggable: true })), durations: clips.map((c) => c.duration),
  });
  /** Where in the song clip i is being rendered, or null when it is silent. */
  const at = (i: number) => {
    const on = sources[i].filter((s) => s.when <= now + 1e-9 && s.stopAt > now + 1e-9 && now - s.when < s.buffer!.duration - s.offset - 1e-9);
    expect(on.length, 'a clip must not sound twice').toBeLessThan(2);
    return on.length ? mt.tracks[i].startPosition! + on[0].offset + now - on[0].when : null;
  };
  const base = () => mt.startMultitrackTime + now - mt.startAudioTime;
  return { mt, at, base };
}

function run(seconds: number) {
  for (let t = 0; t < seconds - 1e-9; t += 1 / 60) {
    now += 1 / 60;
    const due = frames;
    frames = [];
    due.forEach((f) => f());
  }
}

/** All clips that should sound do, and exactly where the shared start point says. */
function inStep(e: ReturnType<typeof engine>, clips: { start: number; duration: number }[]) {
  const position = e.base();
  clips.forEach((c, i) => {
    const start = e.mt.tracks[i].startPosition!;
    const here = e.at(i);
    if (position < start - 0.001 || position > start + c.duration + 0.001) expect(here, `clip ${i} silent at ${position}`).toBeNull();
    else if (position > start + 0.001 && position < start + c.duration - 0.001) {
      expect(here, `clip ${i} sounds at ${position}`).not.toBeNull();
      expect(Math.abs(here! - position) * 1000, `clip ${i} off by ms`).toBeLessThan(0.01);
    }
  });
}

const SONG = [{ start: 0, duration: 60 }, { start: 8, duration: 20 }, { start: 30, duration: 10 }];

describe('tracks stay on one clock from one start point', () => {
  beforeEach(() => {
    now = 100; latency = 0.02; frames = [];
    vi.stubGlobal('requestAnimationFrame', (f: () => void) => frames.push(f));
    vi.stubGlobal('window', { setTimeout: () => 0, clearTimeout: () => undefined }); // for the performance logger
    vi.stubGlobal('cancelAnimationFrame', () => { frames = []; });
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
  });
  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  it.each([0, 0.28, 0.35, 0.6])('plays on undisturbed with %s s of output delay', (delay) => {
    latency = delay;
    const e = engine(SONG);
    e.mt.play();
    for (let i = 0; i < 14; i++) { run(1); inStep(e, SONG); }
  });

  it.each([0.2, -0.25, 1, 5, -3, 26])('jumps by %s s while playing', (jump) => {
    const e = engine(SONG);
    e.mt.play();
    run(5);
    e.mt.setTime(e.base() + jump);
    run(0.2);
    for (let i = 0; i < 12; i++) { inStep(e, SONG); run(1); }
  });

  it('plays a clip again after jumping back behind its end', () => {
    const e = engine(SONG);
    e.mt.setTime(27);
    e.mt.play();
    run(6);
    e.mt.setTime(9);
    run(0.2);
    for (let i = 0; i < 25; i++) { inStep(e, SONG); run(1); }
  });

  it.each([0.1, -0.2, 4])('moves a clip by %s s while playing without moving the start point', (by) => {
    latency = 0.18;
    const e = engine(SONG);
    e.mt.play();
    run(10);
    const before = e.base() - now;
    e.mt.setTrackStartPosition(1, 8 + by);
    run(0.3);
    expect(Math.abs(e.base() - now - before) * 1000).toBeLessThan(0.01);
    for (let i = 0; i < 6; i++) { inStep(e, SONG); run(1); }
  });

  it('loops without a gap, with clicks and tracks from the same start point', () => {
    latency = 0.35;
    const e = engine(SONG);
    const starts: { ctxTime: number; position: number }[] = [];
    e.mt.on('schedule', (s) => { starts.push(s); });
    e.mt.setLoop({ start: 7, end: 10 });
    e.mt.setTime(7);
    e.mt.play();
    for (let t = 0; t < 20; t += 1 / 60) {
      run(1 / 60);
      // A return may already be planned: until then the pass before it is heard.
      const s = [...starts].reverse().find((x) => x.ctxTime <= now + 1e-9) ?? starts[0];
      const position = s.position + Math.max(0, now - s.ctxTime);
      if (now < starts[0].ctxTime) continue;
      expect(position).toBeLessThan(10 + 1e-6);
      expect(Math.abs(e.at(0)! - position)).toBeLessThan(1e-5);
      if (position > 8.001) expect(Math.abs(e.at(1)! - position)).toBeLessThan(1e-5);
      if (position < 7.999) expect(e.at(1)).toBeNull();
    }
    expect(starts.length).toBeGreaterThanOrEqual(6);
    for (let k = 2; k < starts.length; k++) expect(starts[k].ctxTime - starts[k - 1].ctxTime).toBeCloseTo(3, 9); // no pass runs late
  });

  it('shows what is heard, also while a return is under way', () => {
    latency = 0.35;
    const e = engine(SONG);
    e.mt.setLoop({ start: 7, end: 10 });
    e.mt.setTime(7);
    e.mt.play(now);
    run(3.2); // the second pass is rendered, the end of the first is still heard
    expect(e.mt.getCurrentTime()).toBeGreaterThan(9.7);
    run(0.4);
    expect(e.mt.getCurrentTime()).toBeLessThan(7.5);
  });

  it('is silent at once when paused just before a return', () => {
    const e = engine(SONG);
    e.mt.setLoop({ start: 7, end: 10 });
    e.mt.setTime(7);
    e.mt.play(now);
    run(2.9);
    e.mt.pause();
    now += 0.001;
    for (let i = 0; i < 60; i++) { expect([e.at(0), e.at(1), e.at(2)]).toEqual([null, null, null]); now += 0.02; }
  });

  it('goes on where it was when the bar before the song changes length', () => {
    const e = engine(SONG);
    e.mt.play();
    run(10);
    const song = () => e.at(0)! - e.mt.tracks[0].startPosition!;
    const before = song() - now;
    e.mt.shiftTimeline(0.4); // 120 to 100 bpm in 4/4
    run(0.2);
    expect(Math.abs(song() - now - before)).toBeLessThan(1e-6);
    expect(e.mt.tracks.map((t) => t.startPosition)).toEqual([0.4, 8.4, 30.4]);
    for (let i = 0; i < 25; i++) { inStep(e, SONG); run(1); }
  });

  it('starts once when play is called on a running transport', () => {
    const e = engine(SONG);
    e.mt.play();
    run(4);
    e.mt.play(now + 0.15);
    expect(frames.length).toBe(1);
    run(0.3);
    for (let i = 0; i < 10; i++) { inStep(e, SONG); run(1); }
  });

  it('lets a clip that finishes loading during playback join in', async () => {
    const e = engine(SONG);
    const other = engine(SONG);
    const box = { style: {}, innerHTML: '', addEventListener: () => undefined, removeEventListener: () => undefined };
    const late = other.mt.audios[1];
    Object.assign(e.mt, { wavesurfers: SONG.map(() => ({ destroy: () => undefined })), initWavesurfer: () => ({ once: () => undefined }), initAudio: async () => late });
    Object.assign((e.mt as unknown as { rendering: object }).rendering, { containers: SONG.map(() => box) });
    e.mt.play();
    run(10);
    const before = e.base() - now;
    e.mt.addTrack({ id: 'c1', startPosition: 8 });
    await Promise.resolve(); await Promise.resolve();
    run(0.2);
    expect(Math.abs(e.base() - now - before)).toBeLessThan(1e-9);
    expect(e.at(1)).toBeNull(); // the replaced one has stopped
    expect(Math.abs(other.at(1)! - e.base())).toBeLessThan(1e-6);
  });
});
