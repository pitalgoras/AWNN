# Audio Engine & Interaction Specifications

This document outlines the logic, edge cases, and UX decisions for the multitrack audio engine.

> **Status (reconciled with code 2026-11-30):** Sections 1–6 describe current behaviour unless marked
> **Planned**. Recording details live in `RECORDING_LOGIC.md`. Superseded designs and past
> defaults are collected in `ARCHITECTURE_HISTORY.md`; the May 2026 changelog is kept verbatim
> in the appendix at the end of this file.

## 1. Global Locks & Interaction Modes
To prevent accidental edits during playback and mixing, the main toolbar has two lock toggles (mixer mode only). Both are **locked by default** (`moveLocked: true`, `envelopeLocked: true`).
*   **Clip Movement Lock (Padlock):** When locked, click-dragging on the tracks scrolls the view. When unlocked, clips can be dragged to reposition them on the timeline.
*   **Envelope Lock:** Prevents accidental modification of volume automation nodes. When unlocked, the selected track expands to give a larger canvas for automation editing.

## 2. Envelope Automation Logic
*   **Interpolation:** Volume is calculated using linear interpolation between nodes.
*   **Hold Values:** Before the first node and after the last node, the volume is held at that node's value (dashed lines in the editor).
*   **Relative Volume:** Envelope values (0.0–1.0) multiply the track's base volume slider.
*   **Clip Sync:** When a clip is moved, envelope nodes inside its time range shift by the same amount.
*   **Drag-to-Delete:** Nodes are deleted by dragging them vertically far outside (60px+) the track boundaries.

## 3. Recording, Pre-roll & Tempo Logic
*   **Timelines:** *UserTime* is what the user sees (Bar 1 = 0; the pre-roll bar is negative). The engine works in *RealTime* = UserTime + `secondsPerBar`. Phrase `startPosition` is stored in UserTime.
*   **Pre-roll Mode** (`always` / `recording only` / `none`): affects PLAYBACK timing only — when recording from a stopped transport, playback seeks back one bar for a count-in. Recording while already playing never counts in.
*   **Continuous Recorder Pattern:** the recorder AudioWorklet runs continuously while the mic stream is open, keeping a 2 s rolling buffer on the audio thread (fed through a pre-allocated 4096-sample accumulator, ~11 allocations/s). This removes mic cold-start latency and supplies the clip "head". No `MediaRecorder` is used.
*   **Head:** the last `headLength` seconds (per clip, 0–1 s, default **0.5 s**) before the recording start frame. It is part of the clip and is played back.
*   **Recording anchor:** tracks, metronome and recorder share one start time (`src/audio/time/timeline.ts`); clip placement is `punchInUserTime − captured head − latencyComp`. See `RECORDING_LOGIC.md`. *(Past: the main thread sends an absolute `recordingStartFrame = round((ctx.currentTime + startupDelay + preRollOffset) × sampleRate)`; clip placement is `punchInUserTime + timeError − headLength − latencyComp`. Full flow: `RECORDING_LOGIC.md`. Planned replacement: `SINGLE_CLOCK_MIGRATION.md`.)*
*   **`startupDelayMs`** (default 150 ms) and **`bufferSafetyMs`** (default 100 ms) are editable in Dangerous Settings (Advanced Settings).
*   **Tempo Control (BpmInput):**
    *   **Interaction:** Direct typing (3-digit), vertical scrubbing (drag-to-change), and Up/Down arrow keys.
    *   **State Sync:** `key={bpm}` forces re-initialization from global state, preventing render loops while keeping the local input accurate.
