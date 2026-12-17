# Working Memory

Short notes for whoever (or whatever) works on AWNN. `CLAUDE.md` imports this file, so it is loaded at the start of every session and
again after the context is compressed. **It points to the docs, it does not replace them.** Keep it under about 120 lines: replace
old lines, don't pile up. Last updated: 2026-12-17.

## Every session
1. **Before the first code change on a subject, read the sections about it** (map below): whole sections, not keyword hits. Not all docs
   every time *(past rule, for a few hours on 2026-12-16)*. Always: this file and the newest `devhistory` section.
2. **Before each change**, look in "Planned" below and in those docs for anything it touches. Say so before coding.
3. **Never remove code that looks unused without asking.** It may belong to a plan (that is how `barTempo` was lost for a day).
4. **With each change, not afterwards:** add to `devhistory.md` (what, why, how checked, what is not checked), correct every doc it makes
   wrong (old behaviour stays as *(Past: …)*), tick or add TODOs, and update this file.
5. After the context is compressed: read this file and the newest `devhistory` section again before going on.

| Subject | Read |
|---|---|
| Recording, sync, playback | `RECORDING_LOGIC`, `AUDIO_LOGIC_SPECS` §3–4, `devhistory` §AB, §AF–AI |
| Latency, calibration, devices | `devhistory` §AC–AH, `packages/audio-latency/README`, `webaudio-quirks/`, `CALIBRATION_TEST`, `FUTURE_ENHANCEMENTS` (calibration) |
| Metronome, tempo | `AUDIO_LOGIC_SPECS` §3, `FUTURE_ENHANCEMENTS` (metronome), `devhistory` §J, §K, §AI |
| Raw audio, Firefox, iOS | `RAW_AUDIO_WIZARD`, `FIREFOX_RAW_AUDIO_RESEARCH` |
| Lyrics | `LYRICS_VOICING_WORKFLOW`, `devhistory` §X–AA |
| Layout, toolbars | `ADAPTIVE_UI_CRITERIA` (first section), `devhistory` §Q, §R, §AA |
| Clips: overlap, crossfade, trimming | `AUDIO_LOGIC_SPECS` P1–P3, `SPECS` (Clip Consolidation) |
| Structure, performance | `docs/plans/`, `PERFORMANCE_PLAN`, `RINGBUF_ANALYSIS` |
| Every subject | its entries in `FEATURES` and both TODOs; `ARCHITECTURE_HISTORY` for what was tried before |

## Where things stand
- Branch `one-start-time` (not merged): one start time (§AB), Device Check and box test (§AC, §AD), calibration per setup (§AE), steady
  microphone (§AF, §AG), Android setup ID (§AH), one start point without corrections (§AI), tempo question (§AK), calibration notice and the
  delay stored with each take (§AL).
- **On the A14** (Brave, Chromium 158; §AM): §AI, §AK, §AL pass with a simulated microphone. Not yet with real sound, nor §AG's shifting of takes after a stall.
- **Real sound on the A14 (§AN):** within one opening about ±3 ms; after each reload −18 to −55 ms. Pitfalls of measuring: `tests/sync-check/README.md`.
- **Takes played late from stop (§AP):** muting disconnected them; now by volume. `test:sync` checks the played mix.
- **Playhead and ruler (§AO):** the reported output delay is steadied (`outputLatency.ts`); the ruler is drawn inside the scrolling content.
- **To discuss next:** the Timing check in the app (§AN, end), and what to do after a reopening.
- **Postponed, remind the user:** band comparison with the phone's own microphone (`npm run test:sound -- --bands --mic=earpiece --real-size`, one earbud at the phone's lower edge, ~4 min).
- iOS work is on `dev-0.9.3` in the folder `awnn0.9.3`, to be merged once tested.
- **Waiting for the user's decision:** (1) stall during a take: message only; (2) silent microphone: warn, keep recording; (3) after Stop, keep recording for the measured delay so the end is not cut;
  whether to commit `reports/` and `research_notes/`.

## Rules the user has set
- Priority: Chromium on Android with Bluetooth earbuds, preferably with the phone's own microphone. Any browser and device must work.
- The measured delay is the truth. What the browser reports is a hint.
- The head (0.5 s) is a feature. Never shorten it.
- No clap test; nobody has to keep time. Discuss test decisions first, they are delicate.
- Discuss before coding; one question at a time when something is unclear. Test instead of assuming.
- Commit and push only what was agreed, to the preview branch; main only when asked.

