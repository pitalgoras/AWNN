 /**
  * RecordingEngine - Encapsulates all recording logic
  * Extracted from useAudioEngine.ts for modularity
  * 
  * REQUIREMENT: AudioWorklet is mandatory for this app to work correctly.
  * No fallback to MediaRecorder is provided.
  */
import { steadyOutputLatency } from '../time/outputLatency';
import { audioBufferToWav } from '../processing/audioBufferToWav';
import { calculatePeaksAsync } from '../processing/audioUtils';
import { clipStart, punchInWhilePlaying, type TimelineBase } from '../time/timeline';
import { perfLogger } from '../../utils/PerformanceLogger';
import type { DeviceLatencyProfile } from '../../store/useStore';
import { currentSetup } from '../../../packages/audio-latency/src/setup';
import { openSteadyMicrophone, type SteadyMic } from '../../../packages/audio-latency/src/steady-mic';
import { setupDelay, type TakeLatency } from './latencyComp';

export interface RecordingConfig {
  rawRecordingMode: boolean;
  outputLatencyMs: number;
  baseLatencyMs: number;
  extraLatencyMs: number;
  bpm: number;
  timeSignature: [number, number];
  preRollMode: string;
  isPlaying: boolean;
  currentTime: number;
  headLength: number; // Rolling buffer head length
  startupDelayMs: number; // How far ahead playback is scheduled when recording starts from stopped
  bufferSafetyMs: number; // Extra ms wait to ensure buffer is populated
  audioContextRef: React.RefObject<AudioContext | null>;
  // AudioWorklet is mandatory - no useAudioWorklet option
  deviceLatencyCache: Record<string, DeviceLatencyProfile>; // AudioSetup key → calibration
}

export interface RecordingCallbacks {
  onSetIsPlaying: (playing: boolean) => void;
  onSetIsRecording: (recording: boolean) => void;
  onAddPhrase: (trackId: string, phrase: any) => void;
  onSeekTo: (time: number, allowNegative?: boolean) => void;
  getStoreState: () => any;
  /** Start tracks and metronome so that the current position is rendered at `startAt` (AudioContext time). */
  onStartPlayback: (startAt: number) => void;
  /** The running transport's base in UserTime, or null when it is not playing. */
  getPlaybackBase: () => TimelineBase | null;
  /** Record was pressed and the microphone is not ready yet, or now is. */
  onPreparing: (preparing: boolean) => void;
  /** Recording ended without a clip. */
  onNoTake: (reason: 'before-punch-in' | 'no-audio') => void;
}

export class RecordingEngine {
  private config: RecordingConfig;
  private callbacks: RecordingCallbacks;

  // Recording state
  private mic: SteadyMic | null = null;
  private opening: Promise<void> | null = null;
  private starting = false; // between pressing Record and recording
  private keepReady: ReturnType<typeof setInterval> | null = null;
  private lastOpened = 0;
  private bufferSince = 0; // the rolling buffer has been filling since then
  private takeExtraMs = 0; // delay the open microphone had gained when the take began
  private disposed = false;
  private recordingCancelled = false;
  private activeTrackId: string | null = null;
  private punchInUserTime = 0; // User Time where user pressed Record (for clip startPos)
  private recordingSessionId = 0;

  // Idle timer: releases the microphone after 10 minutes without playing or recording.
  // (Past: 15 s. Opening it takes about 2 s on Android, too long between takes.)
  private stopTimer: ReturnType<typeof setTimeout> | null = null;

  // Rolling buffer head length from config (defaults to 1s)
  private get headLength(): number {
    return this.config.headLength ?? 0.5;
  }

  // AudioWorklet recording (shared clock with playback)
  private audioWorkletNode: AudioWorkletNode | null = null;

  constructor(config: RecordingConfig, callbacks: RecordingCallbacks) {
    this.config = config;
    this.callbacks = callbacks;
    
    // Expose debug API on window
    if (typeof window !== 'undefined') {
      (window as any).__recordingDebug = {
        getState: () => ({
          activeTrackId: this.activeTrackId,
          recordingSessionId: this.recordingSessionId,
          isRecording: this.isRecording(),
          hasStream: !!this.mic,
        }),
        start: (trackId: string) => this.startRecording(trackId),
        stop: () => this.stopRecording(),
        cancel: () => this.cancelRecording(),
        getConfig: () => this.config,
      };
      console.warn('RecordingEngine: Debug API available at window.__recordingDebug');
    }
  }

