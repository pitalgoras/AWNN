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
- [ ] Remove calibrator code if unused (`LatencyCalibrator` is still offered in `VisualCalibrationModal`; decide when the box test is in the app)
