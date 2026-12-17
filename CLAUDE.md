# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Every session: read what concerns the subject, write as you go

@docs/WORKING_MEMORY.md

The file above is loaded with this one. Follow its "Every session" steps: read the doc sections about the subject before changing its code, check every change against the plans,
and update `docs/devhistory.md`, the affected docs, the TODOs and the working memory together with the change.

## Project

AWNN is a browser-based **Song Builder**: it records separate voices (S/A/T/B + instruments) into a multitrack, edits lyrics with voice assignment, syncs lyrics to audio, and exports `.awnn` project files consumed by a separate Rehearsal app. Stack: React 19, TypeScript 5, Vite 5, Tailwind 4, Zustand 5, WaveSurfer.js 7. Deployed on Vercel.

Additional (local-only, gitignored) agent context may exist in `context/AGENTS.md` and `context/SESSION_START.md` — read them if present.

## Commands

```bash
npm run dev        # Vite dev server
npm run build      # tsc && vite build  (type-check first, then bundle)
npm run lint       # eslint . --fix
npm run test       # vitest run (all tests)
npm run test:sync  # build + headless Chromium: tracks, clicks and clips in sync (local only, not in CI)
npm run test:phone # the same, muted, in the browser of an Android phone on a USB cable (adb)
npm run test:sound # real sound on the phone: earbuds in a box, takes must land on the beat (tests/sync-check/README.md)
npx vitest run src/audio/recording/buffer-core.test.ts   # single test file
npx vitest run -t "test name"                            # single test by name
```

- CI (`.github/workflows/ci.yml`, Linux, Node 20; macOS until 2026-12-07) runs `npm ci && npm run build && npm run test` on pushes/PRs to `main`.
- `tsconfig.json` only includes `src/` and **excludes `*.test.ts`**, so `npm run build` does not type-check tests or the `tests/` harnesses; vitest compiles tests separately.
- Formatting (`.prettierrc.json`): 4-space indent, single quotes, trailing commas, semicolons.

## Architecture

### No router, one store, one engine hook
- `src/App.tsx` is the root: toolbar (three responsive layouts via `useToolbarContext`, sharing `render*` helper functions), transport, timeline, modals. View modes `mixer`/`lyrics` are toggled by store `appMode`; waveforms stay mounted across modes so audio isn't interrupted.
- The `/admin/feedback` view is selected by `location.pathname` in `App.tsx`; `vercel.json` rewrites that path to `/`.
- `src/store/useStore.ts` is the single Zustand store (transport, tracks, phrases, cues, latency, lyrics, UI, engine state) using the `mutative` middleware — mutate the draft directly. `persist` partializes settings to `localStorage` (`awnn-settings`); songs go to IndexedDB through `localforage`. The metronome is not a track: `metronome.worklet.js` generates the clicks live. The `tracks` entry with id `metronome` is a leftover from when it was a pre-rendered track, and now only holds the click's volume and mute; it has no audio or waveform, so filter it out wherever real tracks are meant.
- `src/hooks/useAudioEngine.ts` is the lifecycle orchestrator: it owns the `AudioContext` (also exposed as `window.__audioContext` for latency reads), initializes the custom MultiTrack, runs the UI poll rAF loop (~10fps), and syncs store ↔ engine. Don't create an `AudioContext` elsewhere in the app.

### Audio path
- `src/lib/multitrack/` is a custom `MultiTrack` + `WebAudioPlayer` (replacing `wavesurfer-multitrack` behavior) for seeking, looping, envelopes and sample-accurate sync. Its own `startSync()` rAF loop schedules playback at 60fps — distinct from the UI poll loop in `useAudioEngine`.
- Recording is **AudioWorklet-only** (no MediaRecorder). Worklets are plain JS in `public/worklets/` and loaded by URL via `audioWorklet.addModule('/worklets/...')`, so they are not type-checked or bundled.
  - `src/audio/recording/RecordingEngine.ts` ↔ `recorder.worklet.js` (rolling buffer, pre-roll head capture, flush)
  - `src/audio/metronome/MetronomeEngine.ts` ↔ `metronome.worklet.js`
  - `src/lib/audio/LatencyCalibrator.ts` / `src/audio/calibration/` ↔ `calibration.worklet.js`
