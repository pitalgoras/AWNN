# Architecture History — Past Architectures & Past Defaults

This document preserves superseded designs, formulas and default values so that
older docs, commit messages and `devhistory.md` sections can be read in context.
**Nothing in this file describes the current code** — for that, see
`RECORDING_LOGIC.md`, `AUDIO_LOGIC_SPECS.md` and `SPECS.md`.

Last reconciled against code: 2026-12-16 for §1, §2 and §5 (branch `one-start-time`); the rest 2026-11-30; §9 added 2026-12-07.

---

## 1. Recording start / clip-sync approaches

Each generation replaced the previous one. Section references are to `devhistory.md`
unless stated otherwise.

| # | Period | Approach | Why it was replaced |
|---|--------|----------|---------------------|
| 1 | ≤ Apr 2026 | **MediaRecorder** continuous recorder, `performance.now()` timing, session-ID guard against stale `onstop` (`REFACTORING_LOG.md`) | MediaRecorder runs on its own clock, not the AudioContext clock — playback and capture jitter independently. Removed entirely; AudioWorklet is now mandatory. |
| 2 | May 2026 | **Worklet records from `currentFrame − sampleRate`** (fixed 1 s head), then `recordingStartTime_Real` sent from main thread; temporary `startPos = punchInUserTime − 1.0` | Head length was a full bar when the message arrived early in pre-roll. |
| 3 | May 2026 (§21) | **`audioOffset = −(headDuration + latencySec)`** applied at playback | Time→frame conversions lost precision; visual and audible positions disagreed. |
| 4 | May 2026 (v0.9.0, `AUDIO_ENGINE_WORKLET_MIGRATION.md`) | **`performanceStartFrame`** from `punchInUserTime_Real`; `anchoredFrame = performanceStartFrame − floor(userTime × sr)`; `captureImmediately` flag; `playAt()` offset = `playedDuration + headLength − anchoredFrame/sr` | Double-counted the bar offset (`.opencode/plans/sync-fix-plan.md`): at clip start the offset clamped to 0 and played the wrong audio. |
| 5 | May 2026 (§L) | **Relative `frameOffset`**: main thread sends `frameOffset = startupDelay + max(0, punchInUserTime − recordStartUserTime)`; worklet sets `_anchoredFrame = currentFrame + frameOffset`. `startPosition = punchInUserTime − headLength`. | Two clock readings (main-thread `ctx.currentTime` vs worklet `currentFrame`) disagree by up to 128 frames; `startupDelay` was an estimate, never measured; the worklet's anchor was ignored when placing the clip. |
| 6 | Jun 2026 to 2026-12-15 (§V) | **Absolute `recordingStartFrame`** computed on the main thread + **`timeError` reconciliation** at stop time | The start of playback was an estimate, so clips were up to 577 ms off (§AB). *(The "pause-during-recording bug" was a stop during the count-in.)* |
| 7 | never built | **Single clock / deferred start** — worklet latches `_recordingStartFrame = currentFrame` itself on the first `process()` after `START_RECORDING` | `SINGLE_CLOCK_MIGRATION.md`, superseded by 8: it would put clips with a count-in a bar late. |
| 8 | 2026-12-15 → **current** (§AB) | **One start time** for tracks, clicks and recorder (`timeline.ts`); punch-ins from the transport's base; the head as really captured | See `RECORDING_LOGIC.md`. |

### Past `playAt()` offset formulas (`src/lib/multitrack/webaudio.ts`)

| Generation | Formula |
|---|---|
| v0.9.0 | `offset = playedDuration + headLength − anchoredFrame / sampleRate` (clamped) |
| sync-fix "Option B" proposal | `offset = playedDuration + headLength` (skip head) |
| **current** | `offset = playedDuration` — the head is part of the clip and is played |

`WebAudioPlayer._anchoredFrame` / `_headLength` survive as metadata only.

### Past TakeBar Reset formulas

| Generation | Formula |
|---|---|
| v0.9.0 | `startPosition = originalAnchoredFrame / sampleRate − headLength` |
| May 2026 | `startPosition = max(0, originalAnchoredFrame / sampleRate − secondsPerBar − headLength)` — broken once the anchor became an absolute AudioContext frame (generations 5–6); also ignored latency compensation and clamped pre-roll clips to 0 |
| **current** (2026-11-30) | `startPosition = originalStartPosition` (stored at record time) via `updatePhrasePosition`, `anchoredFrame = originalAnchoredFrame` |

### Past recorder-worklet buffer designs

- **Separate `_audioData` stream + rolling buffer prepended on flush** (`_rollingBufferDuration = max(2.0, headLength + 1.0)`), returning `[combinedData, performanceStartFrame, rollingOffset]`.
- **Per-quantum allocation**: a new `Float32Array(128)` pushed every `process()` call (~344 allocations/s). Replaced by the 4096-sample accumulator (§37); the accumulator initially shipped with two bugs (write index `0`, `_accPos = tailLen`) that produced empty clips (§38).
- **`processorOptions.headLength`** — never actually received by the worklet, so `_headLength` silently stayed at 1.0 s. Replaced by `headLength` in the `START_RECORDING` message (§L).

