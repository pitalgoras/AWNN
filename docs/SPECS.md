# Project Specifications

> **Status (reconciled with code 2026-11-30).** Past architectures and defaults referenced
> by older revisions of this file are collected in `ARCHITECTURE_HISTORY.md`.

## Overview
AWNN is a web-based **Song Builder** for choirs: record separate voices (Instruments, Sopranos, Altos, Tenors, Basses) into a multitrack over a click track, assign lyrics to voices, sync lyrics to audio, and export `.awnn` projects consumed by the separate Rehearsal app.

## Tech Stack
* **Frontend Framework:** React 19 with TypeScript 5
* **Build Tool:** Vite 5 (multi-entry: app + `tests/calibration-test/`)
* **Styling:** Tailwind CSS 4
* **State Management:** Zustand 5 with `mutative` middleware, persisted to IndexedDB via `localforage`
* **Audio Engine:** Custom `MultiTrack` + `WebAudioPlayer` (`src/lib/multitrack/`) on top of `wavesurfer.js` 7 for waveform rendering; AudioWorklets for recording, metronome and calibration. *(Past: stock `wavesurfer-multitrack` — the package is still installed.)*
* **Project files:** JSZip (`.awnn` = zip of `metadata.json` + WAVs)
* **Backend:** none for the editor itself; optional Vercel serverless functions in `api/` (feedback chat, debug-log upload) backed by Vercel Blob
* **Icons:** `lucide-react`

## Architecture
* **Global State (`useStore.ts`):** Manages the source of truth for tracks, phrases (clips), envelope nodes, playback state (isPlaying, currentTime, duration), and UI state (zoom, active track, locks).
* **ModalShell (`src/components/modals/ModalShell.tsx`):** A generic modal wrapper providing consistent backdrop (blur + click-to-close), header with title + X close button, and a CSS `columns-2` content area at the `sm:` breakpoint. Modals pass content as flat `<div>` children; CSS columns auto-distribute them into 2 balanced columns via `break-inside: avoid`. This eliminates per-modal column layout logic — modals must NOT use their own grid/flex column layout at the top level.
* **Audio Engine Hook (`useAudioEngine.ts`):** Acts as the bridge between the React state and the imperative custom `MultiTrack` instance. It handles:
  * Creating the single shared `AudioContext` (also exposed as `window.__audioContext`) and initializing the multitrack player with `WebAudioPlayer` instances.
  * Synchronizing React state changes (play/pause, volume, mute, solo) to the audio engine.
  * **Automation Loop:** A `requestAnimationFrame` poll loop (store updates throttled to ~10 fps) that:
    * Polls the engine's current time.
    * Interpolates volume envelope values for each track based on the current time.
    * Applies the calculated volume (base volume * envelope value) to individual `WaveSurfer` instances.
  * Wiring `RecordingEngine` (AudioWorklet capture, latency compensation — see `RECORDING_LOGIC.md`) and `MetronomeEngine`. *(Past: `MediaRecorder`.)*
  * Dynamic layout synchronization via CSS variables and `setOptions` calls to keep waveforms centered during track expansion.
* **Envelope Editor (`EnvelopeEditor.tsx`):** A transparent SVG overlay that:
  * Maps envelope nodes to timeline coordinates based on `zoom` and `scrollLeft`.
  * Provides interactive node manipulation (add, drag, delete).
  * Synchronizes with the multitrack viewport's scroll events for perfect alignment.
* **Clip Consolidation Workflow — PLANNED, not implemented** (no overlap/crossfade code exists; see "Planned" in `AUDIO_LOGIC_SPECS.md`):
  * **Trigger:** When a clip is recorded, imported, or dragged such that it overlaps another clip on the same track.
  * **Process:** The workflow pauses and prompts the user to resolve overlaps sequentially.
  * **Resolution Options:** Overwrite (destructive cut), Overdub (mixdown), or Crossfade Editor (manual adjustment of linear fade-in/out sliders).
  * **Crossfade Editor UI:** Modal overlay showing zoomed-in overlapping waveforms, 2 other non-empty tracks for musical context, auto-preview (plays once, replays on parameter change), and a "Solo" button.
  * **Commit:** Once resolved, the Web Audio API (`OfflineAudioContext`) processes the audio, generates a new single `Blob`, and replaces the track's audio with the consolidated file.

