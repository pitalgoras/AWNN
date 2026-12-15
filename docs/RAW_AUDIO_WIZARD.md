# Raw Audio Diagnostic Wizard

## Overview

The Raw Audio Wizard is an automated test harness that diagnoses whether your
browser and system are delivering raw (unprocessed) audio from the microphone.
It runs modular tests, detects processing artifacts empirically, and generates
remediation instructions.

**Entry point:** `tests/raw-audio-wizard/index.html` — served by the Vite dev server (`/tests/raw-audio-wizard/index.html`). It is **not yet** listed in `vite.config.ts` `rollupOptions.input`, so it is not part of production builds.

**Status (2026-11-30):** First implementation exists (in git since 2026-12-15): `main.ts` orchestrator, all modules A–G in `modules/`, `shared/{recorder,analysis,ui}.ts`, and a dedicated worklet `public/worklets/wizard-recorder.worklet.js`. *(Past status: "Not yet implemented — design only".)* The rest of this document is the design it was built from; individual sections may not match the code exactly.

## Architecture

```
tests/raw-audio-wizard/
├── index.html          HTML shell
├── main.ts             Orchestrator: stepper UI, module runner, results dashboard
├── modules/
│   ├── detector.ts        A: Browser/platform detection + backend inference
│   ├── constraint-test.ts B: getUserMedia constraint compliance
│   ├── signal-test.ts     C: Signal quality analysis (spectrum, noise floor)
│   ├── aec-test.ts        D: AEC loopback presence detection
│   ├── latency-test.ts    E: Round-trip latency measurement
│   ├── remediation.ts     F: Fix instruction generator
│   └── matrix.ts          G: Static browser comparison reference
└── shared/
    ├── recorder.ts         Common worklet recording helper
    ├── analysis.ts         Re-export from tests/calibration-test/analysis.ts
    └── ui.ts               Card components, progress stepper, results table
```

## Usage

Default: **Run Full Diagnostic** — executes all modules sequentially with a
progress indicator. After completion, the results dashboard shows green/yellow/red
per test, with expandable details.

**Re-run individual modules** from the dashboard after the full run.

**Export Report** — downloads a JSON blob compatible with the calibration test
harness diagnostics dump (can be uploaded to Vercel Blob for debugging).

## Modules

### A. Browser & Platform Detection

Detects:
- Browser (Chrome, Firefox, Safari, Edge)
- OS (Windows, macOS, Linux, iOS, Android)
- Audio backend (inferred from behavior — not directly readable)
- `getSupportedConstraints()` result
- AudioWorklet support

### B. Constraint Compliance Test

Tests each constraint type and compares requested vs actual via `getSettings()`:

| Constraint | Chrome path | Firefox path |
|---|---|---|
| `echoCancellation` | `{ exact: false }` | `false` (ideal) |
| `noiseSuppression` | `{ exact: false }` | `false` (ideal) |
| `autoGainControl` | `{ exact: false }` | `false` (ideal) |
| `sampleRate` | not needed | `ctx.sampleRate` |
| `advanced[]` array | tested | tested |
| `goog*` flags | tested (Chrome only) | skipped (would throw) |

After `getUserMedia`, reads `track.getSettings()` and `track.getCapabilities()`,
flags discrepancies.

### C. Signal Quality Test

Records a known test signal and analyzes the captured audio for processing:

1. **White noise record** — record 1s of noise, compute FFT:
   - Frequency response flatness (if rolled off above 8–12kHz → noise suppression)
   - Sub-200Hz attenuation (→ high-pass filter)
   - Noise floor consistency (→ AGC if level varies)
2. **Silence record** — record 1s of silence:
   - Noise gate detection (→ noise suppression if noise floor drops mid-recording)
3. **Amplitude step** — record + compare peak levels across segments:
   - AGC detection (→ gain adapting to input level changes)

### D. AEC Presence Test

Determines if Acoustic Echo Cancellation is active:

1. Play a short test tone (1kHz square wave, 100ms) through the output.
2. Immediately record through the mic while tone is playing.
3. Cross-correlate recording with the original tone.
4. If the tone is suppressed in the recording → AEC is active.
5. Also measures suppression depth and convergence time.

Can optionally use the **early-AEC hack**: acquire a fresh stream and record
within the pre-convergence window, then compare with post-convergence recording
to measure the window size.

### E. Latency Test

Measures round-trip audio latency:

1. Play a test tone through the output.
2. Record through the mic simultaneously.
3. Cross-correlate to find the offset.
4. Reports: round-trip latency, `outputLatency`, `inputLatency`, jitter (σ).

### F. Remediation Guide

Generates platform-specific fix instructions based on which tests failed:

| Detection | Recommendation |
|---|---|
| Firefox Linux + AEC active | Set `about:config` flags: `media.getusermedia.audio.processing.aec.enabled` → `false`, etc. |
| Firefox Linux + constraint compliance failed | Try `media.cubeb.backend` → `alsa` |
| Firefox (any) + `{ exact: false }` throws | Already handled — using ideal constraints; this is expected |
| Chrome + constraints honored | No action needed |
| Chrome + constraints ignored | Check `chrome://flags/#chrome-webrtc-echo-cancellation` |
| Safari + constraints ignored | Platform limitation; consider Chrome/Firefox |
| iOS (any browser) | Raw audio not possible on iOS — WKWebKit enforces processing |

### G. Browser Comparison Matrix

Full reference: see matrix section below.

## Browser / Platform Matrix