  /**
   * The open microphone still works, is still the one this setup would use, and its
   * delay is known, even if the audio engine stood still.
   */
  private async micIsCurrent(): Promise<boolean> {
    const mic = this.mic;
    if (!mic || !this.audioWorkletNode || mic.extraMs() === null || mic.stream.getAudioTracks()[0]?.readyState === 'ended') return false;
    const now = await currentSetup(!this.config.rawRecordingMode);
    return !now || now.key === mic.setup.key;
  }

  /**
   * After a stall, opens the microphone again while nobody needs it, so that the next
   * take neither waits nor depends on an estimate. Not during playback: with a Bluetooth
   * microphone it could be heard.
   */
  private freshenMic(): void {
    const busy = this.opening || this.starting || this.activeTrackId || this.config.isPlaying;
    if (!this.mic?.hasStalled() || busy || this.config.audioContextRef?.current?.state !== 'running') return;
    if (Date.now() - this.lastOpened < 10000) return; // a device that keeps stalling
    const idleSince = this.stopTimer !== null;
    this.initStream().then(() => { if (idleSince && !this.config.isPlaying) this.scheduleStopPlayback(); }, (e) => console.warn('RecordingEngine: microphone not ready:', e));
  }

  /** The audio setup changed: get the new microphone ready, if one was open. */
  deviceChanged(): void {
    if (!this.mic || this.opening || this.starting || this.activeTrackId) return;
    this.closeMic();
    this.initStream().then(() => { if (!this.config.isPlaying) this.scheduleStopPlayback(); }, (e) => console.warn('RecordingEngine: microphone not ready:', e));
  }

  async initializeForPlayback(): Promise<void> {
    this.cancelStopTimer();
    if (this.opening) return this.opening;
    if (this.mic) return;
    await this.initStream();
  }

  stopForPlayback(): void {
    this.cancelStopTimer();
    if (this.opening) return; // it closes what was there and belongs to whoever asked
    this.closeMic();
  }

  private closeMic(): void {
    if (this.keepReady) clearInterval(this.keepReady);
    this.keepReady = null;
    this.mic?.close();
    this.mic = null;
    if (this.audioWorkletNode) {
      this.audioWorkletNode.port.close();
      this.audioWorkletNode.disconnect();
      this.audioWorkletNode = null;
    }
  }

  scheduleStopPlayback(delay = 600000): void {
    this.cancelStopTimer();
    this.stopTimer = setTimeout(() => {
      this.stopTimer = null;
      this.stopForPlayback();
    }, delay);
  }

  cancelStopTimer(): void {
    if (this.stopTimer) {
      clearTimeout(this.stopTimer);
      this.stopTimer = null;
    }
  }

  updateConfig(config: Partial<RecordingConfig>) {
    this.config = { ...this.config, ...config };
  }

  isRecording(): boolean {
    return this.audioWorkletNode !== null;
  }

  /**
   * Opens the microphone afresh. Only one opening at a time: Play and Record may both
   * ask. Takes a few seconds on Android, where it is opened twice (see steady-mic.ts).
   */
  async initStream(): Promise<void> {
    this.cancelStopTimer();
    this.opening ??= (async () => {
      this.closeMic();
      try {
        await this.initAudioWorklet();
        const node = this.audioWorkletNode!;
        const mic = await openSteadyMicrophone(this.config.audioContextRef!.current!, { processing: !this.config.rawRecordingMode }, (source) => source.connect(node));
        // The engine may have been replaced meanwhile: leave no microphone open.
        if (this.disposed) { mic.close(); throw new Error('Recording engine was closed'); }
        this.mic = mic;
        this.lastOpened = this.bufferSince = Date.now();
        this.keepReady ??= setInterval(() => this.freshenMic(), 1000);
        console.log('RecordingEngine mic:', mic.setup.name, mic.stream.getAudioTracks()[0]?.getSettings());
      } catch (e) {
        this.closeMic();
        throw e;
      }
    })().finally(() => { this.opening = null; });
    return this.opening;
  }

