# Why a web recording lands late, and why the delay changes when you reopen the microphone

*AWNN dev notes, December 2026. Based on Chromium's and Firefox's source as of that month, Chromium 131 on Linux, and one
Android phone. What is proven and what is not is marked.*

AWNN records one voice after another in the browser. You hear the tracks, you sing, and the new take has to land where you
sang it. Sound needs time to reach your ears and your voice needs time to come back, so every take arrives late and has to be
moved back by exactly that delay. With Bluetooth earbuds we measured about half a second.

We wanted to measure it once per set of headphones and store it. Then one phone gave this:

| Samsung A14, Brave (Chromium 158), Bluetooth earbuds | Microphone first opened | Same microphone, reopened | Difference |
|---|---|---|---|
| Phone's microphone, test 1 | 688 ms | 510 ms | 179 ms |
| Phone's microphone, test 2 | 642 ms | 515 ms | 128 ms |
| Earbuds' microphone, test 1 | 611 ms | 486 ms | 125 ms |
| Earbuds' microphone, test 2 | 567 ms | 489 ms | 78 ms |
| Earbuds' microphone, test 3 | 524 ms | 490 ms | 34 ms |
| Phone's microphone ("Speakerphone"), test 3 | 672 ms | 508 ms | 164 ms |

Each figure is the middle one of three, which mostly agreed within half a millisecond and always within 2.5. So the delay is
steady while the microphone stays open. Two things stand out. The first opening is always the slow one, by a different amount
each time. And **after reopening, the delay is nearly the same every time**: within 7 ms per microphone, over several tests
after putting the earbuds back in their case, and after restarting the phone.

## The short version

1. Browsers keep a **queue between the microphone and Web Audio**. In Chromium, when the audio engine stalls, the queue fills,
   and **nothing ever empties it**. The stall stays as extra delay until you build a new connection.
2. Connecting Bluetooth, or opening a microphone, can make the system change the sound route. Chromium then closes and reopens
   its output. That is such a stall.
3. `outputLatency` does not show it. `currentTime` falling behind `performance.now()` does.
4. **Wait for the route to settle, then close the microphone and open it again.** A new `MediaStreamAudioSourceNode` alone also
   drops the extra delay, but it can be off by one block.

## How the queue keeps the delay