## Implemented Features (Core)
1. **Multitrack Rendering:** Visual representation of multiple audio tracks with waveforms.
2. **Playback Controls:** Global Play/Pause, Seek, and Time tracking.
3. **Track Controls:** Volume sliders, Mute, Solo (via long-press on Mute), Record (per-track), and active track selection.
4. **Audio Recording:** Record from the microphone into a track via its per-track record button, using an always-on AudioWorklet rolling buffer. **Pre-roll** (`Always` / `Recording Only` / `None`) controls whether playback seeks back one bar for a count-in when recording from a stopped transport; recording while already playing starts immediately at the playhead. Each take keeps a short **head** (`headLength`, default 0.5 s) of audio from before the punch-in point, which is part of the clip and plays back. Full logic: `RECORDING_LOGIC.md`. *(Past: the pre-roll bar was captured and then "hard trimmed" on stop.)*
5. **Latency Compensation:** Recorded clips are shifted earlier by the delay measured for the current audio setup, used as it is, plus the user's `extraLatencyMs` fine-tune (and any stall of the audio engine, devhistory §AG). Without calibration it is a guess: `outputLatency + baseLatency` plus `1.25 × outputLatency` (60 ms when it is 0). *(Past, until 2026-12-16: the cached delta was added to the browser's figures.)* Calibration lives in `VisualCalibrationModal`: a **visual** test (`VisualCalibrator`, user aligns recorded clicks) and an **automatic** test (`LatencyCalibrator`: looping seeded white-noise probe at 5 descending levels, cross-correlated per level, via `calibration.worklet.js`). Results are stored per audio setup in `deviceLatencyCache`. Raw audio: Chrome uses `{ exact: false }` constraints + `goog*` WebRTC flags; Firefox uses all three constraints set to `false` with matching `sampleRate` (see `FIREFOX_RAW_AUDIO_RESEARCH.md`). The visual playhead is compensated by `outputLatency`; each track also has a manual `offset`. *(Past: single 500 ms triangular burst, then a 5-peak `[100,140,100,100,140]` ms pattern detector, and a fixed `HW_COMP_MS` — see `ARCHITECTURE_HISTORY.md`.)*

   **Calibration Test Harness (`tests/calibration-test/`):** An isolated test bed for measuring round-trip audio latency using 6 algorithms, independent from the production `LatencyCalibrator`. Designed for real-world conditions (Bluetooth headsets, noise gates, browser AEC). See `docs/CALIBRATION_TEST.md` for complete architecture and decisions.

   **Tests:**
   - **Beep Test**: 5 noise bursts (4kHz bandpass), trailing-edge detection, pattern matching via `findBestShift`
   - **BeepFreq Test**: 5 square wave bursts at configurable frequency (1–10kHz), optional bandpass filter
   - **MLS Auto Test**: 5 MLS segments with configurable gaps, trailing-edge + cross-correlation, geometric amplitude ladder, latency clustering
   - **Clap Test v2**: Looping rhythmic pulse, overlapping 2-worklet chunks, silence gaps for AEC de-adaptation
   - **Early-AEC Beep Test**: Shorter variant optimized for pre-convergence AEC window
   - **Meta-Freq Scan**: 26 log-spaced frequencies (127Hz–10kHz) with amplitude graph

   **Key design decisions:**
   - 2-worklet-node architecture for overlapping recording chunks
   - Trailing-edge over onset-edge detection (Bluetooth gates clip onsets)
   - AEC-proof strategy: claps are novel sounds (not echo), silence gaps de-adapt AEC filter
   - Platform-aware constraints: Chrome `{ exact: false }`, Firefox ideal false + sampleRate
   - Geometry amplitude sweep (×1.5) instead of linear or fixed amplitudes
   - Latency clustering (5ms bins) instead of single-shot best P2N