  private async initAudioWorklet(): Promise<void> {
    const audioContext = this.config.audioContextRef?.current;
    if (!audioContext) {
      throw new Error('AudioWorklet init failed: AudioContext not available');
    }

    // AudioWorklet is mandatory - check support
    if (!audioContext.audioWorklet) {
      throw new Error(
        'AudioWorklet is not supported in this browser. ' +
        'Please use Chrome 64+, Firefox 79+, Safari 14.1+, or Edge 79+.'
      );
    }

    // FIXED: Resume AudioContext if suspended BEFORE creating AudioWorklet
    // Without this, currentTime doesn't advance and the worklet never starts
    if (audioContext.state === 'suspended') {
      await audioContext.resume();
    }

    try {
      // Load the AudioWorklet processor
      // Guard against "module already registered" on second recording attempt
      try {
        await audioContext.audioWorklet.addModule('/worklets/recorder.worklet.js');
      } catch (moduleErr) {
        const msg = moduleErr instanceof Error ? moduleErr.message : String(moduleErr);
        if (!msg.includes('already been added')) {
          throw moduleErr;
        }
        console.warn('AudioWorklet: module already registered, reusing existing processor');
      }

      // Create AudioWorkletNode with 1 output (needed to keep it active)
      this.audioWorkletNode = new AudioWorkletNode(audioContext, 'recorder-worklet', {
        numberOfInputs: 1,
        numberOfOutputs: 1, // Must have output to stay active in render graph
        channelCount: 1,
        processorOptions: {
          sampleRate: audioContext.sampleRate,
          headLength: this.headLength,
        }
      });

      // Handle messages from AudioWorklet
      this.audioWorkletNode.port.onmessage = (e) => {
        const data = e.data;
        if (data.type === 'RECORDING_STOPPED') {
          this.bufferSince = Date.now(); // the take emptied it
          console.warn('[ENGINE] RECORDING_STOPPED received', { sessionId: data.sessionId, curSession: this.recordingSessionId, cancelled: this.recordingCancelled, audioLen: data.audioData?.length });
          // Session ID check — discard stale messages from previous recordings
          if (data.sessionId !== undefined && data.sessionId !== this.recordingSessionId) {
            console.log('RECORDING_STOPPED: stale session', data.sessionId, '!== current', this.recordingSessionId, '— discarded');
            return;
          }
          // If recording was cancelled, discard the data
          if (this.recordingCancelled) {
            this.recordingCancelled = false;
            this.activeTrackId = null;
            this.callbacks.onSetIsRecording(false);
          } else {
            // Pass audio data directly (no race condition)
            this.handleAudioWorkletStop(data.audioData, data.anchoredFrame, data.firstFrame, data.stoppedFrame);
          }
        } else if (data.type === 'DEBUG') {
          console.log('AudioWorklet DEBUG:', data);
        }
      };

      // Connect to destination through silent gain node to keep worklet active
      // Without this, the worklet might not get process() calls
      const silentGain = audioContext.createGain();
      silentGain.gain.value = 0; // Silent
      this.audioWorkletNode.connect(silentGain);
      silentGain.connect(audioContext.destination);

      console.log('AudioWorklet recording initialized');
    } catch (err) {
      console.error('AudioWorklet init failed:', err);
      const errorMessage = err instanceof Error ? err.message : String(err);
      throw new Error(
        `Failed to initialize AudioWorklet recording: ${errorMessage}. ` +
        'Please ensure you are using Chrome 64+, Firefox 79+, Safari 14.1+, or Edge 79+.'
      );
    }
  }

