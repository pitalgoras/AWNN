# Sync checks

| Command | Where | Sound | What it shows |
|---|---|---|---|
| `npm run test:sync` (`run.mjs`) | headless Chromium here | muted, metronome wired to the recorder | Scheduling: tracks, clicks and takes agree to 0.02 ms; head kept; loop, tempo, notices |
| `npm run test:phone` (`run.mjs --phone`) | Android browser over USB | muted, simulated microphone | The same on the phone's browser and processor |
| `npm run test:sound` (`real-sound.mjs`) | Android browser over USB | **real**: output, air, microphone | Where real takes land, after calibrating, reloading, overdubbing, over minutes |
| `node real-sound.mjs --simulated [--lowpass=3400]` | headless Chromium here | output fed back after 430 ms, with noise | Checks the real sound test itself: it must find 430 ms (plus 2.65 ms with the filter) |

`browser.mjs` serves the build and drives either browser. Node 20 or later; the phone needs `--experimental-websocket` (the npm scripts pass it).

## Before a phone run
- USB debugging on, a cable that carries data (a charging-only cable shows nothing in `adb devices` or `lsusb`), lying still: a wobbly
  cable ends the run with "Connection to the phone lost".
- Phone unlocked, the browser in front. The test waits up to 3 minutes for that; once its page is open it keeps the screen on by itself
  (wake lock), so the phone may then go into a box.
- Close private tabs: the connection reaches all of them. The tests use only their own tab, at `127.0.0.1`, and clear its data at the end.

## Real sound test: setup
- AWNN opens the browser's default microphone. With Bluetooth earbuds connected that was **the earbuds' microphone** (call mode). Then the
  earbuds must hear each other: both in a small closed box, the opening of one pointing at the other. The phone's position does not matter.
- The test sets the phone's volumes near the top (call, media, Bluetooth call) and puts them back afterwards. In call mode the call volume
  counts, not the media volume.

## Pitfalls already met (2026-12-17), so nobody walks into them again
| Symptom | Cause | Now |
|---|---|---|
| Clicks found ~120 ms *before* the beat | Delay (≈490 ms) longer than half a beat at 120 bpm: a click was matched to the next beat | 40 bpm (1.5 s a beat) |
| Takes with 2 clicks only | At 40 bpm the count-in lasts 6 s, and recording time was counted from Record | Wait for the count-in too |
| Clicks ±250 ms off within one take | Earlier takes still playing: the microphone heard their clicks again | Every track muted except for the overdub |
| One loud sound taken for a click | Loudest peak per beat | Matches added up over all beats first (as the box test does) |
| AWNN's clicks barely heard (10–20× the background) | 50 ms tones at 1000/1500 Hz, smeared by a call-quality link | Measuring sweeps found by their shape: up to 1800× |
| Dialog buttons not pressed | Below the visible part of the dialog | Scrolled into view first |
| "Microphone statistics 71299 ms" | `MediaStreamTrack.stats` latencies are already in ms | Not multiplied |
| Different delays for different sweeps (487–496 ms) | **Not established.** Each was in another take, and the same sweep varied 3.2 ms between takes | `--bands`: two sweeps alternating in the same take |
| Playhead leaps back 0.2 s once a second (phone) | Brave reports `outputLatency` ~21 ms, then ~240 ms for 16–50 ms, every second | `steadyOutputLatency()`: highest of the last 2 s (devhistory §AO) |
| `getOutputTimestamp()` as a cure for that | Same jumps: built on the same figure | Not used |
| Takes and clicks drift apart when playing from stop, fine after a jump | Muting disconnected the take; Chromium held it back until the playhead (output latency later) unmuted it | Muted by volume; `test:sync` checks the played mix (devhistory §AP) |
| A take placed 12.5 ms early on the computer | AWNN's stall watch took the clocks' slow drift for a hiccup and added it | Open decision, see devhistory §AN |

## Rules for reading results
- Compare what is **played** (the recorded mix), not only what was scheduled: the engine may do something else with a start command.
- A method is consistent with itself; two methods may differ by a few ms because of *how* they measure (user's experience). Compare
  methods or sounds only alternating within the same take, never one after another.
- Check a new method against a simulated route first: a pure delay, then a cut-off that delays all frequencies equally (`--lowpass`).
- A reload restarts the whole audio engine, output included: a change after a reload is not proof that the microphone moved.