## Timing in five lines
- UserTime (Bar 1 = 0) + one bar = RealTime. Clips are stored in UserTime.
- `MultiTrack.startFrom()` gives every clip and the clicks one start point on the AudioContext's clock. Nothing is corrected in between.
- The playhead shows what is heard (output latency subtracted). It must never move audio.
- A take starts at the transport's base; at stop it moves back by head + measured delay + stall, and keeps these figures (`Phrase.latency`).
- Stored anchors (`anchoredFrame`) are information only, not used for playback.

## Planned, and the code that waits for it
Check this before changing or removing anything nearby. Details: `FUTURE_ENHANCEMENTS.md`, `FEATURES.md`, `AUDIO_LOGIC_SPECS.md` (P1–P3).

| Plan | Keep / mind |
|---|---|
| Tempo and time signature per bar (`barTempo`, `barTimeSig`), edited as cues | `barTempo[]` and `barStartFrame` in `START_AT`. `timeline.ts`, `TimelineGrid`, `shiftTimeline` and the length of the first bar assume one tempo |
| Playback speed ±25 %, seamless | `getAudioRate()` and `rate` in `TimelineBase`. A change must go through `startFrom`; the clicks' `framesPerBeat` does not include the rate yet |
| Overlap Solver, crossfades, edge trimming | `startCue`/`endCue`, envelopes, `fadeInEnd`/`fadeOutStart`; overlapping clips stay separate |
| "Record same take again" / New take | `undoAndReRecord` in `useAudioEngine.ts`: not called yet, not dead |
| Focus Mode: play 1.5 s before to 1.5 s after a crossfade, others 30 % lower | Could use `setLoop`/`startFrom`, plus a stop at an exact time |
| Dragging clips into negative time and past the end | `startFrom` already plays clips that begin before 0; `shiftAllPhrases` does not move anchors |
| Delay per take: apply a new measurement to all takes of a setup, switch it per take, with preview | `Phrase.latency`, `placeWithDelay()`. Only the last take is asked about now, by the user's choice |
| Custom click sounds | `SET_CLICK_SOUNDS` |
| Visual beat indicator | Show it when the click is *heard* (add output latency) |
| Vocal calibration | `POLL`/`SNAPSHOT` in `calibration-test.worklet.js` |
| Live waveform while recording | `RINGBUF_ANALYSIS.md` |
| Rename clips ("Take 1") | Regions labels |
| MIDI import: tempo from the file, mark the first beat | The user's first wish (`full_history.md`). "Import MIDI" in the track dialog has no MIDI code behind it |
| Time anchoring of lyrics, chord filter, on-screen keyboard layout | `LYRICS_VOICING_WORKFLOW.md` §6, `ADAPTIVE_UI_CRITERIA.md` "Open" |
| Paged waveforms, canvas grid, splitting `useAudioEngine` | `docs/plans/`, `PERFORMANCE_PLAN.md` |

## Known gaps between docs and code (found 2026-12-16)
- A change the browser does not show (another Bluetooth speaker on Android) gives no calibration notice and uses the wrong saved delay.
- `BpmInput` (typing, scrubbing, arrow keys) and `PlayheadSlider` are described as features but not shown anywhere.
- Adding a clip rebuilds the whole player (`trackStructureHash`), although §22 replaced that by `addTrack()`. The app does not call the
  player's `addTrack()` now.
- `buffer-core.ts` lacks the worklet's `firstFrame`/`stoppedFrame`.

## Checks
- Build and unit tests: Node 20. `npm run test:sync`: local only, muted headless Chromium, about 2 minutes.
- A green `test:sync` covers only what it looks at: starts, recordings, head, jumps, loop, tempo change, output delay of 350 ms.
- It writes settings before the app starts; a running app overwrites them.
- `npm run test:phone`: the same on an Android phone over USB, muted, about 5 minutes. The user must unlock it, open Brave and not touch it.
- `npm run test:sound`: real sound, earbuds facing each other in a box, about 15 minutes. Compare methods only alternating within one take.
