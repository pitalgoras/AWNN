# Recording Logic & Features

> **Status (reconciled with code 2026-11-30):** describes the *current* implementation
> (devhistory §V — absolute `recordingStartFrame` + `timeError` reconciliation).
> The planned replacement is in `SINGLE_CLOCK_MIGRATION.md`.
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
| **`startupDelayMs`** | Estimated delay (default 150 ms) between `onSetIsPlaying(true)` and audible playback start. Dangerous Settings. |
| **`bufferSafetyMs`** | Extra wait (default 100 ms) before recording from a stopped transport with pre-roll `none`, so the rolling buffer holds a full head. Dangerous Settings. |
| **`headLength`** | Per-clip head length, 0–1 s, store default **0.5 s**. Editable per clip in `TakeBar`. |

---

## Recording Flow (`RecordingEngine.startRecording`)

1. **Punch-in time.** If playing: `punchInUserTime = store.currentTime` (playhead). If stopped: `max(0, store.currentTime)`. Recording is refused if `punchInUserTime < 0`.
2. **Stream / worklet.** `initStream()` → `initAudioWorklet()` on first use (resume AudioContext **before** creating the `AudioWorkletNode` — Chrome doesn't wire the port on a suspended context).
3. **Prime the buffer.** Stopped + pre-roll `none`: wait `headLength + bufferSafety` before continuing.
4. **Seek.** `recordStartUserTime = punchInUserTime − secondsPerBar` when pre-roll is active, else `punchInUserTime`. Seek there only if not already playing.
5. **Anchor.**
   ```
   audioCtxNow         = audioContext.currentTime
   preRollOffset       = max(0, punchInUserTime − recordStartUserTime)
   recordingStartFrame = round((audioCtxNow + startupDelay + preRollOffset) × sampleRate)
   postMessage(START_RECORDING { recordingStartFrame, headLength, sessionId })
   ```
6. **Metronome.** When starting from stopped, the metronome is started inline from the same `audioContext.currentTime` snapshot (`onStartMetronome` → `START_AT`), not from a React effect.
7. **Start transport.** `onSetIsPlaying(true)`, `onSetIsRecording(true)`.

### Worklet (`public/worklets/recorder.worklet.js`)
- `START_RECORDING`: `_recordingStartFrame = recordingStartFrame` (falls back to the worklet's `currentTime × sampleRate`), `_anchoredFrame = _recordingStartFrame`, `_headLength = headLength`.
- `process()`: copies each 128-sample quantum into a pre-allocated 4096-sample accumulator; when full (~93 ms) it is sliced into `_rollingBuffer` with its start frame. While not recording (or `currentFrame < _recordingStartFrame`) the rolling buffer is trimmed to 2 s; from `_recordingStartFrame` on, trimming stops.
- `STOP_RECORDING` → next `process()`: `_pushAccumulator()` then `_flush()`:
  - `headCutoffFrame = _recordingStartFrame − floor(headLength × sampleRate)`
  - chunks entirely before `headCutoffFrame` are dropped, partially overlapping chunks are cut, the rest is concatenated
  - posts `RECORDING_STOPPED { audioData, anchoredFrame, rollingOffset, sessionId }`
- `src/audio/recording/buffer-core.ts` is a pure-TS mirror of this flush logic with unit tests — keep the two in sync.

### Stop (`RecordingEngine.handleAudioWorkletStop`)
1. Early-exit paths (no data, no track, no AudioContext, cancelled) all run `cleanup()` so `isRecording` never sticks `true`.
2. **Latency compensation** — `outputLatency` / `baseLatency` read **directly from the AudioContext at stop time** (Chrome reports a stale 0–8 ms before audio flows; the store values are for display only):
   ```
   browserLatencyMs  = outputLatencyMs + baseLatencyMs
   deviceFingerprint = `${inputDeviceId}-${round(outputLatencyMs / 5) × 5}`
   ```
   | Path | `latencyCompMs` |
   |---|---|
   | Cached profile with capture-time latencies (preferred) | `browserLatencyMs + (totalRoundtripMs − captureBrowserMs) + extraLatencyMs` |
   | Legacy cached profile | `totalRoundtripMs + extraLatencyMs` |
   | No profile | `browserLatencyMs + defaultHWCompMs(outputLatencyMs) + extraLatencyMs`, where `defaultHWCompMs = outputLatency === 0 ? 60 : round(1.25 × outputLatencyMs)` |
3. **Clock reconciliation**:
   ```
   expectedStart = recordingStartCtxTime + startupDelay + preRollOffset
   actualStart   = anchoredFrame / sampleRate
   timeError     = actualStart − expectedStart
   startPos      = (punchInUserTime + timeError) − headLength − latencyCompMs / 1000
   ```
   Because the worklet adopts the main-thread frame verbatim, `timeError` is ≈ 0 in practice — the estimated `startupDelay` is never actually measured. This is one motivation for `SINGLE_CLOCK_MIGRATION.md`.
4. Build `AudioBuffer`, pre-compute peaks, create WAV blob/URL, `onAddPhrase({ startPosition: startPos, headLength, anchoredFrame, originalAnchoredFrame, … })`.

### Known issue — pause during recording
If `START_RECORDING` is processed by the worklet after `recordingStartFrame` has already passed (or the frames are otherwise misaligned), `_flush()` can classify every chunk as older than `headCutoffFrame` and return `totalLength: 0`. The `cleanup()` safety net prevents a stuck record state, but the take is lost. Root-cause fix: `SINGLE_CLOCK_MIGRATION.md` (worklet latches its own start frame).

---

## Playback Flow
1. Clips are placed at `startPosition + secondsPerBar + track.offset` (RealTime) in `MultiTrack`.
2. `WebAudioPlayer.playAt()` uses `offset = playedDuration` — the whole buffer plays from position 0, head first. `_anchoredFrame` / `_headLength` on the player are metadata only.
3. After a seek, `MultiTrack.updatePosition()` resumes any clip audio that was paused at its end if the playhead is back inside it.
4. Drift resync threshold `precisionSeconds = 0.3` s.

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