6. **Zooming:** Adjustable waveform zoom levels (synchronized across waveforms and envelope editor). Includes mouse scroll-wheel zoom control and an improved zoom slider with "click-to-jump" functionality.
7. **Web Audio API Integration:** Uses a shared `AudioContext` for reliable playback and to prevent "fetching aborted" errors on underpowered devices.
8. **Envelope Automation:** Multi-node volume automation per track with linear interpolation.
9. **Dynamic Layout:** Tracks expand/collapse for focused editing; waveforms automatically re-center vertically.
10. **Intelligent Clip Selection:** Double-click on a track selects the clip currently under the playhead.
11. **Envelope Follows Clip:** Moving a clip on the timeline automatically shifts its associated envelope nodes.
12. **Drag-to-Delete Nodes:** Envelope nodes can be deleted by dragging them far outside the track boundaries.
13. **Metronome (AudioWorklet):** Live-scheduled click generator via dedicated `metronome.worklet.js`. No pre-rendered WAV, no WaveSurfer track. `ClickRenderer` on main thread renders sine-click `Float32Array` samples with baked gain. Worklet is a pure sample-placement engine: frame counter, beat detection via modulo, typed array copy into output. Zero drift (±1 sample at 44.1kHz). Tempo and signature changes apply at once, together with grid and clips, and are locked during a take *(past: at the beat and bar boundary, clicks only)*; ~2KB memory. Three Settings toggles: Metronome (master), Bar Lines, Track visibility. Metronome track removed from multitrack and sidebar; mute handled via header button. `barTempo` (tempo per bar) is prepared, one entry for now.
14. **Cues System:** A system for adding and managing cues (markers) on the timeline. Cues can be added from the transport bar or the cues panel. The cues panel can be toggled on/off and allows for deleting cues. The transport bar displays the current position in both time and `Bar.Beat` format.
15. **Responsive & Mobile-Friendly Layout:** 
    * The track sidebar occupies a proportional **25% width** of the screen.
    * Track heights are **elastic** — no maximum cap. Tracks grow to fill all available vertical space, calculated as `(viewportHeight - headerHeight - 4) / visibleTrackCount`. Minimum 40px per track.
    * Header height adjusts dynamically (`min-h-10`/`min-h-20`) and is measured via ref rather than hardcoded.
    * Range sliders (Volume, Offset, Zoom) feature larger hit areas (`h-3`) and "click-to-jump" behavior for better touch usability.
    * Optimized vertical space with reduced header and track margins.
16. **Timeline Grid Virtualization:** The grid only renders visible beat/bar lines, ensuring smooth performance at all zoom levels.
17. **Centralized Track Management:** Adding, removing, reordering, and renaming tracks is handled within the Project Settings modal to declutter the main interface. Includes a track color picker with default vocal part assignments.
18. **Lyrics Builder Mode:** A dedicated environment to import, edit, sync, and voice lyrics.
    * Uses a string-based tagging system (e.g., `[S]`, `[ALL]`, `[T:14.5]`) seamlessly woven into `lyricsText`, avoiding desync issues with complex internal segment maps.
