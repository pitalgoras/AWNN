# AWNN Multitrack Audio Editor

AWNN is a web-based **Song Builder**: a multitrack recorder and lyrics editor for choirs. Record each voice (Instruments, Sopranos, Altos, Tenors, Basses) over a click track, assign lyrics to voices, sync them to audio, and export `.awnn` projects for the AWNN Rehearsal app.

## Key Features
- **Multitrack Waveform Rendering**: Visual representation of multiple audio tracks.
- **AudioWorklet Metronome**: Live, sample-accurate click scheduling on the AudioContext clock (no pre-rendered click track).
- **High-Precision Tempo Control**: `BpmInput` component supporting typing, vertical scrubbing (drag), and arrow key adjustments.
- **Metronome Settings Modal**: Dedicated interface for BPM, Time Signature, and Metronome Volume.
- **Envelope Automation**: Precise volume automation per track with linear interpolation.
- **Track Management in Settings**: Add, remove, reorder, and rename tracks directly from the settings modal.
- **Track Color Customization**: Integrated color picker for each track in the settings page, with default colors for vocal parts (Soprano, Alto, Tenor, Bass).
- **Solo via Long-Press Mute**: Streamlined UI by removing solo buttons; solo is now activated by a long-press on any track's mute button.
- **Responsive Layout**: Fully adaptive UI that scales to any screen size and orientation, with dynamic track heights and a proportional sidebar.
- **AudioWorklet Recording**: Always-on rolling buffer (no MediaRecorder), optional 1-bar count-in, per-clip head, and latency compensation per audio setup with visual/automatic calibration.
- **Lyrics Builder**: Voice-tagged lyrics (`[S]`, `[A]`, `[T&B]`, `[ALL]`…), section tags, and a voice-activity heatmap.
- **Project Files**: `.awnn` ZIP export/import (metadata + WAV per clip); settings and projects persisted in IndexedDB.
- **Enhanced UI Controls**: Range sliders (Volume, Offset, Zoom) with larger hit areas and "click-to-jump" functionality.
- **Intelligent Interaction**: Double-click to select clips, drag-to-delete automation nodes, and dynamic track expansion.
- **Performance Optimized**: Timeline grid virtualization, granular store selectors and an allocation-free recording path.

## Documentation
For detailed information on features, specifications, and audio logic, please refer to the following documents:

- [Features Tracking](./docs/FEATURES.md)
- [Project Specifications](./docs/SPECS.md)
- [Audio Engine & Interaction Logic](./docs/AUDIO_LOGIC_SPECS.md)
- [Recording Logic](./docs/RECORDING_LOGIC.md)
- [Working Memory — state, plans and rules in short](./docs/WORKING_MEMORY.md)
- [Single-Clock Migration (superseded)](./docs/SINGLE_CLOCK_MIGRATION.md)
- [Architecture History — past designs & defaults](./docs/ARCHITECTURE_HISTORY.md)
- [Calibration Test Harness](./docs/CALIBRATION_TEST.md)
- [Development History](./docs/devhistory.md)

## Tech Stack
- **Frontend**: React 19, TypeScript, Tailwind CSS 4
- **State Management**: Zustand 5 + `mutative` (with granular selectors for performance)
- **Audio Engine**: Custom `MultiTrack` / `WebAudioPlayer` over `wavesurfer.js` 7 (canvas waveforms) + AudioWorklets for recording, metronome and calibration *(originally `wavesurfer-multitrack`)*
- **Persistence**: `localforage` (IndexedDB), JSZip for `.awnn` files
- **Build Tool**: Vite 5; Vitest for unit tests
- **Hosting**: Vercel (optional `api/` functions for the feedback chat)

## Performance Architecture
Performance is a core priority for AWNN. The application achieves high responsiveness through:
- **Canvas-Based Waveforms**: All audio waveforms are rendered using the HTML5 Canvas API via `wavesurfer.js`, ensuring smooth scrolling and zooming even with multiple tracks.
- **Granular State Selectors**: Using Zustand's selector pattern to prevent unnecessary component re-renders during high-frequency updates (like playhead movement).
- **Timeline Grid Virtualization**: The grid and labels are virtualized to render only the visible portion of the project, maintaining 60fps at any zoom level.
- **Asynchronous Peak Calculation**: Waveform peaks are pre-calculated off the main thread to ensure instantaneous track initialization.
- **Debounced Audio Regeneration**: Metronome and other dynamic audio buffers are generated with debounced logic to prioritize UI responsiveness.

## Getting Started
1. **Install Dependencies**: `npm install`
2. **Start Dev Server**: `npm run dev`
3. **Build for Production**: `npm run build` (type-check + bundle)
4. **Run Tests**: `npm run test`