*   **Metronome Settings:** dedicated `MetronomeModal` for BPM, time signature, metronome volume and grid toggles.
*   **Timeline Grid Performance:** virtualized — only visible beat/bar lines are rendered.
*   **Audio Integrity:** Clips are stored at absolute time. Changing BPM moves the grid and metronome but does NOT stretch or move existing clips. With clips in the song, changes made in the dialog are collected and asked about once, when it is closed; without clips they apply at once. *(Past: the question existed only for `BpmInput`, which is not shown.)*
*   **Metronome:** live `AudioWorkletProcessor` (`metronome.worklet.js`, `'metronome-processor'`) placing pre-rendered click samples (`ClickRenderer`, gain baked in) using the global `currentFrame`. Whenever the tracks get a new start point (`schedule` event of the multitrack: Play, Record, jump, loop, tempo change), `startClicks` computes the first beat from it and calls `MetronomeEngine.startAt()`, which posts `START_AT { nextBeatFrame, beatIndex, beatsPerBar, barTempo[], barStartFrame, switchFrame }`. Clicks before `switchFrame` go on as they were. `barTempo` has one entry per bar (the app sends one; kept for the planned per-bar tempo, see `FUTURE_ENHANCEMENTS.md`), counted from the bar of the first click; `barStartFrame` is the AudioContext frame where that bar begins. `framesPerBeat` is not rounded. The metronome is not a track; mute lives on the header button, and the `'metronome'` entry in the store's `tracks` only holds its volume and mute. *(Past, until 2026-12-16: On playback start the main thread computes the next grid-aligned beat after `currentTime + startupDelayMs` and calls `MetronomeEngine.startAt()`, which posts `START_AT { nextBeatFrame, beatIndex, beatsPerBar, barTempo[], barStartFrame }`. `barTempo` is indexed by bar (single entry today; designed for per-bar tempo maps). `barStartFrame` is the AudioContext frame of project bar 0. When recording from stopped, the metronome is started inline from `RecordingEngine.startRecording()` using the same `currentTime` snapshot. Seek re-sync uses the multitrack's `startAudioTime`/`startMultitrackTime` base so play and seek share one timebase.)*
*   **Cues & Navigation:**
    *   **Cues:** markers on the timeline, shown in the transport bar and the cues panel.
    *   **Bar.Beat Display:** the transport shows position as `Bar.Beat`; UserTime 0.0 = Bar 1.1.

## 4. Latency Compensation & Sync

*   **Visual Sync:** the playhead is drawn at `currentTime − outputLatency` so the cursor matches what the user hears. The figure is steadied (`steadyOutputLatency()`, highest of the last 2 s; devhistory §AO). The bar ruler is drawn inside the scrolling content, so it moves with the playhead in the same frame.
*   **Recording Sync:** `latencyCompMs` is subtracted from the clip start. A calibrated setup uses its measured delay as it is; otherwise it is a guess from browser-reported latency. Setups are recognised by device IDs. See `RECORDING_LOGIC.md` and devhistory §AE.
    *(Past, until 2026-12-16: *   **Recording Sync:** `latencyCompMs` is subtracted from the clip start. `outputLatency`/`baseLatency` are read directly from the AudioContext at stop time. Three paths: 1. Cached device profile with capture-time latencies: `browserLatency + (totalRoundtrip − captureBrowserLatency) + extraLatencyMs` 2. Legacy cached profile: `totalRoundtrip + extraLatencyMs` 3. No profile: `browserLatency + defaultHWCompMs(outputLatency) + extraLatencyMs`, with `defaultHWCompMs = outputLatency === 0 ? 60 : round(1.25 × outputLatencyMs)` *   **Device profiles:** `deviceLatencyCache[deviceFingerprint]`, fingerprint `${inputDeviceId}-${round(outputLatencyMs/5)×5}`, written by the calibration modals (`VisualCalibrationModal`: visual alignment or automatic `LatencyCalibrator` probe).)*
