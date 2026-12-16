# audio-latency

Measures the real delay from sound output to microphone, in the browser, on whatever audio hardware is connected.

It is a project of its own that lives inside AWNN's repository. **It imports nothing from AWNN**; AWNN may import it.
One copy of the code serves both, so a result here holds there. To move it to its own repository:
`git subtree split -P packages/audio-latency`.

## Rules
- **The measured delay is the truth.** What the browser reports (`outputLatency`, `baseLatency`) depends on browser and
  platform. It is recorded as a hint and never used in a result.
- **No result is better than a wrong one.** Every method can answer "could not be measured".
- **Nobody has to keep time**, and nobody has to keep still or quiet.

## Box test (`src/box-test.ts`)
For earbuds that barely hear each other. Both go into a small box (not their charging case).
1. **Explore:** steady hiss, on/off hiss and chirps, in five frequency bands. Which get through?
2. **Measure:** repeat a coded pattern made of those until one delay stands out.
3. **Confirm:** a different pattern must give the same delay within 2 ms.

`src/coded.ts` adds up repetitions of a known pattern, so it grows while everything else averages out. Loud knocks are
levelled first. Confidence is the best delay's strength against the next best; simulated at 48 kHz:

| | 3 repetitions (8 s) | 12 repetitions (33 s) |
|---|---|---|
| Noise only, highest of 10 | 1.22 (one band alone: 1.40) | 1.11 |
| Sound 30 dB below the handling noise | 9.5 or more | 11.0 or more |
| Sound 36 dB below | 6.4 or more | 7.6 or more |

It needs 2 to be sure. First real earbuds (Samsung A14): all three sounds agreed within 0.1 ms, steady hiss clearest.
**Not known yet:** what other earbuds do to each kind of sound. They may remove their own sound or
treat steady hiss as noise; that is what "explore" finds out.

## Recognising the setup (`src/setup.ts`)
Same setup, same delay, provided the microphone is opened steadily (see below): otherwise a Samsung A14 added 34 to
179 ms, different each time. A setup is the microphone's ID, the output's ID, and whether the browser processes the sound.

How unique the IDs are, from Chromium's source (2026-12). Firefox and Safari have not been checked:
| | ID made from | Unique |
|---|---|---|
| Linux, Windows, Mac | the system's own ID of the device | one per device |
| Android phones | a fixed number per type; names are "Bluetooth headset", "Speakerphone", … | **one per type** |

- IDs should last until the site's data is cleared, by the source. On a Samsung A14 the setup's ID even stayed the same after
  deleting the cookies and restarting the phone. Group IDs change with every page load.
- "default" is not an ID, so the device behind it is worked out: same group, name in the label, or Chromium's fixed order
  on Android. If the browser does not tell (Linux with several devices), any change in the list counts as another setup,
  and switching the system's default between devices that stay connected goes unnoticed.
- Android's names describe a way of routing a call, not a microphone: "Headset earpiece" is the phone's own microphone.
  `describeMic()` puts them in plain words.
- **Android does not name the output.** The ID therefore includes everything offered as a microphone. A Bluetooth device that
  offers none (a speaker, or earbuds connected for media only) cannot be told from the phone's own speaker.
- **Open:** telling two Bluetooth headsets apart on Android. The reported latency is no fingerprint: with the same earbuds
  it was 21 to 285 ms. It follows the route: about 21 with the Bluetooth microphone on, about 278 with the phone's.

## Opening the microphone with a steady delay (`src/steady-mic.ts`)
`openSteadyMicrophone()` waits for the sound route to settle and opens the microphone again, then keeps watching for stalls
of the audio engine. AWNN records and calibrates through it. Why: `docs/webaudio-quirks`.

## Restart test (`src/restart-test.ts`)
Measures ten times: untouched, after rebuilding only the connection between microphone and audio engine, after reopening
the microphone, after restarting the audio engine. It shows which of these moves the delay, and whether a rebuilt
connection always gives the same one. Suspect and sources: AWNN's `docs/devhistory.md` §AF.

## Other tests (`src/analysis.ts`)
Six chirps for a quick delay, which microphone hears taps, and how high the sound reaches.

## Use
- Page: `/packages/audio-latency/page/index.html` (part of AWNN's build). `/tests/device-check/` redirects there.
- Checks: `npx vitest run packages/audio-latency`, types: `npx tsc -p packages/audio-latency`. The page's Self-check runs
  the same list (`src/cases.ts`) on the device, without the slowest three.
