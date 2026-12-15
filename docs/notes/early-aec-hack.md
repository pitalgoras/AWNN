# Early-AEC Hack: Recording in the Pre-Convergence Window

## The Idea

When `getUserMedia` acquires a mic stream with echo cancellation enabled, the AEC
filter does not converge instantly. There is a **~1–2 second window** after stream
start where the filter has not yet adapted to the acoustic environment, so
suppression is weak or absent. During this window, the captured audio is
effectively raw.

## Exploitation

1. Call `getUserMedia` (obtaining a fresh stream resets the AEC filter).
2. Record the test signal immediately (within the first ~1–2 seconds).
3. Stop recording before AEC converges and suppresses the signal.

This is used by `tests/calibration-test/test-beep-early.ts` (Early-AEC beep test).

## Constraints

- **Timing race** — the convergence window varies by browser, platform, and
  audio backend. On Firefox Linux with PipeWire it may be as short as 500ms.
- **Signal must be novel** — if the signal resembles echo (e.g. a repetitive
  tone), AEC may converge faster. Broadband noise or a single sharp transient
  (beep, clap) works best.
- **No loopback playback** — playing through speakers while recording triggers
  AEC adaptation. Use headphones or silent playback.
- **Not reliable for production** — fine for latency calibration, not for
  recording actual vocal takes.

## Detection

To measure the convergence window on a given system:
1. Start a continuous test tone through an independent playback path.
2. Call `getUserMedia` and begin recording immediately.
3. Analyze the recording onset: when does the tone start being suppressed?
   The time between stream start and suppression onset is the window.

## When to Use

- **Latency calibration** where a short burst signal (beep/clap) fits within
  the window.
- **AEC presence test** to confirm AEC is active (if suppression appears during
  recording, AEC is on and the window is measurable).
- **Last resort** when no other method (constraints, `about:config`, backend
  switch) can disable AEC.

## Do Not Use For

- Recording vocal takes or sustained audio.
- Tests requiring consistent repeatability.
- Cross-platform comparisons (window size is non-deterministic).
