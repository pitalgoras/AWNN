# iOS Compatibility

Started 2026-12-07 on branch `dev-0.9.3`, after the app was reported not to start on iOS (Safari and Chrome,
which normally share the WebKit engine). **Not yet confirmed on a real device.** Update the checklist as devices are tested.

## Fixes

| Area | Risk on iOS | Fix | Checked |
|---|---|---|---|
| Startup | A decoding failure left the app on "Initializing Engine" | Empty tracks use a silent buffer; an undecodable clip becomes silence (`webaudio.ts`) | WebKitGTK with forced failure, unit test |
| Startup | No console on a phone | After 10 s, the page shows the errors (`index.html`) | WebKitGTK |
| First tap | iPhones have no page fullscreen: the call threw | Skipped, button hidden (`App.tsx`) | WebKitGTK |
| Audio | WebKit's `interrupted` state; audio stopped by the mic, a call or the background | `contextState.ts`: `needsResume`, `resumeContext`, `keepContextAwake` | WebKitGTK, context suspended during playback |
| Audio | Ring/silent switch mutes Web Audio | `navigator.audioSession.type = 'play-and-record'` (where supported) | Not testable off-device |
| Audio | Small limit of open AudioContexts | Decoding uses an `OfflineAudioContext` (`createDecodeContext`) | Chromium, save |
| Metronome | First tempo was computed for 44.1 kHz; iPhones usually run at 48 kHz | Sample rate is set first (`metronome.worklet.js`) | Code only |
| Save | The download link was revoked before iOS's confirmation | Revoked after 60 s; generic file type | Chromium |
| Open | Files with unknown extensions are greyed out | No file filter on iOS | Not testable off-device |
| Layout | `100vh` extends under Safari's bars; notch and home indicator | `--app-height: 100dvh`, safe-area insets | Chromium |
| Keyboard | It covers the page without resizing it | `useOnScreenKeyboard`: app fits above it; in portrait Lyrics mode the second top-bar row, mute and record hide, and the voices take one row | Chromium, simulated |
| Focus | Safari focuses on the mouse events after a tap | `touchend` / `mousedown` handled in `LyricsBuilder.tsx` | Chromium |
| Touch | Page zoom on small inputs and double tap; long-press selection | `index.css` | Not testable off-device |

WebKitGTK shares WebKit's JavaScript, layout and Web Audio code, but not iOS's decoders, audio session, keyboard or touch handling.

## Device checklist

Note the device, the iOS version and the browser. Tailwind 4 needs iOS 16.4 or later.

1. The app starts. If not, wait 10 s and take a screenshot of the grey box.
2. Play: the metronome is audible, also with the silent switch on.
3. Record 5 s, stop, play it back: there is sound and it is in time.
4. While playing, switch to another app and back: the sound returns, at the latest after a tap.
5. Lyrics, portrait: with the keyboard open, the voices sit right above it and the line being typed is visible.
6. Pressing a voice while typing keeps the keyboard open; placing a voice by tapping a word does not open it.
7. Swiping up in the voice box opens it without triggering the "go home" gesture.
8. Save the song, then open it again from Files.
9. Rotate: nothing sits under the notch or the home indicator.

## Open
- Play also opens the microphone (to have audio before a punch-in). On iOS this asks for permission and may change the output route or volume.
- Recording latency on iOS uses the generic estimate until calibrated.
