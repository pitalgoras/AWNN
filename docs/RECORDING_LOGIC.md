# Recording Logic & Features

> **Status (2026-12-15):** describes the current implementation: one start time shared by
> tracks, metronome and recorder (devhistory §AB, `src/audio/time/timeline.ts`).
> *(Past: §V, absolute `recordingStartFrame` from an estimated `startupDelay` + `timeError`.)*
> Earlier designs (MediaRecorder, `performanceStartFrame`, relative `frameOffset`,
> `HW_COMP_MS = 171`, 1.0 s head default) are in `ARCHITECTURE_HISTORY.md`.

## Terminology

| Term | Definition |
|------|-------------|
| **UserTime** | Timeline position shown to the user. Bar 1 = 0. Negative values are the pre-roll bar ("Bar 0"). Phrase `startPosition` is stored in UserTime. |
| **RealTime** | Multitrack/engine position = UserTime + `secondsPerBar`. The engine adds `secondsPerBar` back when placing clips. |
| **AudioContext time** | `audioContext.currentTime` / worklet `currentFrame / sampleRate`. Used for scheduling and the recording anchor. |
| **Rolling buffer** | 2-second continuous capture in the recorder AudioWorklet, always active while the mic stream is open. |
| **Head** | Audio already in the rolling buffer before the definitive recording starts (last `headLength` seconds before `_recordingStartFrame`). Played back as part of the clip. |
| **Pre-roll** | 1 bar of PLAYBACK before punch-in (count-in). Affects playback/seek timing, NOT capture. Modes: `always`, `recording only`, `none`. Forced to `none` when Record is pressed while already playing. |
| **`recordingStartFrame`** | Absolute AudioContext frame where definitive capture begins, computed on the main thread and sent in `START_RECORDING`. Stored on the phrase as `anchoredFrame` / `originalAnchoredFrame`. |
| **`startupDelayMs`** | How far ahead playback is scheduled when recording starts from stopped (default 150 ms, min 50). It does not affect placement. *(Past: an estimate of when playback would start, used as if it were exact.)* Dangerous Settings. |
| **`bufferSafetyMs`** | Extra wait (default 100 ms) before recording from a stopped transport with pre-roll `none`, so the rolling buffer holds a full head. Dangerous Settings. |
| **`headLength`** | Per-clip head length, 0–1 s, store default **0.5 s**. Editable per clip in `TakeBar`. |

---

## Recording Flow (`RecordingEngine.startRecording`)

1. **Punch-in time.** If stopped: `max(0, store.currentTime)`. If playing: decided in step 5. *(Past: `store.currentTime` in both cases. While playing that is up to 100 ms old and has output latency subtracted, so clips landed early.)*
2. **Stream / worklet.** Before every take the setup is checked again; if it changed, or the microphone stopped, it is reopened. The device behind the browser's default is opened by its own ID. `initStream()` → `initAudioWorklet()` on first use (resume AudioContext **before** creating the `AudioWorkletNode` — Chrome doesn't wire the port on a suspended context).
3. **Prime the buffer.** Stopped + pre-roll `none`: wait `headLength + bufferSafety` before continuing.
4. **Seek.** `recordStartUserTime = punchInUserTime − secondsPerBar` when pre-roll is active, else `punchInUserTime`. Seek there only if not already playing.
5. **Anchor.** All times are AudioContext times.
   ```
   stopped:  startAt     = audioContext.currentTime + startupDelay
             punchInTime = startAt + (punchInUserTime − recordStartUserTime)
   playing:  position    = transport base applied to audioContext.currentTime
             punchInUserTime = max(0, position)      // Bar 1 if pressed during the count-in
             punchInTime     = when the transport reaches punchInUserTime
   postMessage(START_RECORDING { recordingStartFrame: round(punchInTime × sampleRate), headLength, sessionId })
   ```
