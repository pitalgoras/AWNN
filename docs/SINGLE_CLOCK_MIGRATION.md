# Single-Clock Migration Plan

> **SUPERSEDED (2026-12-15), kept for history.** One shared start time is in place by another
> route: see `devhistory.md` §AB and `RECORDING_LOGIC.md`. Do not implement Layers 1–2 below:
> clips recorded with a count-in would land about one bar late. The empty take described under
> "Problem" came from stopping during the count-in, not from clocks drifting apart.

> **Status: PLANNED — not yet implemented (checked 2026-11-30 on branch `only1clock`).**
> The code still uses the devhistory §V design: the main thread sends an absolute
> `recordingStartFrame` in `START_RECORDING`, and `RecordingEngine` applies a `timeError`
> correction at stop time (see `RECORDING_LOGIC.md`). The worklet does not yet emit
> `RECORDING_STARTED_CONFIRMED`, `useAudioEngine` still reads `MultiTrack.getCurrentTime()`,
> and the `getMultitrackTime` / `setMultitrackTimeGetter` store stubs are still present.
> `buffer-core.ts` (+ tests) already exists as the testable mirror of the flush logic.


## Problem

The pause-during-recording bug (`_flush()` returning `totalLength: 0` despite 18 chunks
in the rolling buffer) is a symptom of a deeper architectural issue: **three clock domains**
that can diverge.

| Domain | Source | Used for |
|--------|--------|----------|
| **AudioContext.currentTime** | Audio hardware monotonic clock | Worklet `currentFrame`, `WebAudioPlayer.playAt()`, `MultiTrack.startSync()` |
| ~~RealTime~~ | ~~`startMultitrackTime + elapsed`~~ — now uses `AudioContext.currentTime` directly in `startSync()` | Removed as separate domain |
| **UserTime** (store) | `MultiTrack.position - secondsPerBar` from rAF poll loop | All UI, recording punch-in time |

The root cause: the main thread computed `_recordingStartFrame` from
`AudioContext.currentTime + startupDelay + preRollOffset` and sent it to the worklet.
But the worklet's `onmessage` handler runs asynchronously — by the time it fires,
the worklet's `currentFrame` has advanced. The `_recordingStartFrame` from the main
thread and the worklet's `currentFrame` don't match, so `_flush()` head-cutoff
boundary clips all chunks.

**Result**: all chunks appear "too old" relative to `headCutoffFrame`, `totalLength = 0`.

## Principle

**One clock to rule them all.** All time — recording start/stop, playback position,
UI display — derives from `AudioContext.currentTime` (or equivalently the worklet's
`currentFrame`). No separate performance.now()-based RealTime. No `timeError`
correction.

- **Recording**: worklet records `_recordingStartFrame = currentFrame` at the first
  `process()` quantum after START_RECORDING (deferred start, Layer 1).
- **Playback position**: `MultiTrack.getCurrentTime()` returns
  `startMultitrackTime + (AudioContext.currentTime - startAudioTime - outputLatency)`
  during playback (`multitrack.ts:546-551`), which IS the AudioContext clock with
  position offset tracking for pause/resume — not a separate clock domain.
- **UI**: `userTime = getCurrentTime() - secondsPerBar` (same conversion as before,
  now guaranteed to share the base clock).

## What Stays the Same

| Concept | Rationale |
|---------|-----------|
| **Rolling buffer** | Purpose 1: capture head audio (pre-punch-in context). Purpose 2: bridge the message-passing gap between START_RECORDING and the first recording `process()` call. |
| **`headLength` subtraction from `startPos`** | Not a "shift" — the audio was captured before punch-in, it belongs on the timeline exactly where it was captured. The clip starts there because the audio starts there. |
| **`latencyCompMs` subtraction from `startPos`** | Hardware delayed the capture. We undo that delay, not "shift" anything. |
| **MultiTrack `startSync()` rAF loop** | Handles cursor sync and per-track WebAudioPlayer scheduling at 60fps. Kept as-is. |
| **`WebAudioPlayer`** | Uses `AudioContext.currentTime` for `playAt()` scheduling. Kept as-is. (The `_headLength` field is dead code — not used in playback.) |
| **Two rAF loops** | MultiTrack.startSync() = audio sync (60fps). useAudioEngine poll loop = UI updates (throttled ~10fps). Different concerns. |
| **`getCurrentTime()` from MultiTrack** | Still used in the useAudioEngine poll loop. MultiTrack internally derives position from `AudioContext.currentTime` during playback (`startSync`) and freezes on pause — correct behavior for UI time. |
| **Buffer-core.ts** | Extracted pure-logic test module matching the worklet's buffer/flush logic. Tests pass. |

## What Changes

### Layer 1: Worklet (`public/worklets/recorder.worklet.js`)

**Before:**
```
onmessage(START_RECORDING):
  _recordingStartFrame = event.data.value  // from main thread
  _anchoredFrame = _recordingStartFrame
  _isRecording = true
  reset session counters

process():
  accumulate audio (accStartFrame = currentFrame if accPos === 0)
  if (!_isRecording || currentFrame < _recordingStartFrame) trim buffer

onmessage(STOP_RECORDING):
  _flush() → { audioData, anchoredFrame: _recordingStartFrame }
```