| Capability | Chrome Win | Chrome Mac | Chrome Linux | Chrome Android | Firefox Win | Firefox Mac | Firefox Linux | Safari macOS | Safari iOS |
|---|---|---|---|---|---|---|---|---|---|
| Raw audio (no AEC/NS/AGC) | ✅ | ✅ | ✅ | ✅ | ⚠️ | ✅ | ❌ | ⚠️ | ❌ |
| `{ exact: false }` support | ✅ | ✅ | ✅ | ✅ | ❌ | ❌ | ❌ | ✅ | ❌ |
| AudioWorklet | ✅ 66+ | ✅ 66+ | ✅ 66+ | ✅ 66+ | ✅ 76+ | ✅ 76+ | ✅ 76+ | ✅ 14.1+ | ✅ 14.5+ |
| Worklet latency (128/48k) | 2.7ms | 2.7ms | 2.7ms | 5–10ms | 2.7ms | 2.7ms | 2.7ms | 2.7ms | 5–10ms |
| Sample rate control | ✅ | ✅ | ✅ | ❌ | ✅ | ✅ | ✅ | ❌ | ❌ |
| Stereo mic capture | ✅ | ✅ | ✅ | ❌ | ✅ | ✅ | ✅ | ⚠️ | ❌ |
| `goog*` flags | ✅ | ✅ | ✅ | ✅ | ❌ | ❌ | ❌ | ❌ | ❌ |
| `advanced[]` constraints | ✅ | ✅ | ✅ | ✅ | ❌ | ❌ | ❌ | ❌ | ❌ |
| PipeWire native cubeb | — | — | ❌ | — | — | — | ❌ | — | — |

**Legend:** ✅ = Works. ⚠️ = Partial / device-dependent. ❌ = Does not work.

### Platform Notes

**iOS (all browsers):**
- All iOS browsers use WKWebView (Apple policy) — same WebKit rendering engine.
- `echoCancellation: false` is ignored — audio processing is enforced at the OS level.
- Sample rate fixed by hardware/OS (typically 16kHz voice mode or 48kHz).
- Mono-only capture in all configurations.
- AudioWorklet: iOS 14.5+ (Apr 2021). Reported PWA audio context crashes on iOS 26.x (2025–2026).
- `autoGainControl`, `noiseSuppression` constraints ignored.
- `{ exact: false }` not supported — throws `OverconstrainedError`.

**Safari macOS:**
- AudioWorklet: Safari 14.1+ (Apr 2021).
- `echoCancellation: false` — fixed in WebKit r252681 (Nov 2019, Safari 13+). Works on modern Safari.
- **Safari 26 quirk (2025–2026):** `echoCancellation: false` forces stereo and ignores `channelCount: 1`. With `echoCancellation: true`, mono works as expected. Reported on Apple Dev Forums (Apr 2026).
- `sampleRate` constraint: not supported.
- `channelCount: { exact: 1 }` may throw on some devices when EC is off.
- `advanced[]` constraints: not supported.
- System-level audio processing: `AVAudioEngine` voice processing mode introduced in macOS 10.15 (Catalina, 2019), significantly upgraded in macOS 14 (Sonoma, 2023). Cannot be disabled from the browser.

**Chrome Android:**
- `{ exact: false }` generally works — raw audio achievable on most devices.
- Some devices enforce AEC at the HAL level (vendor-specific).
- No sample rate control — fixed by device hardware.
- Stereo mic capture: rare — most Android devices expose mono only.
- `echoCancellationMode` for `getUserMedia()` is being standardized (Chrome Platform Status, 2026).
- `applyConstraints()` reconfiguration of audio tracks is partially broken (Chromium issue #40555809, open since 2017).

**Firefox Linux:**
- **No native PipeWire cubeb backend exists.** Issue [mozilla/cubeb#705](https://github.com/mozilla/cubeb/issues/705) opened Apr 2022, still open as of 2026.
- **Default backend:** `pulse-rust` (Tier-1). Audio flows through `firefox → cubeb(pulse-rust) → pipewire-pulse bridge → PipeWire → ALSA`.
- **Cannot force native PipeWire:** `media.cubeb.backends = pulse,pipewire,alsa` and `media.peerconnection.webrtc.disable_pulseaudio = true` do NOT switch to native PipeWire (confirmed Mozilla Connect, Nov 2025–Mar 2026).
- **`about:config` flags are the only reliable fix:**
  - `media.getusermedia.audio.processing.aec.enabled` = false
  - `media.getusermedia.audio.processing.agc.enabled` = false
  - `media.getusermedia.audio.processing.noise.enabled` = false
  - `media.getusermedia.audio.processing.hpf.enabled` = false
- **`media.cubeb.backend = alsa`** works (Tier-3) but is legacy/unmaintained. Bypasses `pipewire-pulse` bridge entirely. May break multi-device routing.
- `advanced[]` constraints: not supported in practice — Firefox throws or ignores them.

## Last Resort: Early-AEC Hack

If all other methods fail, see `docs/notes/early-aec-hack.md`. This exploits
the ~1–2s AEC pre-convergence window after `getUserMedia` to capture short
raw signals. Suitable only for latency calibration, not production recording.

## Integration with Calibration Tests

The wizard's findings determine which calibration algorithms are usable:

| Wizard result | Recommended calibration |
|---|---|
| Raw audio confirmed | Beep test, MLS test, BeepFreq test, meta-freq scan |
| AEC active but constraints honored | Clap v2 (AEC-proof), Early-AEC beep |
| AEC + processing forced | Clap v2 only, with silence gaps for AEC de-adaptation |
| Raw audio impossible (iOS) | Not suitable for tone-based calibration; clap v2 with manual timing |