  // Handle AudioWorklet recording stop (shared clock with playback)
  private async handleAudioWorkletStop(audioData: Float32Array | undefined, anchoredFrame: number, firstFrame: number, stoppedFrame: number): Promise<void> {
    const cleanup = () => {
      this.activeTrackId = null;
      this.callbacks.onSetIsRecording(false);
    };

    // Stopped during the count-in: there may be some head audio, but no take.
    const beforePunchIn = stoppedFrame <= anchoredFrame;
    if (beforePunchIn || !audioData || audioData.length === 0) {
      console.warn('[ENGINE] handleAudioWorkletStop: no take —', beforePunchIn ? 'stopped before the punch-in' : 'no data received');
      cleanup();
      this.scheduleStopPlayback();
      this.callbacks.onNoTake(beforePunchIn ? 'before-punch-in' : 'no-audio');
      return;
    }

    const trackId = this.activeTrackId;
    if (!trackId) {
      console.warn('[ENGINE] handleAudioWorkletStop: no trackId — cleaning up');
      cleanup();
      return;
    }

    const audioContext = this.config.audioContextRef?.current;
    if (!audioContext) {
      console.warn('[ENGINE] handleAudioWorkletStop: AudioContext not available — cleaning up');
      cleanup();
      return;
    }

    const sampleRate = audioContext.sampleRate;
    
    // NO trimming - keep all audio
    const finalAudioData = audioData;

    // Create AudioBuffer from Float32Array
    const totalLength = finalAudioData.length;
    const audioBuffer = audioContext.createBuffer(1, totalLength, sampleRate);
    audioBuffer.getChannelData(0).set(finalAudioData);
    
    const beatsPerSecond = (this.config.bpm || 120) / 60;
    const secondsPerBeat = 1 / beatsPerSecond;
    const secondsPerBar = secondsPerBeat * (this.config.timeSignature?.[0] || 4);
    // Read from the AudioContext at stop time to avoid stale values (Chrome returns 0-8 ms before
    // audio flows), steadied: Android browsers report it jumping once a second (outputLatency.ts).
    // Only the guess for a setup never calibrated uses it.
    const outputLatencyMs = Math.round(steadyOutputLatency(audioContext) * 1000);
    const baseLatencyMs = Math.round((audioContext.baseLatency || 0) * 1000);

    const profile = this.mic ? this.config.deviceLatencyCache?.[this.mic.setup.key] : undefined;
    const grown = this.mic ? (this.mic.extraMs() ?? Infinity) - this.takeExtraMs : 0;
    if (grown > 0) console.warn('RecordingEngine: the audio engine stood still during this take; what follows lands late by ms:', grown);
    const latency: TakeLatency = {
      setupKey: this.mic?.setup.key ?? '',
      setupName: this.mic?.setup.name ?? '',
      measured: !!profile,
      delayMs: setupDelay(profile, outputLatencyMs, baseLatencyMs),
      extraMs: this.config.extraLatencyMs || 0,
      stallMs: this.takeExtraMs,
    };
    const latencyCompMs = latency.delayMs + latency.extraMs + latency.stallMs;
    // The audio that was actually captured before the punch-in: shorter than
    // requested if the microphone had only just been opened.
    const headLength = Math.max(0, (anchoredFrame - firstFrame) / sampleRate);
    const startPos = clipStart(this.punchInUserTime, anchoredFrame, firstFrame, sampleRate, latencyCompMs);

    // Pre-calculate peaks
    let peaks: number[][] | undefined;
    try {
      peaks = await calculatePeaksAsync(audioBuffer);
    } catch (e) {
      console.warn('Failed to calculate peaks:', e);
    }

    // Convert to WAV
    const wavBlob = new Blob([audioBufferToWav(audioBuffer)], { type: 'audio/wav' });
    const finalAudioUrl = URL.createObjectURL(wavBlob);

    const ctxTimeNow = audioContext.currentTime;
    console.log('RECORDING_DELTA', {
      punchInUserTime: this.punchInUserTime,
      startPos,
      latencyCompMs,
      outputLatencyMs,
      baseLatencyMs,
      extraLatencyMs: this.config.extraLatencyMs,
      headLength,
      anchoredFrame,
      ctxTimeAtStop: ctxTimeNow,
      secondsPerBar,
      secondsPerBeat,
      setup: this.mic?.setup.name,
      hasCache: !!profile,
    });
    perfLogger.log(24, trackId, startPos);
    this.callbacks.onAddPhrase(trackId, {
      url: finalAudioUrl,
      audioBuffer: audioBuffer,
      peaks: peaks,
      startPosition: startPos,
      originalStartPosition: startPos,
      latency,
      headLength,
      anchoredFrame: anchoredFrame,
      originalAnchoredFrame: anchoredFrame,
      duration: audioBuffer.duration,
      createdAt: Date.now(),
      punchInUserTime: this.punchInUserTime,
    });

    perfLogger.log(25, this.recordingSessionId, 0);

    console.warn('[ENGINE] handleAudioWorkletStop finalizing — calling onSetIsRecording(false)');
    cleanup();
    this.scheduleStopPlayback();
  }