**After:**
```
onmessage(START_RECORDING):
  _startRequested = true  // no frame data needed

process() — CHECK BEFORE ACCUMULATION:
  if _startRequested && !_isRecording:
    _isRecording = true
    _recordingStartFrame = currentFrame  // ← WORKLET'S OWN CLOCK
    _anchoredFrame = _recordingStartFrame
    _pushAccumulator()                   // flush partial pre-recording data
    _sessionProcessCount = 0
    _sessionPushCount = 0
    postMessage(RECORDING_STARTED_CONFIRMED {
      recordingStartedAtFrame: _recordingStartFrame
    })

process() — ACCUMULATION (unchanged logic, but accStartFrame now matches _recordingStartFrame)

_onmessage(STOP_RECORDING): (unchanged)
  _shouldStop = true
  // next process(): _pushAccumulator(), _flush() → { audioData, anchoredFrame }
```

**Result:** `_recordingStartFrame` always matches the worklet's `currentFrame` at the
first recording quantum. No stale frame. No clock mismatch in flush boundary math.

### Layer 2: RecordingEngine (`src/audio/recording/RecordingEngine.ts`)

**Before:**
```typescript
startRecording():
  punchInUserTime = store.currentTime  // UserTime from rAF (~10fps)
  audioCtxNow = audioContext.currentTime
  recordingStartFrame = Math.round((audioCtxNow + startupDelay + preRollOffset) * sampleRate)
  postMessage(START_RECORDING { recordingStartFrame })

handleAudioWorkletStop():
  expectedStartAudioTime = recordingStartCtxTime + startupDelay + preRollOffset
  actualStartAudioTime = anchoredFrame / sampleRate
  timeError = actualStartAudioTime - expectedStartAudioTime   // always ≈ 0
  actualPunchInUserTime = punchInUserTime + timeError
  startPos = actualPunchInUserTime - headLength - latencyCompMs / 1000
```

**After:**
```typescript
startRecording():
  punchInUserTime = store.currentTime  // still used for pre-roll seek
  // NO recordingStartFrame computation
  postMessage(START_RECORDING)  // no frame data
  recordingStartCtxTime = audioContext.currentTime  // for ctx→userTime mapping

on RECORDING_STARTED_CONFIRMED:
  recordedAtFrame = data.recordingStartedAtFrame

handleAudioWorkletStop():
  // Convert worklet's frame to userTime via elapsed ctx time from Record press.
  actualCtxTime = anchoredFrame / sampleRate
  recordingUserTime = punchInUserTime + (actualCtxTime - recordingStartCtxTime)
  startPos = recordingUserTime - headLength - latencyCompMs / 1000
```

**Result:** `startPos` derived from worklet's own frame via elapsed-AudioContext-time
bridge. No `timeError`, no `secondsPerBar` dependency.

### Layer 3: useAudioEngine poll loop (`src/hooks/useAudioEngine.ts`)

**Change:** The poll loop now derives time from `AudioContext.currentTime` with
explicit offset tracking refs, instead of calling `MultiTrack.getCurrentTime()`.

**Before:**
```typescript
const realTime = multitrackRef.current.getCurrentTime();
const userTime = realTime - currentSecPerBar;
```

**After:**
```typescript
const userTime = state.isPlaying
  ? playStartUserTimeRef.current + Math.max(0, audioContextRef.current.currentTime - playStartCtxTimeRef.current)
  : state.currentTime;
```

Two refs are added to `useAudioEngine`:
- `playStartCtxTimeRef` — captured at `AudioContext.currentTime` when play starts
- `playStartUserTimeRef` — captured at `store.currentTime` when play starts

Both refs are also reset on seek (same pattern as `MultiTrack.updatePosition()`'s
`!isInternal` guard at `multitrack.ts:474`).

**Result:** UserTime reads directly from `AudioContext.currentTime - offset`.
The offset tracking gives correct pause/resume behavior (same pattern as MultiTrack's
internal `startSync`). MultiTrack's own `startSync` rAF is unchanged — the change
is only in the main app poll loop that feeds the store.

### Layer 4: Cleanup

- Remove `getMultitrackTime` stub from store
- Remove `setMultitrackTimeGetter` 
- Remove `timeError`-related fields from RecordingEngine
- Remove `recordingStartCtxTime`, `recordingStartDelay`, `recordingPreRollOffset`
  from RecordingEngine if no longer referenced
- Verify `seekTo` still works (it converts UserTime internally, unaffected)

## Testing Order

1. **Layer 1**: Update worklet, run existing buffer-core tests to verify flush
   behavior is unchanged. Deploy to dev and confirm `RECORDING_STARTED_CONFIRMED`
   appears in console with a frame value close to main thread's AudioContext time.
2. **Layer 2**: Update RecordingEngine. Test: record a clip, verify `startPos`
   matches worklet frame - headLength - latencyComp. Verify pause bug doesn't
   occur (no `totalLength: 0` on short first recording).
3. **Layer 3**: Implement AudioContext-based poll loop with ref offset tracking.
   Test: play, pause, seek, resume — verify no time jump. Record a clip and verify
   `startPos` is consistent with worklet's frame.
4. **Layer 4**: Cleanup dead code. Run full test suite.

## Nuances to Remember

- The head audio is **played**, not skipped. It's real captured audio that belongs
  at its captured position on the timeline.
- `headLength` in `startPos` is not a "shift" — the clip starts where its audio
  starts. The head is the pre-punch-in portion.
- `latencyCompMs` in `startPos` undoes the hardware capture delay. It's a
  correction, not a shift.
- The rolling buffer's two purposes (head capture + bridging message delay) remain
  essential even with deferred start.
- The worklet's `_headLength` property in `WebAudioPlayer` is dead code — not
  used in playback offset. The offset comes entirely from `startPos` in the
  multitrack timeline math.
