# TODO

## Latency Compensation

> Updated 2026-12-16: a measured delay is used as it is, per audio setup (devhistory §AE). The formula below is only the guess for
> setups never calibrated. Current list of plans: `docs/WORKING_MEMORY.md`.

### Goal
Consistent recording clip alignment using `outputLatency + baseLatency + hwComp + extraLatencyMs`, where `hwComp` is a cached per-device calibration delta or, without calibration, `defaultHWCompMs()` = `1.25 × outputLatency` (60 ms if 0). Current details: `docs/RECORDING_LOGIC.md`.

### Done
- [x] Modal: Browser latency display (outputLatency + baseLatency) with Refresh button
- [x] Store: `outputLatencyMs`, `baseLatencyMs`, `setAudioContextLatency`
- [x] `window.__audioContext` exposed for latency reading
- [x] RecordingEngine reads `outputLatency`/`baseLatency` directly from the AudioContext at stop time *(past: from the store, which captured Chrome's stale 0–8 ms value)*
- [x] ~~`frameOffset` sent in START_RECORDING~~ → absolute `recordingStartFrame` + `timeError` reconciliation (devhistory §V)
- [x] `headLength` sent per-recording via START_RECORDING
- [x] ~~`HW_COMP_MS` = 171~~ → replaced by `defaultHWCompMs()` heuristic + per-device `deviceLatencyCache` (past values 730 → 230 → 171, see `docs/ARCHITECTURE_HISTORY.md`)
- [x] Metronome synced from `startRecording()` inline (no useEffect delay)
- [x] Separate effects removed — no React timing races

### Next Steps
- [x] Test count-in=always and count-in=None — checked by `npm run test:sync`; on phones still open
- [x] ~~Dial the `defaultHWCompMs()` factor~~ → measure each setup instead (§AE)
- [x] ~~Implement `docs/SINGLE_CLOCK_MIGRATION.md`~~ → one start time, another way (§AB); do not implement that plan
- [ ] Remove calibrator code if unused (`LatencyCalibrator` is still offered in `VisualCalibrationModal`; decide when the box test is in the app). On the A14 it said 26 ms for 487–494 (devhistory §AN)
- [ ] Timing check in the app: sweeps auto-matched, visual view zoomed in, through the recording microphone; valid for one opening (§AN, to discuss)
- [ ] Stall watch: a take was placed 12.5 ms early for a hiccup that did not happen (simulated, §AN); decision (a) pending
- [ ] Find out whether the shift after a reload is the microphone's or the output's (§AN)
- [ ] Ruler: bar and beat numbers overlap when beats are close (seen on the A14 at default zoom); leave numbers out when there is no room
- [x] Ruler one frame or more behind the scroll → drawn inside the timeline's content (devhistory §AO)
- [x] Playhead leapt back 0.2 s once a second on Android → steadied output delay (§AO)
- [ ] Playhead follow as a view mode (user, 2026-12-17): today it moves across the left half, then jumps to mid-screen and the timeline scrolls. Make that one selectable mode; others could be continuous scrolling or page by page
- [ ] Playhead wobbles up to 1 px against the screen while the view follows it (scroll rounded to whole pixels, playhead not); small, seen on the computer and the phone