---

## 2. Latency compensation — past defaults

| Period | Fallback hardware compensation (no calibration profile) | Notes |
|---|---|---|
| early | `globalLatencyMs + extraLatencyMs` (manual / single auto-calibration value) | `globalLatencyMs` setting no longer exists. |
| May 2026 | `HW_COMP_MS = 730` | Accidentally absorbed the 500 ms `processorOptions.headLength` bug + ~230 ms real latency. |
| May 2026 (§L) | `HW_COMP_MS = 230` → **`171`** | After fixing the head bug and propagating `outputLatency + baseLatency` separately. |
| **current** (since `51855c8`, 2026-05-25), only for setups never calibrated | `defaultHWCompMs(outputLatencyMs)` = `60` if `outputLatency` is 0 (Firefox), else `round(1.25 × outputLatencyMs)` | In `latencyComp.ts`. A measured delay is used as it is, without the browser's figures (§AE). *(Past: added to them.)* |
| proposed (`context/audio-sync-plan.md`) | `round(1.9 × outputLatencyMs + baseLatencyMs)` | Not implemented. |

Other past latency behaviour:
- **Store-based latency read** — `outputLatencyMs` / `baseLatencyMs` were captured into the store at AudioContext creation and read at stop time. Chrome reports ~0–8 ms before audio flows, so the first take of a session was placed ~38 ms late (§M). Now read directly from the AudioContext at stop time (§P).
- **`useEffect([outputLatencyMs, baseLatencyMs])` + `devicechange` re-read** — caused take-to-take inconsistency; removed (§L).
- **Playback-level offset for latency** — discarded early: waveform and audio disagreed visually.

---

## 3. Latency calibration — past designs

| Generation | Design |
|---|---|
| 1 | Click played through speakers, recorded via ScriptProcessorNode |
| 2 (`latency-detector.worklet.js`, deleted) | Rising-edge detector worklet |
| 3 (§23) | Single 500 ms triangular 1 kHz burst at 4 % amplitude, 1 ms sliding-window energy; then 500 ms sustain + 5 peaks at irregular intervals `[100, 140, 100, 100, 140]` ms with ±25 ms pattern matching (`calibration.worklet.js`) |
| 4 (§I) | White-noise + cross-correlation, multiple tests |
| **current** (`src/lib/audio/LatencyCalibrator.ts`) | Continuous looping probe: seeded white noise `[NOISE][SILENCE]` at 5 descending levels (0.95 → 0.1), live per-segment `PROBE_CYCLE` stats, auto-stop when stable across 2 cycles, cross-correlation per level on stop. Plus `VisualCalibrator` (user aligns clicks). |

The research harness in `tests/calibration-test/` went through its own iterations
(20 Hz oscillator activator → ConstantSourceNode/20 Hz activator with feedback toggle;
single-amplitude MLS → 8-level geometric sweep with 5 ms clustering; clap v1 fixed
pattern → clap v2 looping 2-worklet chunks). See `CALIBRATION_TEST.md` and
`context/calibration-test-plan.md`.

---

## 4. Metronome

| Generation | Design |
|---|---|
| 1 | Timer-based clicks |
| 2 | 10-minute pre-rendered buffer — severe memory/jitter problems, reverted |
| 3 | Pre-rendered 1-bar click WAV appended per bar, shown as a thin (40 px) `'metronome'` track in the multitrack, `headLength = 0`, debounced (500 ms) regeneration on BPM change |
| 4 | AudioWorklet with private `this.currentFrame` — drifted when Chromium skipped render quanta (§J) |
| **current** | `metronome.worklet.js` using global `currentFrame`, `START_AT { nextBeatFrame, beatIndex, beatsPerBar, barTempo[], barStartFrame, switchFrame }` (§K, `switchFrame` added in §AI); clicks rendered by `ClickRenderer`; the `'metronome'` entry in the store's `tracks` is a leftover of step 3 that only holds the click's volume and mute |

---

## 5. Playback engine

- **Stock `wavesurfer-multitrack`** with HTML media elements → WebAudio backend (to fix gaps on slow PCs) → **custom `MultiTrack` + `WebAudioPlayer`** in `src/lib/multitrack/` (current). The npm dependency is still installed.
- **Full multitrack rebuild on every phrase change** via `trackStructureHash` + a `useEffect([tracks])` that raced and overwrote audio data → incremental `addTrack()` (§22).
- **`precisionSeconds = 0.05`** drift threshold in `updatePosition()` → **0.3** (§N), because rAF stalls caused audible `pause()+play()` resyncs → **removed** (§AI): one shared start point, no corrections.
- **`WebAudioPlayer.muted` reconnect check** `!this.gainNode.context?.destination` — always false, left tracks silent after pre-roll mute; fixed (§22).
- **`MultiTrack.getCurrentTime()` via `performance.now()`** ("RealTime" domain) → derived from `AudioContext.currentTime` in `startSync()`.
- **Monaco/AI Studio sandbox** — the project was originally developed inside Google AI Studio, whose iframe blocked Web Workers (UI freezes while editing). The `DISABLE_HMR` switch in `vite.config.ts` and `GEMINI_API_KEY` in `.env.example` are leftovers from that environment.