- `src/audio/recording/buffer-core.ts` is a pure-TS mirror of the recorder worklet's buffer/flush logic so it can be unit-tested. If you change the flush/head-cutoff logic in `recorder.worklet.js`, keep `buffer-core.ts` and its test in sync.
- **Two timelines:** *UserTime* (what the UI shows, Bar 1 = 0, pre-roll bar negative; phrase `startPosition` is stored in it) and engine *RealTime* = UserTime + `secondsPerBar`. Mixing them up is the classic sync bug in this codebase.
- **One start time (current, devhistory §AB):** `src/audio/time/timeline.ts`. `RecordingEngine` picks one AudioContext start time for tracks, metronome and recorder; punch-ins during playback use the transport's base, never the store's `currentTime`. Play, jumps, loop returns and tempo changes all go through `MultiTrack.startFrom`, which gives clips and clicks (`schedule` event) one new start point; never move single tracks to follow the playhead (§AI). At stop, `startPos = punchInUserTime − captured head − latencyCompMs/1000`. Latency comp (`latencyComp.ts`) is the delay measured for the current audio setup, used as it is; only an uncalibrated setup falls back to a guess from browser-reported latency. Setups are recognised by `packages/audio-latency/src/setup.ts` (`currentSetup`); always open the microphone with `openSteadyMicrophone` (`steady-mic.ts`), or its delay varies (devhistory §AG). The head (`headLength`, 0.5 s by default) is a feature, never a delay to optimise away: every take must have all of it. Full flow: `docs/RECORDING_LOGIC.md`.
- `docs/SINGLE_CLOCK_MIGRATION.md` is a superseded plan: do not implement its Layers 1–2 (clips with a count-in would land a bar late).

### Other parts
- `src/lib/lyrics*.ts` — lyrics parsing (`lyricsCore`), DOM rendering, formatting; UI in `src/components/LyricsBuilder.tsx`.
- `src/audio/project/projectIO.ts` — `.awnn` save/load (JSZip).
- `src/feedback/` + `api/feedback/*.ts` — in-app feedback chat; the `api/` folder is Vercel serverless functions storing JSON in Vercel Blob.
- `tests/sync-check/run.mjs` is the `npm run test:sync` script. `packages/audio-latency/` is a self-contained project (own README, imports nothing from AWNN; AWNN uses its `setup.ts` and `steady-mic.ts`) that measures the real output-to-microphone delay; its page is in the build at `/packages/audio-latency/page/index.html` and its checks in `src/cases.ts` run both in vitest and on the device. Browser-reported latency is only a hint there, never part of a result. `tests/calibration-test/` and `tests/raw-audio-wizard/` are standalone browser harnesses (own `index.html` + `main.ts`), not vitest suites. The calibration harness is a separate Rollup input in `vite.config.ts`; open via the dev server (e.g. `/tests/calibration-test/index.html`).

### Gotchas
- Path alias `@/*` maps to the **project root**, not `src/` (use `@/src/...`).
- `cn()` (`clsx` + `tailwind-merge`) lives in `src/lib/utils.ts`.
- Known stubs: `getMultitrackTime` / `seekTo` in `useStore.ts` are stubs/undefined; `undoAndReRecord` in `useAudioEngine.ts` is not called yet; keep it for the planned "Record same take again". *(Past: called a dead export here; `lastRecordingRef` serves the undo.)*

## Docs
Design/spec docs live in `docs/`: `SPECS.md`, `FEATURES.md`, `AUDIO_LOGIC_SPECS.md`, `RECORDING_LOGIC.md` (current recording flow), `SINGLE_CLOCK_MIGRATION.md` (superseded plan), `CALIBRATION_TEST.md`, `devhistory.md` (chronological decisions).
- Superseded designs and past defaults (MediaRecorder, `frameOffset`, `HW_COMP_MS = 171`, `headLength` 1.0 s, Base64 `.awnn`, inch breakpoints, …) are collected in `docs/ARCHITECTURE_HISTORY.md`. When the docs change behaviour, keep the old version as a *(Past: …)* note or move it there rather than deleting it.
- `ADAPTIVE_UI_CRITERIA.md` — layout criteria for toolbars and palettes: the first section is in force, the rest is mostly history.
- `LYRICS_VOICING_WORKFLOW.md` — lyrics voicing UX (one-use voice buttons, start panel, undo, eraser); time anchoring is deferred there.
- `AUDIO_ENGINE_WORKLET_MIGRATION.md`, `CHANGELOG_AUDIO_ENGINE.md` and `REFACTORING_LOG.md` are historical. Overlap Solver / Focus Mode / Crossfade Editor are specified but not implemented.

## Working rules (from project agent instructions)
- Never delete untracked files or overwrite local modifications (checkout/restore/reset/pull) without asking; check `git status` first.
- Never commit unless explicitly asked.