6. **Start transport** (stopped only). `onStartPlayback(startAt)` synchronously calls `multitrack.play(startAt)` and starts the clicks from the same base. *(Past: playback started later, in a React effect, at its own `currentTime + 0.1`.)*
7. `onSetIsPlaying(true)`, `onSetIsRecording(true)`.

### Worklet (`public/worklets/recorder.worklet.js`)
- `START_RECORDING`: `_recordingStartFrame = recordingStartFrame` (falls back to the worklet's `currentTime × sampleRate`), `_anchoredFrame = _recordingStartFrame`, `_headLength = headLength`.
- `process()`: copies each 128-sample quantum into a pre-allocated 4096-sample accumulator; when full (~93 ms) it is sliced into `_rollingBuffer` with its start frame. While not recording (or `currentFrame < _recordingStartFrame`) the rolling buffer is trimmed to 2 s; from `_recordingStartFrame` on, trimming stops.
- `STOP_RECORDING` → next `process()`: `_pushAccumulator()` then `_flush()`:
  - `headCutoffFrame = _recordingStartFrame − floor(headLength × sampleRate)`
  - chunks entirely before `headCutoffFrame` are dropped, partially overlapping chunks are cut, the rest is concatenated
  - posts `RECORDING_STOPPED { audioData, anchoredFrame, firstFrame, stoppedFrame, rollingOffset, sessionId }`
- `src/audio/recording/buffer-core.ts` is a pure-TS mirror of this flush logic with unit tests — keep the two in sync.

### Stop (`RecordingEngine.handleAudioWorkletStop`)
1. Early-exit paths (no data, no track, no AudioContext, cancelled) all run `cleanup()` so `isRecording` never sticks `true`.
2. **Latency compensation** (`latencyComp.ts`, devhistory §AE). Calibrations are filed under the audio setup
   (`packages/audio-latency/src/setup.ts`): microphone ID, output ID, and whether the browser processes the sound.
   | Setup | `latencyCompMs` |
   |---|---|
   | Calibrated | `totalRoundtripMs + extraLatencyMs`: the measured delay as it is |
   | Not calibrated | `outputLatency + baseLatency + defaultHWCompMs(outputLatency) + extraLatencyMs`, a guess from what the browser reports (`outputLatency` steadied: highest reading of the last 2 s, devhistory §AO) |

   *(Past: filed under microphone ID + `outputLatency` rounded to 5 ms, and the change in browser-reported latency since calibrating was added to the measured delay. Older entries no longer match.)*
   The figures are kept with the take as `latency { setupKey, setupName, measured, delayMs, extraMs, stallMs }`, also in saved songs and `.awnn` files
   (2026-12-17, devhistory §AL). After calibrating, `placeWithDelay()` works out from them where the last take belongs; if the user agrees, that becomes its
   `originalStartPosition`, so Reset leads there too. A take moved by hand is recognised by `startPosition ≠ originalStartPosition`.
3. **Placement** (`clipStart()`):
   ```
   head     = (anchoredFrame − firstFrame) / sampleRate   // what was really captured
   startPos = punchInUserTime − head − latencyCompMs / 1000
   ```
   *(Past: `(punchInUserTime + timeError) − headLength − latencyComp`, where `timeError` was always ≈ 0.)*
4. Build `AudioBuffer`, pre-compute peaks, create WAV blob/URL, `onAddPhrase({ startPosition: startPos, headLength, anchoredFrame, originalAnchoredFrame, … })`.

### Stopping before the punch-in
Stopping during the count-in means nothing has been recorded yet: the worklet reports
`stoppedFrame ≤ anchoredFrame`, no clip is made, and `RecordingNotice` says so.
*(Past: described as a clock misalignment that made `_flush()` drop every chunk. Measured on
2026-12-15: it was this case. `recordingStartFrame` was still in the future, so all chunks were
older than `headCutoffFrame`.)*

### Checking it
`npm run test:sync` builds the app, runs it in headless Chromium and fails if tracks, clicks and
clips disagree by more than 1 ms. `timeline.test.ts` covers the arithmetic in `npm run test`.
`npm run test:phone` runs the same checks, muted, in the browser of an Android phone on a USB cable (devhistory §AM).

---

## Playback Flow
1. Clips are placed at `startPosition + secondsPerBar + track.offset` (RealTime) in `MultiTrack`.
2. `WebAudioPlayer.restart()` starts each clip from the shared start point; at the clip's start the offset is 0 — the whole buffer plays from position 0, head first. `_anchoredFrame` / `_headLength` on the player are metadata only.
3. **One start point for everything** (`MultiTrack.startFrom`, devhistory §AI): Play, a jump, a loop's return and a tempo change give all
   clips the same new start, 0.05 s ahead (0.1 s for Play), and the `schedule` event gives it to the clicks. Between these moments
   nothing is corrected: all tracks run on one clock. A moved clip joins the existing start point (so does one added with `addTrack()`, which the app does not use now).
4. The playhead shows what is *heard* (rendered position − `outputLatency`, steadied by `steadyOutputLatency()`: Android browsers report it jumping once a second, devhistory §AO); it never moves a track. *(Past: each frame's raw value.)*
5. Loops return on the audio clock, scheduled up to 0.3 s ahead, without a gap. Recording switches the loop off for the take.
6. Tempo and time signature cannot change during a take or while the microphone gets ready.

*(Past, until 2026-12-16: after a seek, `updatePosition()` resumed clips paused at their end, and any clip more than
`precisionSeconds = 0.3` s from the playhead was moved to it.)*

## Move / Nudge / Reset
- **Move** (`store.updatePhrasePosition`): `anchoredFrame = originalAnchoredFrame + round((newPosition − originalStartPosition) × sampleRate)` (falls back to `anchoredFrame + round(delta × sampleRate)` for clips without `originalStartPosition`); envelope nodes inside the clip shift by `delta`. *(Past: `originalAnchoredFrame + round(delta × sampleRate)` using only the latest move's delta, so the anchor was wrong after two or more moves.)* `shiftAllPhrases` (used when a nudge would go below 0) does not update anchors.
- **Reset** (`TakeBar`): restores `startPosition = originalStartPosition` (the exact `startPos` computed at stop time, including `timeError` and latency compensation) via `updatePhrasePosition` — so envelope nodes move back with the clip and negative pre-roll positions are kept — and sets `anchoredFrame = originalAnchoredFrame`. Shown only for recorded clips that have `originalStartPosition`.
  *(Past: `max(0, originalAnchoredFrame / sampleRate − secondsPerBar − headLength)` — wrong once the anchor became an absolute AudioContext frame, and it ignored latency compensation.)*

## Undo / Cancel
- **Long-press Record (2 s)**: removes the last recorded clip; playhead jumps to its start.
- **Mute button during recording** becomes Cancel (amber ↺): discards the take, pauses, seeks to recording start.
- Play/Pause or Record during recording: stops recording **and** pauses.
- All seek paths are blocked while recording.

---

## Implementation Files

| File | Purpose |
|------|---------|
| `public/worklets/recorder.worklet.js` | Rolling buffer, accumulator, flush |
| `src/audio/recording/buffer-core.ts` | Testable mirror of the flush logic |
| `src/audio/recording/RecordingEngine.ts` | Start/stop, latency compensation, clip placement |
| `src/lib/multitrack/multitrack.ts` | Clip placement, seek/resume |
| `src/lib/multitrack/webaudio.ts` | `WebAudioPlayer.playAt()` |
| `src/components/TakeBar.tsx` | Per-clip head length, nudge, reset |
| `src/store/useStore.ts` | `headLength`, `startupDelayMs`, `bufferSafetyMs`, `extraLatencyMs`, `deviceLatencyCache`, `sampleRate` |
