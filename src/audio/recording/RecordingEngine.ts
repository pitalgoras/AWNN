 /**
  * RecordingEngine - Encapsulates all recording logic
  * Extracted from useAudioEngine.ts for modularity
  * 
  * REQUIREMENT: AudioWorklet is mandatory for this app to work correctly.
  * No fallback to MediaRecorder is provided.
  */
import { audioBufferToWav } from '../processing/audioBufferToWav';
import { calculatePeaksAsync } from '../processing/audioUtils';
import { clipStart, punchInWhilePlaying, type TimelineBase } from '../time/timeline';
import { perfLogger } from '../../utils/PerformanceLogger';
import type { DeviceLatencyProfile } from '../../store/useStore';
import { currentSetup, openMicrophone, type AudioSetup } from '../../../packages/audio-latency/src/setup';
import { latencyCompensation } from './latencyComp';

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
  /** Recording ended without a clip. */
  onNoTake: (reason: 'before-punch-in' | 'no-audio') => void;
}

export class RecordingEngine {
  private config: RecordingConfig;
  private callbacks: RecordingCallbacks;

  // Recording state
  private continuousMicStream: MediaStream | null = null;
  private opening: Promise<void> | null = null;
  private setup: AudioSetup | null = null; // what the open stream records with
  private recordingCancelled = false;
  private activeTrackId: string | null = null;
  private punchInUserTime = 0; // User Time where user pressed Record (for clip startPos)
  private recordingSessionId = 0;

  // Idle timer: releases mic resources after 15s of inactivity
  private stopTimer: ReturnType<typeof setTimeout> | null = null;

  // Rolling buffer head length from config (defaults to 1s)
  private get headLength(): number {
    return this.config.headLength ?? 0.5;
  }