19. **Record Button Long-Press (Undo):** 2-second hold on Record button removes the last recorded clip. Playhead jumps to clip start, 200ms delay, clip removed. No redo, no floating overlay.
20. **Play/Pause During Recording:** Both Play/Pause and Record buttons stop recording AND pause playback. Consistent behavior.
21. **Mute Button Becomes Cancel During Recording:** Shows amber RotateCcw icon on active recording track. Tap cancels recording, pauses playback, seeks to recording start. Long-press solo disabled.
22. **Seek Paths Blocked During Recording:** PlayheadSlider, double-click, container click all return early when isRecording is true; since 2026-12-16 also MultiTrack's own click handler.
    * Offers side-by-side VAD (Voice Activity Detection) visualizations (`VerticalHeatmap.tsx`) generated from track audio peaks to assist mapping.
     * "Scaled View" intelligently spaces lyric lines proportional to their tagged playback times, forming a visual timeline.
     * **Section Tags:** Plain `[Name]` markers (e.g., `[Verse]`, `[Chorus]`) parsed into `type: 'section-tag'` elements by the tokenizer regex. Any `[text]` on one line that is not a voicing or time tag is a section. Rendered as styled, editable text with faint brackets. Configurable via Settings → Section Tags. Insertable from the **Section** menu in the lyrics toolbar. *(Past: letters, digits, spaces and `-+&` only; locked headers; a button per section above the text.)* Not related to voicings/combo tags.
     * **Voicing Label Algorithm:** Tags are only inserted when the voicing changes. The logic for applying a voicing label `X` to a word at position `startChar` is:
       1. **Backward scan:** From `startChar`, scan backwards (SOF) to find the nearest voicing tag `V` (`[ALL]`, `[S]`, `[A]`, `[T]`, `[B]`, `[S&A]`, `[T&B]`). If none, treat as default `[ALL]`.
       2. **"Right before" test:** `V` is "right before" the word if between `V`'s closing `]` and `startChar` there is only whitespace and/or non-voicing tags (e.g., `[T:12.5]`). No other text or voicing tags allowed.
       3. **Compare `V` and `X`:**
          - If `V === X`: do nothing (no duplicate). Proceed to forward scan.
          - If `V` exists and `V ≠ X`:
            - If `V` is "right before": replace `V` with `X`.
            - Else: insert `X` at `startChar`.
          - Proceed to forward scan.
          - If no `V` (default `[ALL]`): insert `X` at `startChar`, then forward scan.
       4. **Forward scan:** Starting after the word (`endChar`), scan forward (cross-line, EOF) and remove every `X` tag encountered until a **different** voicing tag `Y` (`Y ≠ X`) appears. Stop at `Y`.
       5. **Cleanup:** `setLyricsCleanText` performs line-by-line duplicate removal as a safety net (e.g., `[S]Hello [S]World` → `[S]Hello World`).
       6. **No empty voicings (invariant, enforced in `store.setLyricsText` via `collapseEmptyVoicings`):** a voicing never changes without at least one word. If two voicing tags have no word between them (only whitespace, newlines, `[T:…]` or section tags), the earlier one is removed — the last one wins: `[S] [A] Hello` → `[A] Hello`. A trailing tag at the very end of the text is kept. *(Past: `[X] [ALL]` and `[ALL] [X]` both collapsed to `[ALL]`, and a cleanup regex collapsed tag runs while also deleting time/section tags in between.)* **Empty lines are voiceless** (`moveVoicingsToWords`, also in `setLyricsText`): a voicing tag sits right before its first word, so `[S]`, empty line(s), text becomes empty line(s), `[S]` text. A tag on the line being typed moves only once the caret leaves that line.
       7. **Merge repeats:** after each voicing action a tag repeating the active voice is dropped (`dropRedundantVoicings`).
     * **Voice buttons (one use per press):** selection → applied to it now; otherwise the voice waits until the next tap on the text (fill from that word to the next voice change) or the next typed/pasted text (tag inserted where it starts). Full spec: `docs/LYRICS_VOICING_WORKFLOW.md`. *(Past: press painted at the cursor; long-press toggled Spree mode.)*
 19. **AWNN Project IO:** Projects (audio, cues, BPM, lyrics, settings) are exported/imported as a `.awnn` ZIP (`metadata.json` + `audio/<trackId>_<i>.wav`, deflate) via `src/audio/project/projectIO.ts`. *(Past: a single JSON with Base64-encoded audio.)*
 20. **LVL (Landscape Lyrics Sidebar) Layout (2026-05-18):**
     * Tracks are always single-row in lyrics mode (no double-row even at large track heights).
     * A `ResizeObserver` on the aside detects whether tracks + combo bar have vertical room:
       - **Formula:** `tracks × (btnSize + 6) + comboBarHeight ≤ visible aside height`, where `comboBarHeight = rows × btnSize + (rows − 1) × 4 + 13` and `rows = ceil((combos + 1) / 3)`
       - *(Past formula: `tracks.length × (btnSize + 6) + (btnSize + 26) ≤ aside.clientHeight`)*
       - `btnSize + 6` = minimum per-track height (button + tight padding)
       - *(Past)* `btnSize + 26` = combo bar height (button + border-top + p-1.5)
     * **When room exists (tracksFit=true):** Left combo panel is not rendered → sidebar shrinks → lyrics viewer gets the width. LVP-style `grid grid-cols-3` combo bar renders below tracks inside the aside, filling empty vertical space.
     * **When no room (tracksFit=false):** Left combo panel renders as always-accessible column. Bottom bar is hidden (would scroll away).
     * *(Past)* Combo bar uses exact LVP markup: `displayTags.slice(0, 8)` buttons + `+` button, `grid grid-cols-3`, `p-1.5` with `border-t`.
     * **Combo buttons (2026-12-07):** the side panel uses one column when its height allows, more only when needed *(past: always 2 columns)*. The fit check counts every combo row below the tracks *(past: one row)*. In portrait, combos fill downwards in the same three rows as record, mute and voice, and the palette scrolls sideways if it is wider than the screen *(past: rows of 3, at most 8 combos)*. Minimum screen: 375 × 667 (iPhone SE).
     * Until the height is measured, `tracksFit` is `false` (left panel shown, one column) to avoid layout flash; observer corrects on first frame.

