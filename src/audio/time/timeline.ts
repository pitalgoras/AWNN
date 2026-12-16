/**
 * One start time for everything. A TimelineBase says which timeline position the
 * AudioContext renders at which moment of its own clock. Tracks, metronome clicks
 * and recordings are all placed from the same base, so they cannot disagree.
 * Output latency does not belong here: it delays tracks and clicks alike, and the
 * recording's latency compensation already covers it.
 */
export interface TimelineBase {
  /** AudioContext time (s) at which the transport was, or will be, at `position`. */
  ctxTime: number;
  /** Timeline position (s) at `ctxTime`. */
  position: number;
  /** Playback rate (default 1). */
  rate?: number;
}

export function positionAt(base: TimelineBase, ctxTime: number): number {
  return base.position + (ctxTime - base.ctxTime) * (base.rate ?? 1);
}

export function ctxTimeAt(base: TimelineBase, position: number): number {
  return base.ctxTime + (position - base.position) / (base.rate ?? 1);
}

/** First metronome beat at or after `from` (RealTime: 0 is a downbeat). */
export function nextBeat(base: TimelineBase, from: number, bpm: number, beatsPerBar: number, sampleRate: number) {
  const beatDuration = 60 / bpm;
  const beat = Math.ceil(from / beatDuration - 1e-6); // tolerate rounding just past a beat
  return {
    frame: Math.round(ctxTimeAt(base, beat * beatDuration) * sampleRate),
    beatIndex: ((beat % beatsPerBar) + beatsPerBar) % beatsPerBar,
  };
}

/**
 * Where recording begins when Record is pressed during playback: right now, or at
 * Bar 1 if the count-in is still running.
 */
export function punchInWhilePlaying(base: TimelineBase, ctxNow: number): { ctxTime: number; position: number } {
  // A start (or a loop's return) may still be a moment ahead: then from there.
  const position = Math.max(0, positionAt(base, Math.max(ctxNow, base.ctxTime)));
  return { ctxTime: ctxTimeAt(base, position), position };
}

/**
 * Timeline start of a recorded clip. `firstFrame` is the frame of its first sample,
 * so a head shorter than requested (mic just opened) does not shift the clip.
 */
export function clipStart(punchIn: number, punchInFrame: number, firstFrame: number, sampleRate: number, latencyCompMs: number): number {
  return punchIn - (punchInFrame - firstFrame) / sampleRate - latencyCompMs / 1000;
}