*   **`anchoredFrame` / `originalAnchoredFrame`:** stored per phrase; `originalAnchoredFrame` is the Reset/Undo reference.
*   **Track Offset:** per-track manual `offset` (seconds), added when placing clips in `useAudioEngine.ts` (`startPosition + secondsPerBar + offset`).
*   **Sample-Accurate Playback:** all playback uses `AudioBufferSourceNode` (`WebAudioPlayer`), scheduled on the AudioContext clock.
*   **Sync Implementation:**
    *   **Playback offset:** `offset = playedDuration` (whole buffer including head)
    *   **Move/Nudge:** `anchoredFrame = originalAnchoredFrame + round((newPosition − originalStartPosition) × sampleRate)` *(Past: used only the latest move's delta.)*
    *   **Reset (TakeBar):** `startPosition = originalStartPosition`, `anchoredFrame = originalAnchoredFrame` (see `RECORDING_LOGIC.md`). *(Past: derived from `originalAnchoredFrame / sampleRate − secondsPerBar − headLength`.)*
    *   **One start point:** all clips and clicks start from it and are not corrected afterwards (`MultiTrack.startFrom`, see `RECORDING_LOGIC.md`). *(Past: clips more than `precisionSeconds = 0.3` s from the playhead were moved, in `MultiTrack.updatePosition()`.)*

## 5. Selection & Interaction
*   **Intelligent Phrase Selection:** double-clicking a track selects the phrase under the playhead and opens the `TakeBar` (long-press also activates it).
*   **Track Expansion:** selecting a track while the Envelope Lock is off expands it for automation editing; waveforms re-center vertically. Track heights are otherwise elastic (fill available height, min 40 px).
*   **Recording guards:** all seek paths are blocked while recording; the Mute button becomes Cancel; long-press Record (2 s) undoes the last take.

## 6. Performance Optimizations

### Audio Engine Rendering
*   **Updates:** adding or removing a clip rebuilds the `MultiTrack` (`trackStructureHash`); zoom, volume, mute/solo, clip moves and tempo changes do not. *(Past: described as adding clips incrementally via `addTrack()`, §22. The method exists but the app does not call it now.)*
*   **Dynamic Syncing:** track properties and clip positions are pushed to the engine with targeted calls (e.g. `setTrackStartPosition`, `zoom`) to avoid canvas redraws.
*   **Throttled State Updates:** the transport `currentTime` is polled in a rAF loop and written to the store at ~10 fps; MultiTrack's own `startSync()` loop runs at display rate for audio scheduling and the cursor.
*   **Component Isolation:** high-frequency UI (`TransportTimeDisplay`, playhead) is isolated so `App` does not re-render on every tick.

---

## Planned (not implemented)

The following behaviour was specified during the Gemini/AI Studio phase but **has no implementation** in the current code (no overlap, crossfade or focus-mode modules exist; clip edge resize is disabled in `multitrack.ts`). It is kept as the design target.

### P1. Dragging, Trimming & Extending
*   **Trimming/Extending Edges:** drag the left or right edge of a clip to trim silence or extend the clip.
*   **Strict Bounds:** extending is bounded by the original recording length.
*   **Collisions:** extending into an adjacent clip triggers the Overlap Solver menu.

### P2. Overlap Resolution & The Solver Menu
When a clip is dragged and dropped (or extended) so that it partially overlaps another clip, the **Overlap Solver** floating menu appears.

#### Complete / Multiple Overlaps (Destructive)
*   If a clip is dropped such that it completely swallows another smaller clip, or overlaps multiple clips simultaneously, the underlying clips are destructively overwritten (deleted/trimmed) to maintain predictable, tape-style logic.

#### Partial Overlaps (The Floating Menu)
For simple edge overlaps, a dismissible floating menu appears offering the following choices:
*   **Left over Right (Icon):** Applies a 0.5s fade-out to the Left clip and a 0.5s fade-in to the Right clip at the transition point.
*   **Left under Right (Icon):** Applies a 0.5s fade-out to the Right clip and a 0.5s fade-in to the Left clip.
*   **Undo:** Reverts the drag/drop or punch-in action completely.
*   **Record same take again:** Deletes the newly recorded/dropped clip, moves the playhead back to the original start time of that clip, and immediately arms/starts recording again.

#### Menu Mechanics
*   **Envelopes:** The crossfades are achieved using volume envelopes (automation curves). The clips remain visually overlapping so the user can see the underlying audio.
*   **Dismissal & Default:** The menu is dismissible by clicking anywhere outside of it. 
    *   If the user has already clicked a choice (e.g., "Left over Right"), clicking away simply closes the menu and leaves that choice applied.
    *   If the user clicks away *without* ever making a choice, the **default overlap choice** is automatically applied: **The new clip fades IN over the old clip at its start, and fades OUT under the old clip at its end.** (Essentially, the new clip sits "on top" in the middle, but tucks under at the edges).
*   **Double Overlaps (Bridging):** If a clip is dropped such that it partially overlaps *two* different clips (e.g., bridging a gap and overlapping both edges), the system will trigger the Overlap Solver menu twice in sequence. The first menu resolves the left overlap; once dismissed, the second menu appears to resolve the right overlap. Both default to the standard logic if ignored.
*   **Envelope Tweaking:** While the menu is active (and after a choice is made), Envelope Lock is temporarily bypassed, allowing the user to manually tweak the 0.5s crossfade nodes.

### P3. Focus Mode Playback
When a user selects an overlap resolution choice from the floating menu, the system automatically previews the result using **Focus Mode**.
*   **Playback Bounds:** Playback automatically starts 1.5 seconds before the 0.5s crossfade, and stops 1.5 seconds after the envelope ends (3.5 seconds total preview).
*   **Audio Ducking & Persistence:** During Focus Mode, the track currently being edited plays at normal volume. All other non-muted tracks in the project are temporarily ducked by 30% to allow the user to critically monitor the crossfade. **Focus Mode (and the 30% ducking) remains active for as long as the user is in the Overlap Solver menu**, allowing them to repeatedly preview and tweak the envelopes without the full mix interfering.

---

## Appendix — Historical changelog (May 2026)

Kept verbatim for reference. Several items are superseded: `HW_COMP_MS = 171` (now a 1.25× `outputLatency` heuristic), `headLength` default 1.0 s (now 0.5 s), relative `frameOffset` (now absolute `recordingStartFrame`), and the store-based latency read (now read from the AudioContext at stop time). See `ARCHITECTURE_HISTORY.md`.

The original section 6 also described a **Development Environment (Monaco Editor)** limitation: the project was first built inside Google AI Studio, whose sandboxed iframe blocked Web Workers, so Monaco did syntax work on the main thread and caused UI freezes while editing. This no longer applies to local development.

### A1. Latency Compensation — May 2026 (historical)

#### anchorFrame Migration
1. ✅ **AudioWorklet mandatory** — `MediaRecorder` fallback removed entirely
2. ✅ **`anchoredFrame`** stores absolute AudioContext clock frame of punch-in (`punchInUserTime_Real × sampleRate`)
3. ✅ **`startPosition = punchInUserTime - headLength`** — visual clip computed directly from UserTime, independent of anchorFrame
4. ✅ **`playAt()` offset = `playedDuration`** — plays entire buffer (head + recording) from position 0
5. ✅ **`headLength` per clip** — editable in TakeBar, stored on phrase at creation time. Single-buffer approach: rolling buffer stops trimming at `_recordingStartFrame`, `_flush()` extracts head from last `headLength` seconds before start, then includes definitive recording. No separate `_audioData` stream.
6. ✅ **`originalAnchoredFrame`** — preserved for Reset/Undo operations
7. ✅ **Metronome `headLength = 0`** — plays from buffer start, no skip
8. ✅ **AudioWorklet re-load guard** — `addModule` try/catch for second recording attempts
9. ✅ **`startupDelayMs` (150ms) + `bufferSafetyMs` (100ms)** — named constants, editable in Dangerous Settings, used in `punchInUserTime_Real` computation
10. ✅ **Incremental `addTrack`** — `addTrack` now inserts new track entries (container + wavesurfer + audio) instead of just warning. No full multitrack rebuild needed for recordings.
11. ✅ **Removed `useEffect([tracks])`** — eliminated race condition that overwrote good audio data with broken nested format. All track updates handled by `onAddPhrase` callback + `trackStructureHash` rebuild.
12. ✅ **Muting by volume** (2026-12-17, devhistory §AP) — `WebAudioPlayer.muted` sets a separate gain node to 0 or 1 and never disconnects: Chromium does not advance a source cut from the output, so a clip unmuted when the playhead reached it played late by the output latency plus up to a frame, until the next jump. *(Past: disconnect on mute and reconnect on unmute; before that, the reconnect condition was always false, so a clip muted during pre-roll stayed silent.)*
13. ✅ **Pattern-based latency calibration** — new `calibration.worklet.js` for sample-accurate rising edge detection. Test signal: 500ms sustain (wakes Bluetooth) + 5 peaks at non-regular intervals [100,140,100,100,140]ms. Pattern matching eliminates false positives. `LatencyCalibrator.ts` rewritten to use worklet + pattern matching.
14. ✅ **Metronome frame counter fix** — replaced private `this.currentFrame` with global `currentFrame` in `metronome.worklet.js`. The private counter diverged from the audio clock when Chromium skipped render quanta under CPU load (scrolling), causing permanent offset between live metronome and recorded playback. Removed `resetToFrame(0)` call from `useAudioEngine.ts` which reset metronome to frame 0 while multitrack started from `currentTime`. See `docs/devhistory.md` section J.
15. ✅ **Metronome `START_AT` + `barTempo`** — first beat now aligns to the next grid bar.beat after `currentTime + startupDelayMs`, not to raw `currentFrame`. Worklet accepts `START_AT { nextBeatFrame, beatIndex, beatsPerBar, barTempo[], barStartFrame }`. `barTempo` indexed by bar number, extensible for per-bar tempo maps. `barStartFrame` provides the AudioContext origin of bar 0 for bar-indexed lookups. `MetronomeEngine.startAt()` method added. See `docs/devhistory.md` section K.

#### Latency Compensation Refactor (May 2026)
16. ✅ **`_headLength` sent per-recording via START_RECORDING** — removed broken `this.processorOptions.headLength` (always undefined). Worklet now receives `headLength` in the START_RECORDING message, matching the per-clip setting. Rolling buffer set to 2.0s (headLength never exceeds 1s).
17. ✅ **`frameOffset` for pre-roll alignment** — worklet anchor = `currentFrame + frameOffset` where `frameOffset = startupDelay + max(0, punchInUserTime − recordStartUserTime)`. Eliminates 1-bar offset in count-in=always mode.
18. ✅ **Synchronous latency read from store** — removed the separate `useEffect([outputLatencyMs, baseLatencyMs])` and the `devicechange` listener. `handleAudioWorkletStop()` now reads `useStore.getState().outputLatencyMs` + `baseLatencyMs` synchronously at stop time. No more React effect timing races between recordings.
19. ✅ **HW_COMP_MS = 171ms** — browser-reported outputLatency + baseLatency propagated correctly, 59ms removed from magic constant.
20. ✅ **Metronome synced from `startRecording()` inline** — metronome started synchronously with the same `audioContext.currentTime` snapshot, guarded by `recordingMetronomeSyncedRef`. Eliminates take-to-take metronome timing jitter from React useEffect delay.

#### Files Modified
- `public/worklets/recorder.worklet.js` — single buffer approach: `_flush()` extracts head from last `headLength` seconds before `_recordingStartFrame`, rolling buffer stops trimming at capture start; no `_audioData`
- `src/audio/recording/RecordingEngine.ts` — restored `punchInUserTime_Real` computation; `punchInUserTime` for `isCurrentlyPlaying` uses store `currentTime` (fixes clip-in-future bug); named `startupDelay`/`bufferSafety` constants
- `src/lib/multitrack/webaudio.ts` — fixed `muted` setter: gainNode reconnects unconditionally on unmute (was stuck disconnected after pre-roll mute)
- `src/lib/multitrack/multitrack.ts` — `addTrack()` `else` branch now inserts new entry incrementally (no full rebuild required for recordings); non-anchored tracks get `headLength: 0`
- `src/hooks/useAudioEngine.ts` — added `trackId: track.id` to `trackOptions` for `addTrack` fallback search; async IIFE, fire-and-forget resume, sampleRate in store
- `src/App.tsx` — removed `syncedTrackIdsRef` guard, removed entire `useEffect([tracks])` race, added Dangerous Settings UI

#### Replaced Approaches
- ~~`audioOffset = -(headDuration + latencySec)`~~ → `anchoredFrame` + `headLength`
- ~~`WebAudioPlayer` with `offset` param~~ → `playedDuration` offset (plays all audio)
- ~~`startPosition = anchorFrame/sr − sPB − headLength`~~ → `startPosition = punchInUserTime − headLength`
- ~~`captureImmediately` flag~~ → unconditional `_recordingStartFrame = _anchoredFrame` in worklet