## Layout System: Lyrics Toolbar (2026-12-07)
Pinned above the lyrics scroll container, always one row, with buttons of `smallBtnSize` / `mediumBtnSize` / `largeBtnSize`. The waiting-voice hint is not part of it: it floats over the lyrics (`placeHint` in `LyricsBuilder.tsx`). Criteria: `ADAPTIVE_UI_CRITERIA.md`.

## Layout System: Portrait Toolbar

### Small Portrait, 3 rows — *(past: 2026-05-29 to 2026-12-07, Multitrack below 500px)*
The header switches to a vertical flex layout with 3 horizontal sections (rows) inside a single `flex items-stretch` container:

**Left Column:** Fixed natural width. Contains (top to bottom):
- Menu + AppMode toggle
- Pre-Roll (count-in) button
- Metronome + BPM/Sig (BPM label and value on same line, time signature centered below)

**Center Column:** `flex-1` — shrinks to fit remaining width. Contains:
- Transport buttons: Rewind, Stop, Play (sized at `btnHeight × 1.2`), FastForward
- Below: TransportTimeDisplay (scaled 0.65)

**Right Column:** Fixed natural width. Contains (top to bottom):
- Cues toggle + Fullscreen toggle
- Locks (Move Lock, Envelope Lock, mixer mode only)

### Portrait, 2 rows (<768px, orientation portrait) — current *(past name: Wide Portrait, >=500px)*
*(2026-12-07: this 2-row layout is now used at every portrait width below 768px, in both modes; the app name shows from 500px. The Narrow Portrait layout is past. The Lyrics/Multitrack button sits right next to the menu button or app name.)*

A responsive 2-row layout activates. No `min-h` constraint — height determined by content (89px with the default 36px buttons). Each row is an `flex items-stretch` container with 3 columns using proportional flex ratios (`flex-[5] flex-[5] flex-[3]`) for elastic spacing:

**Row 1:** `| Menu, AWNN (from 500px), AppMode (flex-[5], packed left; past: justify-between) | Transport (flex-[5], justify-center) | Cues, FS (flex-[3], justify-end) |`
**Row 2:** `| Metronome, BPM/Sig, Pre-Roll (flex-[5], justify-between) | TimeDisplay (flex-[5], justify-center) | Locks (flex-[3], justify-end) |`

The `flex-[5]` / `flex-[3]` ratios distribute available space proportionally. Left and center columns share equal weight (5 each), right column gets slightly less (3). Right column items use `justify-end` to sit flush right.

### Narrow Portrait (<500px CSS width, orientation portrait) (cont.) — *(past, see above)*
TimeDisplay is at the very bottom of the center column, pushed down by a `flex-1` wrapper around the transport buttons.

### Play Button Sizing
- **Landscape/medium/large:** `btnHeight × 1.5`
- **Small portrait:** `btnHeight × 1.2`
- Icon size: `playBtnPx × 0.45`

### Toolbar Button Helper
All head toolbar buttons use the centralized `toolbarBtn(isSquare, extra)` function in `App.tsx`, which returns:
`cn(btnClassBase, "flex items-center justify-center rounded transition-colors shrink-0", isSquare && "aspect-square", extra)`

## Known Limitations / Workarounds
* The transport time is polled in a `requestAnimationFrame` loop rather than relying on `timeupdate` events (originally because stock `wavesurfer-multitrack` did not emit them reliably).
* Stopping during the count-in gives no clip, with a message: nothing has been recorded yet (§AB). *(Past: described as a lost take caused by diverging clocks.)*
* The last part of a take is cut by the microphone's delay, about 0.2 s on a phone (estimate). A fix is proposed, not decided.
* Imported audio files are placed at the current playhead (`ImportAudioModal`). *(Past: always at 0:00.)*