---

## 6. Project persistence & file format

| Period | `.awnn` format | IndexedDB |
|---|---|---|
| past | Single JSON with Base64-encoded WAV per phrase (`audioSerialize.ts`, deleted); built with `Promise.all` (~1.7 GB peak for 5 tracks) | Base64 `serializedAudio` |
| **current** | ZIP (JSZip, deflate): `metadata.json` + `audio/<trackId>_<i>.wav` (`src/audio/project/projectIO.ts`) | Raw interleaved `ArrayBuffer` |

Recorded phrases also used to keep a redundant WAV `blob` alongside `audioBuffer` and `url`
(`context/plan-blob-audiobuffer.md`).

---

## 7. Past defaults (quick reference)

| Setting | Past value(s) | Current |
|---|---|---|
| `headLength` | 1.0 s (worklet/WebAudioPlayer default, docs) | **0.5 s** (store default; per clip, 0–1 s) |
| Hardware latency fallback | 730 → 230 → 171 ms | `1.25 × outputLatency` (60 ms if 0) |
| Rolling buffer | `max(2.0, headLength + 1.0)` s | 2.0 s (+ up to ~93 ms in the accumulator) |
| `precisionSeconds` | 0.05, then 0.3 | removed (§AI) |
| Track height | fixed 50 px / 80 px expanded, then max 150 px | elastic, min 40 px |
| Screen-size breakpoints | inch-based (`< 6.7"`, `≤ 10.7"`, 96 px/in, 0.8" abbreviation) | CSS px (`< 768`, `≤ 1280`; abbreviation `< 50 px` vertical / `< 30 px` per item) |
| Toolbar | `toolbarProposal` 1/2/3 tiers cycled with `L`/`D` keys | Three layouts from `useToolbarContext` + shared `render*` functions, `toolbarBtn()` helper |
| Metronome track height | 40 px waveform track | not rendered |

## 8. Renamed / removed components

| Old | Now |
|---|---|
| `SyncTool.tsx` | `TakeBar.tsx` (long-press activation) |
| `TrackToolbar.tsx` | `TrackBar.tsx` |
| `AudioEditorView.tsx`, `LyricsBuilderView.tsx` | Removed (duplicates of `App.tsx` layout) |
| Inline modals in `App.tsx` | `src/components/modals/*` on top of `ModalShell` |
| `latency-detector.worklet.js` | `calibration.worklet.js` |
| `projectPersistence.ts`, `timeUtils.ts`, `audioSerialize.ts` | `projectIO.ts`, `timeFormat.ts`, (deleted) |
| `/sandbox` route (DOM dump for wavesurfer-multitrack debugging) | Removed |

---

## 9. Past UI layouts and lyrics-editor behaviour

Current criteria: `ADAPTIVE_UI_CRITERIA.md` and `LYRICS_VOICING_WORKFLOW.md`. Reasons: `devhistory.md` §Z and §AA.

| Area | Past | Until | Now |
|---|---|---|---|
| Portrait top bar, Multitrack < 500 px | 3 columns, 3 rows (128 px) | 2026-12-07 | 2 rows (89 px), same as Lyrics mode |
| Lyrics/Multitrack button, portrait | At the right edge of its column (`justify-between`) | 2026-12-07 | Next to the menu button or app name |
| Lyrics toolbar | Scrolled with the text, about 24 px buttons, wrapped | 2026-12-07 | Pinned, one row, 36/44/52 px |
| Section tags in the toolbar | One button per section | 2026-12-07 | **Section** menu |
| Waiting-voice hint | In the toolbar, could add a row | 2026-12-07 | Floats over the lyrics |
| Combo side panel, landscape | Always 2 columns | 2026-12-07 | As few columns as the height allows |
| Combos, portrait | Rows of 3, at most 8 | 2026-12-07 | Three rows aligned with record, mute, voice; scrolls sideways |
| Portrait palette rows | Record, mute, voice, always visible | 2026-12-07 | Voice, mute, record; on phones the box grows from two rows to three to show record |
| Section headers in the editor | Locked block, limited characters | 2026-12-07 | Editable text, any `[text]` |
| Empty lines in the editor | Empty element, skipped by the cursor | 2026-12-07 | Placeholder `<br data-raw="">` |
| Saving typed text | On blur, on `]`, or on a voicing | 2026-12-07 | Also after a 400 ms pause |
| Voicing tag before empty lines | Stayed where it was | 2026-12-07 | Moves to its first word |
| Voice buttons | Painted at the cursor; long-press "Spree" mode | 2026-12-03 | One use per press |