  // AudioWorklet recording (shared clock with playback)
  private audioWorkletNode: AudioWorkletNode | null = null;
  private mediaStreamSource: MediaStreamAudioSourceNode | null = null;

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
          hasStream: !!this.continuousMicStream,
        }),
        start: (trackId: string) => this.startRecording(trackId),
        stop: () => this.stopRecording(),
        cancel: () => this.cancelRecording(),
        getConfig: () => this.config,
      };
      console.warn('RecordingEngine: Debug API available at window.__recordingDebug');
    }
  }

  private async openMic(): Promise<void> {
    const { stream, setup } = await openMicrophone({
      processing: !this.config.rawRecordingMode,
      sampleRate: this.config.audioContextRef?.current?.sampleRate,
    });
    this.continuousMicStream = stream;
    this.setup = setup;
    console.log('RecordingEngine mic:', setup.name, stream.getAudioTracks()[0]?.getSettings());
  }

  /** The open microphone still works and is still the one the setup would use. */
  private async micIsCurrent(): Promise<boolean> {
    const track = this.continuousMicStream?.getAudioTracks()[0];
    if (!track || track.readyState === 'ended' || !this.audioWorkletNode) return false;
    const now = await currentSetup(!this.config.rawRecordingMode);
    return !now || now.key === this.setup?.key;
  }

  async initializeForPlayback(): Promise<void> {
    this.cancelStopTimer();
    if (this.opening) return this.opening;
    if (this.continuousMicStream) return;
    await this.initStream();
  }

  stopForPlayback(): void {
    this.cancelStopTimer();
    if (!this.continuousMicStream) return;

    if (this.audioWorkletNode) {
      this.audioWorkletNode.port.close();
      this.audioWorkletNode.disconnect();
      this.audioWorkletNode = null;
    }
    if (this.mediaStreamSource) {
      this.mediaStreamSource.disconnect();
      this.mediaStreamSource = null;
    }

    if (this.continuousMicStream) {
      this.continuousMicStream.getTracks().forEach(t => t.stop());
      this.continuousMicStream = null;
    }
  }

  scheduleStopPlayback(delay = 15000): void {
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

  /** Opens the microphone afresh. Only one opening at a time: Play and Record may both ask. */
  async initStream(): Promise<void> {
    this.cancelStopTimer();
    this.opening ??= (async () => {
      this.stopForPlayback();
      await this.openMic();
      await this.initAudioWorklet();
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

      // Create MediaStreamAudioSourceNode to connect mic to AudioContext
      this.mediaStreamSource = audioContext.createMediaStreamSource(this.continuousMicStream!);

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

      // Connect mic source to AudioWorklet
      this.mediaStreamSource.connect(this.audioWorkletNode);
      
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
    // Read directly from AudioContext at stop time to avoid stale values
    // (Chrome returns 0-8ms for outputLatency before audio flows, then updates to ~46ms)
    const outputLatencyMs = Math.round((audioContext.outputLatency || 0) * 1000);
    const baseLatencyMs = Math.round((audioContext.baseLatency || 0) * 1000);

    const profile = this.setup ? this.config.deviceLatencyCache?.[this.setup.key] : undefined;
    const latencyCompMs = latencyCompensation(profile, outputLatencyMs, baseLatencyMs, this.config.extraLatencyMs || 0);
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
      setup: this.setup?.name,
      hasCache: !!profile,
    });
    perfLogger.log(24, trackId, startPos);
    this.callbacks.onAddPhrase(trackId, {
      url: finalAudioUrl,
      audioBuffer: audioBuffer,
      peaks: peaks,
      startPosition: startPos,
      originalStartPosition: startPos,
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
    try {
      // Step 1: Calculate punchInUserTime (User Time)
      const storeState = this.callbacks.getStoreState();
      const isCurrentlyPlaying = this.config.isPlaying;
      
      const beatsPerSecond = this.config.bpm / 60;
      const secondsPerBeat = 1 / beatsPerSecond;
      const secondsPerBar = secondsPerBeat * this.config.timeSignature[0];
      
      // From a stopped transport: the playhead. While playing, this is replaced below
      // by the position at the moment recording starts.
      let punchInUserTime = Math.max(0, storeState?.currentTime || 0);

      const currentTime = punchInUserTime; // For compatibility with rest of function

      // Use storeTime for punchIn calculation
      // Increment session ID to invalidate any pending handleRecorderStop calls
      this.recordingSessionId++;
      const currentSessionId = this.recordingSessionId;
      perfLogger.log(18, trackId, currentSessionId);
      perfLogger.log(19, trackId, currentSessionId);

      // Ensure stream exists (will call initStream to initialize AudioWorklet)
      // A device may have changed without the browser saying so: check every time.
      await this.opening;
      if (!(await this.micIsCurrent())) {
        await this.initStream();
        perfLogger.log(20, this.recordingSessionId, 0);
      } else {
        this.cancelStopTimer();
      }

      const preRollMode = this.config.preRollMode;
      perfLogger.log(21, preRollMode, currentTime);

      // If already playing, force no count-in regardless of preRollMode setting
      const effectivePreRollMode = isCurrentlyPlaying ? 'none' : preRollMode;

      if (currentTime < 0) {
        alert("Cannot start recording during the pre-roll (before Bar 1).");
        return;
      }

      // Set activeTrackId early so stop handlers can reference it
      this.activeTrackId = trackId;

      // Named constants from config (Advanced / Dangerous Settings)
      const startLead = Math.max(50, this.config.startupDelayMs || 150) / 1000;
      const bufferSafety = (this.config.bufferSafetyMs || 100) / 1000;

      // For "none" + not playing: prime the buffer (wait for rolling buffer to accumulate head audio)
      if (!isCurrentlyPlaying && effectivePreRollMode === 'none') {
        const waitTime = this.headLength * 1000 + bufferSafety * 1000;
        await new Promise(resolve => setTimeout(resolve, waitTime));
      }

      // Calculate record start time (for seeking to pre-roll start)
      const recordStartUserTime = effectivePreRollMode !== 'none' ? punchInUserTime - secondsPerBar : punchInUserTime;

      // Seek to pre-roll start (allow negative user time for pre-roll)
      // Only seek if we are NOT already playing (to avoid interrupting playback)
      const base = isCurrentlyPlaying ? this.callbacks.getPlaybackBase() : null;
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
    if (this.audioWorkletNode) {
      this.audioWorkletNode.port.close();
      this.audioWorkletNode.disconnect();
      this.audioWorkletNode = null;
    }
    if (this.mediaStreamSource) {
      this.mediaStreamSource.disconnect();
      this.mediaStreamSource = null;
    }

    if (this.continuousMicStream) {
      this.continuousMicStream.getTracks().forEach(t => t.stop());
      this.continuousMicStream = null;
    }

    this.activeTrackId = null;
  }
}