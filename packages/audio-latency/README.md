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

## Other tests (`src/analysis.ts`)
Six chirps for a quick delay, which microphone hears taps, and how high the sound reaches.

## Use
- Page: `/packages/audio-latency/page/index.html` (part of AWNN's build). `/tests/device-check/` redirects there.
- Checks: `npx vitest run packages/audio-latency`, types: `npx tsc -p packages/audio-latency`. The page's Self-check runs
  the same list (`src/cases.ts`) on the device, without the slowest three.