The microphone delivers sound in blocks, at its own pace. The audio engine asks for it at the pace of the output. Between them
Chromium has a queue, `WebAudioMediaStreamAudioSink`
([source](https://chromium.googlesource.com/chromium/src/+/refs/heads/main/third_party/blink/renderer/modules/mediastream/webaudio_media_stream_audio_sink.cc)).
Four things in the code matter together:

- **Its room** is six reads: `kMaxNumberOfBatchReads = 6`, times the microphone's block, as long as the output's batch is no
  longer than a block.
- **When it is full, the new sound is dropped**, not the old one.
- **It is never cleared.** Only a new connection, or another sound format, makes a new queue.
- Both sides run at the same speed, so a queue that got longer **stays** longer.

Now let the output stop for a moment. When the output device changes, `OutputController::ProcessDeviceChange()`
([source](https://chromium.googlesource.com/chromium/src/+/refs/heads/main/services/audio/output_controller.cc)) recreates the
stream: stop, close, open, start. Nobody collects from the queue, the microphone goes on filling it, and whatever piled up is
how late you are from then on.

### In a real browser

[`queue-test.mjs`](queue-test.mjs) suspends an `AudioContext` while its input goes on, then compares the old connection with a
fresh one to the same stream. Chromium 131, Linux, first run of two:

| Engine stopped for | Old connection behind a fresh one |
|---|---|
| 7 ms | 2 ms |
| 38 ms | 41 ms |
| 49 ms | 51 ms |
| 100 ms | 72 ms |
| 190 ms | 72 ms |
| 511 ms | 73 ms |

As long as the stall, until the queue is full.

### In simulation

[`queue-simulation.py`](queue-simulation.py) applies the same rules. Delay added by the queue, at 48 kHz:

| Microphone block | Room | No stall | After a 100 ms stall | After 500 ms | New connection |
|---|---|---|---|---|---|
| 10 ms | 60 ms | 15–25 ms | 60–70 ms | 60–70 ms | 15–25 ms |
| 20 ms | 120 ms | 24–44 ms | 120–140 ms | 120–140 ms | 24–44 ms |
| 40 ms | 240 ms | 43–82 ms | 139–184 ms | 240–280 ms | 43–82 ms |

After a 200 ms stall the extra delay was the same a minute later.

The last column is the catch: **a new connection is not exactly repeatable**. It varies by up to one block, depending on where
in a block it starts. Making several and keeping the fastest helps: with 40 ms blocks, the fastest of eight was within 13 ms in
95% of the runs.

## Is that what the phone did?

**Yes.** The last test rebuilt only the connection and left the microphone open:

| Step | Delay |
|---|---|
| Microphone opened | 661.5, 661.4, 661.4 ms |
| Connection rebuilt | 485.5, then 525.5, 525.5 ms |
| Microphone reopened | 509.4, 509.4, 509.4 ms |

The extra delay went with the old connection. The phone delivers sound in **40 ms blocks**, so the queue can add up to about
200 ms, enough for everything we saw. And the rebuilt connection moved by exactly one block on its own. The rest fits too:

- The route changed before every one of the slow measurements. In five of six tests it was in the first second after opening the
  microphone: the reported output latency went, for example, 21 → 5 → 274 ms with the phone's microphone and 80 → 11 → 21 ms with
  the earbuds'. In the sixth it was later, somewhere in the first minute: from about 237 to 11 ms.
- A stall adds its own length, and stalls vary. The first opening was 34 to 179 ms slower. What is left after reopening does not vary.
- It was shorter after reopening, never longer, and barely moved in between.

Not all of it fits neatly. Another test on the same phone opened the earbuds' microphone before anything had played, and gave 465
and 441 ms, 25 to 50 ms *less* than after reopening. Starting elsewhere in a block explains part of that.

The block's size comes from Android's `AudioRecord.getMinBufferSize()` and depends on the phone. `track.getSettings().latency`
tells it.

## Other browsers

**Firefox.** The first microphone shares one callback with the output, and without processing its sound goes straight through
([`DeviceInputTrack.h`](https://github.com/mozilla-firefox/firefox/blob/main/dom/media/DeviceInputTrack.h)), so this should not
happen. A *second* microphone, or sound crossing between two contexts, goes through
[`AudioDriftCorrection.cpp`](https://github.com/mozilla-firefox/firefox/blob/main/dom/media/driftcontrol/AudioDriftCorrection.cpp):
it starts with 50 ms or more, doubles that after running dry, and later shrinks it in small steps. There the delay can move while
you record. *Read, not run.*

**Safari and iOS.** After running dry,
[`WebAudioSourceProviderCocoa.mm`](https://github.com/WebKit/WebKit/blob/main/Source/WebCore/platform/mediastream/cocoa/WebAudioSourceProviderCocoa.mm)
gives silence until a margin has built up again. So here too the delay depends on what happened before. *Read, not run.*

**Bluetooth itself** can move as well. An
[Apple forum thread](https://developer.apple.com/forums/thread/679274) reports AirPods starting at about 215 ms and falling to
about 155 ms over 20 to 30 minutes (we only saw a summary of it, not the thread). No trick in the browser cures that.

We found nobody describing this exact problem. The closest is a voice app whose Web Audio graph
[runs behind](https://github.com/natrontech/wattroom/pull/4466) the plain audio element "by a different amount after every join".
Its author names the same queue.

## Which numbers to trust

| Figure | What it tells | What it does not |
|---|---|---|
| `outputLatency` | The output route, as the system describes it | The queue. It stayed at 269–286 ms while the real delay fell by 178 ms. It also jumps at start-up and between routes |
| `track.stats.latency` (Chrome) | The input, up to delivery | The queue comes after it |
| `track.getSettings().latency` | The microphone's block (one buffer, not the whole delay) | |
| `currentTime` against `performance.now()` | How long the engine stood still, so how much the queue gained, up to its room | Anything from before the connection was made |
| A measurement through the air | The truth, for now | Whether it still holds after the next route change |

On Android, a native developer found that the system's own timestamps
[leave out part of Bluetooth's delay](https://github.com/marrasen/gunim/issues/268), so do not expect better from the browser.

## Measuring a delay you can barely hear

Two earbuds hardly hear each other, and handling them is louder than what they play. Beeps fail there. What works is a **known
pattern repeated many times**: adding the repetitions up makes the pattern grow while everything else averages out. Level loud
knocks first, or a single one outweighs the rest.

- In simulation, six chirps fail with the sound 20 dB below the noise. Twenty seconds of coded hiss still work at 40 dB below.
- With real earbuds in a box: steady hiss, hiss switched on and off, and chirps gave 464.7, 464.6 and 464.6 ms.
- Confirm with a second, different pattern, and give no number when they disagree.
- Do not ask people to clap along. They are tens of milliseconds off.

The code is in [`packages/audio-latency`](../../packages/audio-latency/README.md).

## More traps we fell into

- **Android's microphone names are not microphones.** Chrome offers "Speakerphone", "Headset earpiece", "Bluetooth headset",
  "Wired headset" and "USB audio". They are ways of routing a call. "Headset earpiece" was the phone's own microphone.
- **Device IDs are per type on Android phones**, one per device on computers. Two Bluetooth headsets look the same.
- **`groupId` changes with every page load.** Use it only to compare devices within one list.
- **`"default"` is not an ID**, and you get it whenever you do not choose a microphone.
- **`AudioContext.sinkId` stays empty** in Chrome unless you set it, so it does not tell you that the output changed. Compare
  `enumerateDevices()` after `devicechange`, and again before recording.
- **The earbuds' microphone changes the sound.** Of our test tones, 6.5 kHz came through and 10 kHz did not. With the phone's microphone the
  same earbuds played all of them, up to 13 kHz. Turn echo cancellation, noise suppression and gain control off, or Chromium on Android puts
  the phone in call mode.
- **Bluetooth speakers sleep.** After silence they can swallow the first half second. Play something before what matters.
- **Do not add `outputLatency` to clicks or tracks only.** Both go through the same output. Schedule them from one start time.
- **In an `AudioWorklet`, count from your place in the block.** `currentFrame` is its first sample. Ignoring that made our
  metronome up to 2.7 ms late.
- **A headless browser uses your real sound device.** Our "strange" 320 ms test machine was a Bluetooth speaker.

## What we do

1. Open the microphone and wait until `outputLatency` has settled, about a second.
2. Close it and open it again. On Android always; elsewhere only if `currentTime` fell behind `performance.now()`.
3. Keep comparing the two clocks. If the engine stands still later, shift the next recording by that time, or repeat step 2 while
   nobody is recording. The shift only holds while the queue is not full; we trust it up to half of its room. *On phones this shift is
   not confirmed yet.*
4. Measure the delay through the air, once per audio setup, with the microphone opened in the same way.

Why reopening gives the same delay each time and a new connection does not, we have not proven. Probably a fresh microphone
always delivers its first block at about the same point, while a new connection starts anywhere within one.

The code is [`steady-mic.ts`](../../packages/audio-latency/src/steady-mic.ts). On our phone its ingredients gave 508 to 515 ms in
four tests. The finished version has only run on a computer so far.

## Run it yourself

```bash
node docs/webaudio-quirks/queue-test.mjs          # Node 22+, Chromium; silent, opens no microphone
python3 docs/webaudio-quirks/queue-simulation.py
```