  async startRecording(trackId: string): Promise<void> {
    if (this.starting) return; // pressed again while the microphone is getting ready
    this.starting = true;
    try {
      // Step 1: Calculate punchInUserTime (User Time)
      const storeState = this.callbacks.getStoreState();
      let base = this.callbacks.getPlaybackBase();
      
      const beatsPerSecond = this.config.bpm / 60;
      const secondsPerBeat = 1 / beatsPerSecond;
      const secondsPerBar = secondsPerBeat * this.config.timeSignature[0];
      
      // From a stopped transport: the playhead. While playing, this is replaced below
      // by the position at the moment recording starts.
      let punchInUserTime = Math.max(0, storeState?.currentTime || 0);

      // Use storeTime for punchIn calculation
      // Increment session ID to invalidate any pending handleRecorderStop calls
      this.recordingSessionId++;
      const currentSessionId = this.recordingSessionId;
      perfLogger.log(18, trackId, currentSessionId);
      perfLogger.log(19, trackId, currentSessionId);

      // Ensure stream exists (will call initStream to initialize AudioWorklet)
      // A device may have changed without the browser saying so: check every time.
      if (this.opening) this.callbacks.onPreparing(true);
      await this.opening?.catch(() => undefined); // tried again below
      if (!(await this.micIsCurrent())) {
        this.callbacks.onPreparing(true);
        await this.initStream();
        perfLogger.log(20, this.recordingSessionId, 0);
      } else {
        this.cancelStopTimer();
      }

      const preRollMode = this.config.preRollMode;
      perfLogger.log(21, preRollMode, punchInUserTime);

      // Set activeTrackId early so stop handlers can reference it
      this.activeTrackId = trackId;

      // Named constants from config (Advanced / Dangerous Settings)
      const startLead = Math.max(50, this.config.startupDelayMs || 150) / 1000;
      const bufferSafety = (this.config.bufferSafetyMs || 100) / 1000;

      // For "none" + not playing: prime the buffer (wait for rolling buffer to accumulate head audio)
      if (!base && preRollMode === 'none') {
        // Only for what is missing. (Past: always the full time.)
        const missing = this.headLength * 1000 + bufferSafety * 1000 - (Date.now() - this.bufferSince);
        if (missing > 0) await new Promise(resolve => setTimeout(resolve, missing));
      }

      // Play or Stop may have been pressed while waiting: look again, and not once more
      // before everything has started.
      base = this.callbacks.getPlaybackBase();
      punchInUserTime = Math.max(0, this.callbacks.getStoreState()?.currentTime || 0);
      // While playing there is no count-in.
      const effectivePreRollMode = base ? 'none' : preRollMode;

      // Calculate record start time (for seeking to pre-roll start)
      const recordStartUserTime = effectivePreRollMode !== 'none' ? punchInUserTime - secondsPerBar : punchInUserTime;

      // Seek to pre-roll start (allow negative user time for pre-roll)
      // Only seek if we are NOT already playing (to avoid interrupting playback)
      if (!base) {
        this.callbacks.onSeekTo(recordStartUserTime, true);
      }

      this.recordingCancelled = false;

      const audioContext = this.config.audioContextRef?.current;
      if (!audioContext) throw new Error('AudioContext not initialized');

      if (!this.audioWorkletNode) {
        throw new Error('AudioWorklet not initialized. This should not happen.');
      }

      // One start time for tracks, metronome and recorder (see audio/time/timeline.ts).
      let startAt = 0;
      let punchInCtxTime: number;
      if (base) {
        // NOT the store's currentTime: that is up to 100 ms old and shows what is
        // heard, not what is being rendered.
        const punchIn = punchInWhilePlaying(base, audioContext.currentTime);
        punchInUserTime = punchIn.position;
        punchInCtxTime = punchIn.ctxTime;
      } else {
        startAt = audioContext.currentTime + startLead;
        punchInCtxTime = startAt + (punchInUserTime - recordStartUserTime);
      }
      this.punchInUserTime = punchInUserTime;
      this.takeExtraMs = this.mic?.extraMs() ?? 0;

      this.audioWorkletNode.port.postMessage({
        type: 'START_RECORDING',
        recordingStartFrame: Math.round(punchInCtxTime * audioContext.sampleRate),
        headLength: this.headLength,
        sessionId: currentSessionId,
      });

      if (!base) this.callbacks.onStartPlayback(startAt);
      this.callbacks.onSetIsPlaying(true);
      this.callbacks.onSetIsRecording(true);
      
    } catch (err) {
      console.error("Error accessing microphone:", err);
      alert("Could not access microphone.");
      this.callbacks.onSetIsRecording(false);
      perfLogger.log(25, this.recordingSessionId, 0);
    } finally {
      this.starting = false;
      this.callbacks.onPreparing(false);
    }
  }

  stopRecording(): void {
    console.log('stopRecording: called', new Error().stack);
    
    if (!this.audioWorkletNode) {
      console.warn('stopRecording: AudioWorklet not initialized');
      return;
    }
    
    // AudioWorklet: send STOP_RECORDING message
    console.log('AudioWorklet: posting STOP_RECORDING message');
    this.audioWorkletNode.port.postMessage({ type: 'STOP_RECORDING' });
  }

  cancelRecording(): void {
    console.log('cancelRecording: called', new Error().stack);
    this.recordingCancelled = true;
    
    if (this.audioWorkletNode) {
      // AudioWorklet: send STOP_RECORDING message to discard data
      this.audioWorkletNode.port.postMessage({ type: 'STOP_RECORDING' });
    }
    this.callbacks.onSetIsRecording(false);
  }

  cleanup(): void {
    this.cancelStopTimer();
    this.disposed = true;
    this.closeMic();
    this.activeTrackId = null;
  }
}