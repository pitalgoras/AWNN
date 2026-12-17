import { lastTakeToPlace, placeWithDelay, type TakeLatency } from '../audio/recording/latencyComp';
import { create } from 'zustand';
import { persist, subscribeWithSelector } from 'zustand/middleware';
import { mutative } from 'zustand-mutative';
import localforage from 'localforage';
import { audioBufferToWav } from '../audio/processing/audioBufferToWav';
import type { VoiceTag } from '../lib/utils';
import { buildTagColorMap, collapseEmptyVoicings, moveVoicingsToWords } from '../lib/lyricsCore';

export interface Phrase {
  id: string;
  url: string;
  /** Only set for imported files (original File). Recorded phrases do not store blob — regenerated on export from audioBuffer. */
  blob?: Blob;
  /** Raw interleaved PCM data for IndexedDB persistence. Stored as ArrayBuffer natively (no base64 overhead). */
  audioData?: { channels: number; sampleRate: number; length: number; buffer: ArrayBuffer };
  audioBuffer?: AudioBuffer;
  peaks?: number[][]; // Pre-calculated peaks for WaveSurfer
  startPosition: number;
  originalStartPosition?: number;
  /** Recorded takes only: the delay it was placed with. */
  latency?: TakeLatency;
  headLength: number; // Head length used when this clip was recorded
  anchoredFrame?: number; // Frame offset from UserTime 0 (ground truth)
  originalAnchoredFrame?: number; // Original anchor for Reset/Undo
  duration: number;
  startCue?: number;
  endCue?: number;
  createdAt: number;
  name?: string;
}

export interface EnvelopeNode {
  id: string;
  time: number;
  value: number; // 0 to 1
}

export interface Track {
  id: string;
  name: string;
  color: string;
  isMuted: boolean;
  isSolo: boolean;
  volume: number;
  pan: number;
  offset: number; // Latency compensation / manual nudge in seconds
  anchoredFrame?: number; // Frame offset from UserTime 0 (for stable sync)
  isInstrument?: boolean; // Instrument track — excluded from voice composites
  shortLabel?: string; // Custom short label (overrides name-based auto-derivation)
  phrases: Phrase[];
  envelope: EnvelopeNode[];
}

export interface Cue {
  id: string;
  time: number;
  label: string;
}

interface ProjectData {
  tracks: Track[];
  cues: Cue[];
  bpm: number;
  timeSignature: [number, number];
  globalLatencyMs: number;
}

const LYRICS_HISTORY_LIMIT = 100;

export interface VoicingSegment {
  id: string;
  startChar: number;
  endChar: number;
  colorId: string;
}

export interface DeviceLatencyProfile {
  deviceFingerprint: string; // AudioSetup key (past: microphone ID + reported latency; those entries no longer match)
  label?: string;
  totalRoundtripMs: number;
  captureOutputLatencyMs: number;
  captureBaseLatencyMs: number;
  extraLatencyMs: number;
  lastCalibrated: number;
  calibrationMethod: 'visual' | 'auto' | 'manual' | 'clap';
}

export type TagPreviewMode = 'hidden' | 'chip' | 'full';

interface AppState {
  appMode: 'mixer' | 'lyrics';
  lyricsText: string;
  lyricsSegments: VoicingSegment[];
  lyricsViewMode: 'fixed' | 'scaled';
  activeTagId: string;
  tagPreviewMode: TagPreviewMode;
  /**
   * A voice (or ERASER) chosen in the palette and waiting to be placed: the
   * next tap on the text applies it there, or typing inserts it at the cursor.
   * One use, then null. (Past: Spree mode, toggled by a long-press.)
   */
  pendingVoice: string | null;
  /** Lyrics undo/redo stacks (session only, not persisted). */
  lyricsUndo: string[];
  lyricsRedo: string[];
  customTags: VoiceTag[];
  comboTagSeparator: '&' | '+';
  sectionTags: string[];
  
  // Configurable button sizes (CSS pixels, editable in Advanced Settings)
  smallBtnSize: number;
  mediumBtnSize: number;
  largeBtnSize: number;
  
  tracks: Track[];
  cues: Cue[];
  bpm: number;
  timeSignature: [number, number]; // e.g. [4, 4]
  isPlaying: boolean;
  isRecording: boolean;
  currentTime: number;
  duration: number;
  zoom: number;
  globalLatencyMs: number;
  extraLatencyMs: number;
  selectedTrackId: string | null;
  selectedPhraseId: string | null;
  syncLoop: { start: number, end: number } | null;
  moveLocked: boolean;
  envelopeLocked: boolean;
  rawRecordingMode: boolean;
  headLength: number; // Rolling buffer head length in seconds (0-1)
  sampleRate: number; // AudioContext sample rate for anchor calculations
  outputLatencyMs: number; // AudioContext.outputLatency * 1000 (browser-reported output delay)
  baseLatencyMs: number; // AudioContext.baseLatency * 1000 (render quantum buffer delay)
  deviceLatencyCache: Record<string, DeviceLatencyProfile>; // AudioSetup key → calibration
  startupDelayMs: number; // Estimated ms between onSetIsPlaying and actual playback start (dangerous)
  bufferSafetyMs: number; // Extra ms wait before START_RECORDING to ensure buffer is populated (dangerous)
  metronomeEnabled: boolean; // Master metronome toggle (default true)
  barLinesEnabled: 'none' | 'bars-beats' | 'bars-only'; // Show vertical bar/beat lines (default bars-beats)
  metronomeTrackVisible: boolean; // Show metronome waveform strip (default true)
  preRollMode: 'always' | 'recording' | 'none';
  waveformQuality: 'low' | 'medium' | 'high';
  isReady: boolean;
  /** Short message after a recording that left no clip. */
  recordingNotice: string | null;
  /** A take was recorded with a setup whose delay was never measured: its name. */
  uncalibratedNotice: string | null;
  /** After calibrating: the last take would now be placed elsewhere. */
  takeToPlace: { trackId: string; phraseId: string; delayMs: number } | null;
  /** Record was pressed and the microphone is not ready yet. */
  micPreparing: boolean;
  deviceChangeNotif: { setupKey: string; name: string; timestamp: number } | null;

  // Responsive Layout State
  trackHeight: number;
  metronomeHeight: number;
  sidebarWidth: number;
  toolbarProposal: 1 | 2 | 3;
  toolbarVisibleLabels: boolean;
  
  // Actions
  addTrack: (track: Omit<Track, 'id'>) => void;
  updateTrack: (id: string, updates: Partial<Track>) => void;
  removeTrack: (id: string) => void;
  
  addPhrase: (trackId: string, phrase: Omit<Phrase, 'id'>) => void;
  updatePhrase: (trackId: string, phraseId: string, updates: Partial<Phrase>) => void;
  updatePhrasePosition: (trackId: string, phraseId: string, position: number) => void;
  shiftAllPhrases: (amount: number, exceptPhraseId?: string) => void;
  removePhrase: (trackId: string, phraseId: string) => void;
  
  addCue: (cue: Omit<Cue, 'id'>) => void;
  updateCue: (id: string, updates: Partial<Cue>) => void;
  removeCue: (id: string) => void;
  
  addEnvelopeNode: (trackId: string, node: Partial<EnvelopeNode> & { time: number, value: number }) => void;
  updateEnvelopeNode: (trackId: string, nodeId: string, updates: Partial<EnvelopeNode>) => void;
  removeEnvelopeNode: (trackId: string, nodeId: string) => void;
  
  setBpm: (bpm: number) => void;
  setTimeSignature: (sig: [number, number]) => void;
  setIsPlaying: (isPlaying: boolean) => void;
  setIsRecording: (isRecording: boolean) => void;
  setCurrentTime: (time: number) => void;
  setDuration: (duration: number) => void;
  setZoom: (zoom: number) => void;
  setGlobalLatencyMs: (ms: number) => void;
  setExtraLatencyMs: (ms: number) => void;
  setSelectedTrackId: (id: string | null) => void;
  setSelectedPhraseId: (id: string | null) => void;
  setSyncLoop: (loop: { start: number, end: number } | null) => void;
  setMoveLocked: (locked: boolean) => void;
  setEnvelopeLocked: (locked: boolean) => void;
  setRawRecordingMode: (mode: boolean) => void;
  setHeadLength: (length: number) => void;
  setStartupDelayMs: (ms: number) => void;
  setBufferSafetyMs: (ms: number) => void;
  setMetronomeEnabled: (v: boolean) => void;
  setBarLinesEnabled: (v: 'none' | 'bars-beats' | 'bars-only') => void;
  cycleBarLines: () => void;
  setMetronomeTrackVisible: (v: boolean) => void;
  setPreRollMode: (mode: 'always' | 'recording' | 'none') => void;
  setWaveformQuality: (quality: 'low' | 'medium' | 'high') => void;
  setIsReady: (isReady: boolean) => void;
  setRecordingNotice: (notice: string | null) => void;
  setUncalibratedNotice: (setupName: string | null) => void;
  /** Puts the take where it was sung, by the delay just measured; or leaves it. */
  answerTakeToPlace: (place: boolean) => void;
  setMicPreparing: (preparing: boolean) => void;
  setDeviceChangeNotif: (notif: { setupKey: string; name: string; timestamp: number } | null) => void;
  setResponsiveLayout: (layout: { trackHeight: number, metronomeHeight: number, sidebarWidth: number }) => void;
  setSampleRate: (rate: number) => void;
  setAudioContextLatency: (outputLatencyMs: number, baseLatencyMs: number) => void;
  refreshAudioLatency: () => void;
  getDeviceLatency: (fingerprint: string) => DeviceLatencyProfile | undefined;
  setDeviceLatency: (profile: DeviceLatencyProfile) => void;
  clearDeviceLatency: (fingerprint: string) => void;
  setToolbarProposal: (proposal: 1 | 2 | 3) => void;
  setToolbarVisibleLabels: (visible: boolean) => void;
  reorderTracks: (startIndex: number, endIndex: number) => void;
  resetSettings: () => void;
  
  setSmallBtnSize: (size: number) => void;
  setMediumBtnSize: (size: number) => void;
  setLargeBtnSize: (size: number) => void;
  
  setAppMode: (mode: 'mixer' | 'lyrics') => void;
  /** `caret`: pass while the user is typing, so a tag on that line is not moved yet. */
  setLyricsText: (text: string, caret?: number) => void;
  setLyricsSegments: (segments: VoicingSegment[]) => void;
  setLyricsViewMode: (mode: 'fixed' | 'scaled') => void;
  setActiveTagId: (tagId: string) => void;
  setTagPreviewMode: (mode: TagPreviewMode) => void;
  setPendingVoice: (voice: string | null) => void;
  undoLyrics: () => void;
  redoLyrics: () => void;
  addCustomTag: (tag: VoiceTag) => void;
  markCustomTagUsed: (id: string) => void;
  setComboTagSeparator: (separator: '&' | '+') => void;
  setSectionTags: (tags: string[]) => void;

  getMultitrackTime: () => number;
  setMultitrackTimeGetter: (getter: () => number) => void;
  seekTo?: (time: number) => void;
  setSeekTo: (fn: (time: number) => void) => void;

  longPressX: number | null;
  longPressY: number | null;
  longPressTrackRect: { top: number; bottom: number; left: number; right: number; height: number; width: number } | null;
  setLongPressPosition: (x: number | null, y: number | null, trackRect?: { top: number; bottom: number; left: number; right: number; height: number; width: number } | null) => void;

  saveProject: () => Promise<void>;
  loadProject: () => Promise<void>;
  newSong: () => void;
  markSongSaved: () => void;
  songDirty: boolean;
  songName: string | null;
  setSongName: (name: string | null) => void;
}

const defaultTracks = () => [
  { id: 'metronome', name: 'Metronome', color: '#718096', isMuted: false, isSolo: false, volume: 1, pan: 0, offset: 0, phrases: [], envelope: [] },
  { id: '1', name: 'Instruments', color: '#4a5568', isMuted: false, isSolo: false, volume: 1, pan: 0, offset: 0, isInstrument: true, phrases: [], envelope: [] },
  { id: '2', name: 'Sopranos', color: '#F6E05E', isMuted: false, isSolo: false, volume: 1, pan: 0, offset: 0, phrases: [], envelope: [] },
  { id: '3', name: 'Altos', color: '#F56565', isMuted: false, isSolo: false, volume: 1, pan: 0, offset: 0, phrases: [], envelope: [] },
  { id: '4', name: 'Tenors', color: '#48BB78', isMuted: false, isSolo: false, volume: 1, pan: 0, offset: 0, phrases: [], envelope: [] },
  { id: '5', name: 'Basses', color: '#4299E1', isMuted: false, isSolo: false, volume: 1, pan: 0, offset: 0, phrases: [], envelope: [] },
];

const defaultSettings = {
  bpm: 120,
  timeSignature: [4, 4] as [number, number],
  zoom: 10,
  globalLatencyMs: 0,
  extraLatencyMs: 0,
  moveLocked: true,
  envelopeLocked: true,
  rawRecordingMode: true,
  headLength: 0.5, // Default 500ms rolling buffer head
  startupDelayMs: 150, // Default 150ms estimated startup latency (dangerous setting)
  bufferSafetyMs: 100, // Default 100ms buffer safety margin (dangerous setting)
  metronomeEnabled: true,
  barLinesEnabled: 'bars-beats' as const,
  metronomeTrackVisible: true,
  preRollMode: 'always' as const,
  waveformQuality: 'low' as const,
  isReady: false,
  trackHeight: 80,
  metronomeHeight: 60,
  sidebarWidth: 300,
  toolbarProposal: 1 as const,
  toolbarVisibleLabels: true,
  appMode: 'mixer' as const,
  lyricsText: '',
  lyricsSegments: [] as VoicingSegment[],
  lyricsViewMode: 'fixed' as const,
  activeTagId: '[ALL]',
  tagPreviewMode: 'chip' as const,
  pendingVoice: null as string | null,
  lyricsUndo: [] as string[],
  lyricsRedo: [] as string[],
  customTags: [],
  comboTagSeparator: '+' as const,
  sectionTags: ['Intro', 'Verse', 'Chorus', 'Bridge', 'Outro'],
  sampleRate: 44100, // Default; updated when AudioContext is created
  outputLatencyMs: 0,
  baseLatencyMs: 0,
  deviceLatencyCache: {},
  recordingNotice: null,
  uncalibratedNotice: null,
  takeToPlace: null,
  micPreparing: false,
  deviceChangeNotif: null,
  // Configurable button sizes (CSS pixels)
  smallBtnSize: 36,
  mediumBtnSize: 44,
  largeBtnSize: 52,
};

// Subset of defaultSettings excluding runtime-only values (sampleRate, latency, isReady, etc.)
// Used by resetSettings so it doesn't clobber AudioContext-calibrated state.
const userDefaultSettings = {
  bpm: 120,
  timeSignature: [4, 4] as [number, number],
  zoom: 10,
  globalLatencyMs: 0,
  extraLatencyMs: 0,
  moveLocked: true,
  envelopeLocked: true,
  rawRecordingMode: true,
  headLength: 0.5,
  startupDelayMs: 150,
  bufferSafetyMs: 100,
  metronomeEnabled: true,
  barLinesEnabled: 'bars-beats' as const,
  metronomeTrackVisible: true,
  preRollMode: 'always' as const,
  waveformQuality: 'low' as const,
  trackHeight: 80,
  metronomeHeight: 60,
  sidebarWidth: 300,
  toolbarProposal: 1 as const,
  toolbarVisibleLabels: true,
  appMode: 'mixer' as const,
  lyricsText: '',
  lyricsSegments: [] as VoicingSegment[],
  lyricsViewMode: 'fixed' as const,
  activeTagId: '[ALL]',
  tagPreviewMode: 'chip' as const,
  pendingVoice: null as string | null,
  lyricsUndo: [] as string[],
  lyricsRedo: [] as string[],
  customTags: [],
  comboTagSeparator: '+' as const,
  sectionTags: ['Intro', 'Verse', 'Chorus', 'Bridge', 'Outro'],
  smallBtnSize: 36,
  mediumBtnSize: 44,
  largeBtnSize: 52,
};

// Guards the subscriber below: writes that shouldn't dirty the song
// (markSongSaved, newSong reset) temporarily suppress it.
let suppressDirty = false;

export const useStore = create<AppState>()(
  subscribeWithSelector(
    persist(
      mutative(
        (set, get) => ({
        tracks: defaultTracks(),
        cues: [],
        ...defaultSettings,
        isPlaying: false,
        isRecording: false,
        songDirty: false,
        songName: null,
        currentTime: 0,
        duration: 0,
        selectedTrackId: null,
        selectedPhraseId: null,
        syncLoop: null,
        longPressX: null,
        longPressY: null,
        longPressTrackRect: null,

        setAppMode: (mode) => set({ appMode: mode }),
        // Enforce: a voicing never changes without at least one word (last voicing wins).
        // Every change is recorded for undo (one step per call; typing is one step per editing session).
        setLyricsText: (text, caret) => set((state) => {
          const map = buildTagColorMap(state.customTags);
          const collapsed = collapseEmptyVoicings(text, map);
          // Collapsing removes text: keep the caret at the same distance from the end.
          const c = caret === undefined ? undefined : Math.max(0, caret + collapsed.length - text.length);
          const next = moveVoicingsToWords(collapsed, map, c);
          if (next === state.lyricsText) return;
          state.lyricsUndo.push(state.lyricsText);
          if (state.lyricsUndo.length > LYRICS_HISTORY_LIMIT) state.lyricsUndo.shift();
          state.lyricsRedo = [];
          state.lyricsText = next;
        }),
        undoLyrics: () => set((state) => {
          const prev = state.lyricsUndo.pop();
          if (prev === undefined) return;
          state.lyricsRedo.push(state.lyricsText);
          state.lyricsText = prev;
        }),
        redoLyrics: () => set((state) => {
          const next = state.lyricsRedo.pop();
          if (next === undefined) return;
          state.lyricsUndo.push(state.lyricsText);
          state.lyricsText = next;
        }),
        setLyricsSegments: (segments) => set({ lyricsSegments: segments }),
        setLyricsViewMode: (mode) => set({ lyricsViewMode: mode }),
        setActiveTagId: (tagId) => set({ activeTagId: tagId }),
        setTagPreviewMode: (tagPreviewMode) => set({ tagPreviewMode }),
        setPendingVoice: (voice) => set({ pendingVoice: voice }),
        addCustomTag: (tag) => set((state) => {
          const voiceTracks = state.tracks.filter(t => t.id !== 'metronome' && !t.isInstrument);
          const maxCustom = 4 + Math.max(0, (voiceTracks.length - 4) * 2);
          if (state.customTags.length >= maxCustom) {
            const replaceIdx = state.customTags.findIndex(t => !t.usedInSession);
            const idx = replaceIdx >= 0 ? replaceIdx : 0;
            state.customTags[idx] = { ...tag, usedInSession: false };
          } else {
            state.customTags.push({ ...tag, usedInSession: false });
          }
        }),
        markCustomTagUsed: (id) => set((state) => {
          const tag = state.customTags.find(t => t.id === id);
          if (tag) tag.usedInSession = true;
        }),
        setComboTagSeparator: (separator) => set((state) => {
          const old = state.comboTagSeparator;
          if (old === separator) return;
          state.comboTagSeparator = separator;
          state.lyricsText = state.lyricsText
            .replace(new RegExp(`\\[S\\${old}A\\]`, 'g'), `[S${separator}A]`)
            .replace(new RegExp(`\\[T\\${old}B\\]`, 'g'), `[T${separator}B]`);
        }),
        setSectionTags: (tags) => set({ sectionTags: tags }),

        setMoveLocked: (locked) => set({ moveLocked: locked }),
        setEnvelopeLocked: (locked) => set({ envelopeLocked: locked }),
        setRawRecordingMode: (mode) => set({ rawRecordingMode: mode }),
        setHeadLength: (length) => set({ headLength: Math.max(0, Math.min(1, length)) }),
        setStartupDelayMs: (ms) => set({ startupDelayMs: Math.max(0, Math.min(1000, ms)) }),
        setBufferSafetyMs: (ms) => set({ bufferSafetyMs: Math.max(0, Math.min(500, ms)) }),
        setMetronomeEnabled: (v) => set((state) => {
          state.metronomeEnabled = v;
          if (v) {
            state.barLinesEnabled = 'bars-beats';
            state.metronomeTrackVisible = true;
          } else {
            state.barLinesEnabled = 'none';
            state.metronomeTrackVisible = false;
          }
        }),
        setBarLinesEnabled: (v) => set({ barLinesEnabled: v }),
        cycleBarLines: () => set((state) => {
          const order = ['none', 'bars-beats', 'bars-only'] as const;
          const idx = order.indexOf(state.barLinesEnabled);
          state.barLinesEnabled = order[(idx + 1) % 3];
        }),
        setMetronomeTrackVisible: (v) => set({ metronomeTrackVisible: v }),
        setSampleRate: (rate) => set({ sampleRate: rate }),
        setAudioContextLatency: (outputLatencyMs, baseLatencyMs) => set({ outputLatencyMs, baseLatencyMs }),
        refreshAudioLatency: () => {
          const ctx = (window as any).__audioContext || (window as any).__metronomeDebug?.node?.context;
          if (ctx) {
            set({
              outputLatencyMs: Math.round((ctx.outputLatency || 0) * 1000),
              baseLatencyMs: Math.round((ctx.baseLatency || 0) * 1000),
            });
          }
        },
        getDeviceLatency: (fingerprint) => get().deviceLatencyCache[fingerprint],
        setDeviceLatency: (profile) => set((state) => {
          state.deviceLatencyCache[profile.deviceFingerprint] = profile;
          state.uncalibratedNotice = null;
          const last = lastTakeToPlace(state.tracks, profile.deviceFingerprint, profile.totalRoundtripMs, state.extraLatencyMs);
          state.takeToPlace = last && { ...last, delayMs: profile.totalRoundtripMs };
        }),
        clearDeviceLatency: (fingerprint) => set((state) => {
          delete state.deviceLatencyCache[fingerprint];
        }),
        setPreRollMode: (mode) => set({ preRollMode: mode }),
        setWaveformQuality: (quality) => set({ waveformQuality: quality }),
        setIsReady: (isReady) => set({ isReady }),
        setRecordingNotice: (notice) => set({ recordingNotice: notice }),
        setUncalibratedNotice: (setupName) => set({ uncalibratedNotice: setupName }),
        answerTakeToPlace: (place) => {
          const { takeToPlace, extraLatencyMs, tracks } = get();
          const take = takeToPlace && tracks.find(t => t.id === takeToPlace.trackId)?.phrases.find(p => p.id === takeToPlace.phraseId);
          const position = take ? placeWithDelay(take, takeToPlace.delayMs, extraLatencyMs) : null;
          set({ takeToPlace: null });
          if (!place || !takeToPlace || position === null) return;
          // Its original position first, so that the anchor and Reset follow the new one.
          set((state) => {
            const p = state.tracks.find(t => t.id === takeToPlace.trackId)?.phrases.find(x => x.id === takeToPlace.phraseId);
            if (!p?.latency) return;
            p.originalStartPosition = position;
            p.latency = { ...p.latency, measured: true, delayMs: takeToPlace.delayMs, extraMs: extraLatencyMs };
          });
          get().updatePhrasePosition(takeToPlace.trackId, takeToPlace.phraseId, position);
        },
        setMicPreparing: (preparing) => set({ micPreparing: preparing }),
        setDeviceChangeNotif: (notif) => set({ deviceChangeNotif: notif }),
        setResponsiveLayout: (layout) => set(layout),
        setToolbarProposal: (toolbarProposal) => set({ toolbarProposal }),
        setToolbarVisibleLabels: (toolbarVisibleLabels) => set({ toolbarVisibleLabels }),
        reorderTracks: (startIndex, endIndex) => set((state) => {
          const [removed] = state.tracks.splice(startIndex, 1);
          state.tracks.splice(endIndex, 0, removed);
        }),
        resetSettings: () => set({ ...userDefaultSettings }),
        
        addTrack: (track) => set((state) => {
          state.tracks.push({ ...track, id: Math.random().toString(36).substr(2, 9) });
        }),
        updateTrack: (id, updates) => set((state) => {
          const track = state.tracks.find(t => t.id === id);
          if (track) Object.assign(track, updates);
        }),
        removeTrack: (id) => set((state) => {
          const track = state.tracks.find(t => t.id === id);
          if (track) {
            track.phrases.forEach(p => {
              if (p.url?.startsWith('blob:')) URL.revokeObjectURL(p.url);
            });
          }
          state.tracks = state.tracks.filter(t => t.id !== id);
        }),
        
        addPhrase: (trackId, phrase) => set((state) => {
          const track = state.tracks.find(t => t.id === trackId);
          if (track) {
            const takeNumber = track.phrases.length + 1;
            const newPhrase = { 
              ...phrase, 
              id: Math.random().toString(36).substr(2, 9),
              name: `Take ${takeNumber}`
            };
            track.phrases.push(newPhrase);
            // FIXED: Update track.anchoredFrame so multitrack can use it
            if (newPhrase.anchoredFrame !== undefined) {
              track.anchoredFrame = newPhrase.anchoredFrame;
              console.log('store: set track.anchoredFrame =', newPhrase.anchoredFrame, 'for track', trackId);
            } else if (phrase.anchoredFrame !== undefined) {
              track.anchoredFrame = phrase.anchoredFrame;
              console.log('store: set track.anchoredFrame =', phrase.anchoredFrame, 'for track', trackId, '(from phrase)');
            }
          }
        }),
        updatePhrase: (trackId, phraseId, updates) => set((state) => {
          const track = state.tracks.find(t => t.id === trackId);
          if (track) {
            const phrase = track.phrases.find(p => p.id === phraseId);
            if (phrase) Object.assign(phrase, updates);
          }
        }),
        updatePhrasePosition: (trackId, phraseId, position) => set((state) => {
          const track = state.tracks.find(t => t.id === trackId);
          if (!track) return;
          
          const phrase = track.phrases.find(p => p.id === phraseId);
          if (!phrase) return;
          
          const oldPosition = phrase.startPosition;
          // Don't clamp recorded pre-roll clips (originalAnchoredFrame != 0) to 0.
          // They legitimately start in pre-roll. Clamping would destroy the offset
          // and cause cumulative ~0.73s shifts on every subsequent recording.
          const newPosition = (position < 0 && phrase.originalAnchoredFrame !== undefined && phrase.originalAnchoredFrame !== 0)
            ? position
            : Math.max(0, position);
          const delta = newPosition - oldPosition;
          
          if (Math.abs(delta) < 0.0001) return;

          phrase.startPosition = newPosition;
          // Keep anchoredFrame tied to the clip's total displacement from where it
          // was recorded: originalAnchoredFrame + (newPosition − originalStartPosition) × sr.
          // (Adding only this move's delta to originalAnchoredFrame lost all earlier moves.)
          if (phrase.originalAnchoredFrame !== undefined && phrase.originalAnchoredFrame !== 0) {
            const sampleRate = get().sampleRate || 44100;
            phrase.anchoredFrame = phrase.originalStartPosition !== undefined
              ? phrase.originalAnchoredFrame + Math.round((newPosition - phrase.originalStartPosition) * sampleRate)
              : (phrase.anchoredFrame ?? phrase.originalAnchoredFrame) + Math.round(delta * sampleRate);
          }
          // Shift envelope nodes that are within the phrase's time range
          track.envelope.forEach(node => {
            if (node.time >= oldPosition - 0.01 && node.time <= oldPosition + phrase.duration + 0.01) {
              node.time = Math.max(0, node.time + delta);
            }
          });
        }),
        shiftAllPhrases: (amount, exceptPhraseId) => set((state) => {
          state.tracks.forEach(t => {
            t.phrases.forEach(p => {
              if (p.id !== exceptPhraseId) {
                p.startPosition = Math.max(0, p.startPosition + amount);
              }
            });
          });
        }),
        removePhrase: (trackId, phraseId) => set((state) => {
          const track = state.tracks.find(t => t.id === trackId);
          if (track) {
            const phrase = track.phrases.find(p => p.id === phraseId);
            if (phrase?.url?.startsWith('blob:')) {
              URL.revokeObjectURL(phrase.url);
            }
            track.phrases = track.phrases.filter(p => p.id !== phraseId);
          }
        }),
        
        addCue: (cue) => set((state) => {
          state.cues.push({ ...cue, id: Math.random().toString(36).substr(2, 9) });
          state.cues.sort((a, b) => a.time - b.time);
        }),
        updateCue: (id, updates) => set((state) => {
          const cue = state.cues.find(c => c.id === id);
          if (cue) Object.assign(cue, updates);
          state.cues.sort((a, b) => a.time - b.time);
        }),
        removeCue: (id) => set((state) => {
          state.cues = state.cues.filter(c => c.id !== id);
        }),
        
        addEnvelopeNode: (trackId, node) => set((state) => {
          const track = state.tracks.find(t => t.id === trackId);
          if (track) {
            track.envelope.push({ ...node, id: node.id || Math.random().toString(36).substr(2, 9) } as EnvelopeNode);
            track.envelope.sort((a, b) => a.time - b.time);
          }
        }),
        updateEnvelopeNode: (trackId, nodeId, updates) => set((state) => {
          const track = state.tracks.find(t => t.id === trackId);
          if (track) {
            const node = track.envelope.find(n => n.id === nodeId);
            if (node) Object.assign(node, updates);
            track.envelope.sort((a, b) => a.time - b.time);
          }
        }),
        removeEnvelopeNode: (trackId, nodeId) => set((state) => {
          const track = state.tracks.find(t => t.id === trackId);
          if (track) {
            track.envelope = track.envelope.filter(n => n.id !== nodeId);
          }
        }),
        
        // Not during a take: it would be sung to one tempo and placed in another.
        setBpm: (bpm) => { if (!get().isRecording && !get().micPreparing) set({ bpm }); },
        setTimeSignature: (timeSignature) => { if (!get().isRecording && !get().micPreparing) set({ timeSignature }); },
        setIsPlaying: (isPlaying) => set({ isPlaying }),
        setIsRecording: (isRecording) => set({ isRecording }),
        setCurrentTime: (currentTime) => set({ currentTime }),
        setDuration: (duration) => set({ duration }),
        setZoom: (zoom) => set({ zoom }),
        setGlobalLatencyMs: (globalLatencyMs) => set({ globalLatencyMs }),
        setExtraLatencyMs: (extraLatencyMs) => set({ extraLatencyMs }),
        setSelectedTrackId: (selectedTrackId) => set({ selectedTrackId }),
        setSelectedPhraseId: (selectedPhraseId) => set({ selectedPhraseId }),
        setSyncLoop: (syncLoop) => set({ syncLoop }),
        setLongPressPosition: (x, y, trackRect) => set({ longPressX: x, longPressY: y, longPressTrackRect: trackRect !== undefined ? trackRect : null }),
        
        setSmallBtnSize: (size) => set({ smallBtnSize: size }),
        setMediumBtnSize: (size) => set({ mediumBtnSize: size }),
        setLargeBtnSize: (size) => set({ largeBtnSize: size }),

        getMultitrackTime: () => 0,
        setMultitrackTimeGetter: (getter) => set({ getMultitrackTime: getter }),
        seekTo: undefined,
        setSeekTo: (fn) => set({ seekTo: fn }),

        saveProject: async () => {
          const state = get();
          // Strip non-serializable audioBuffer, persist raw ArrayBuffer for
          // recorded phrases that lack a blob
          const persistableTracks = state.tracks.map((t: Track) => ({
            ...t,
            phrases: t.phrases.map(p => {
              let audioData = p.audioData;
              if (!audioData && p.audioBuffer && !p.blob) {
                const buf = p.audioBuffer;
                const channels = buf.numberOfChannels;
                const length = buf.length;
                const interleaved = new Float32Array(length * channels);
                for (let c = 0; c < channels; c++) {
                  const ch = buf.getChannelData(c);
                  for (let i = 0; i < length; i++) {
                    interleaved[i * channels + c] = ch[i];
                  }
                }
                audioData = { channels, sampleRate: buf.sampleRate, length, buffer: interleaved.buffer };
              }
              return { ...p, audioBuffer: undefined, audioData };
            }),
          }));
          const projectData = {
            tracks: persistableTracks,
            cues: state.cues,
            bpm: state.bpm,
            timeSignature: state.timeSignature,
            globalLatencyMs: state.globalLatencyMs,
          };
          try {
            await localforage.setItem('awnn_project', projectData);
            alert('Project saved successfully!');
          } catch (err) {
            console.error('Error saving project:', err);
            alert('Failed to save project.');
          }
        },

        loadProject: async () => {
          try {
            const projectData = await localforage.getItem<ProjectData>('awnn_project');
            if (projectData) {
              // Recreate object URLs from blob or raw audioData (ArrayBuffer)
              const tracksWithUrls = projectData.tracks.map((t: Track) => {
                const updatedPhrases = t.phrases?.map((p, index) => {
                  let url = p.url || '';
                  if (p.blob) {
                    url = URL.createObjectURL(p.blob);
                  }
                  const ad = p.audioData;
                  if (!url && ad && typeof AudioContext !== 'undefined') {
                    try {
                      const ctx = new AudioContext();
                      const f32 = new Float32Array(ad.buffer);
                      const buf = ctx.createBuffer(ad.channels, ad.length, ad.sampleRate);
                      for (let c = 0; c < ad.channels; c++) {
                        const ch = buf.getChannelData(c);
                        for (let i = 0; i < ad.length; i++) {
                          ch[i] = f32[i * ad.channels + c];
                        }
                      }
                      const wavBlob = audioBufferToWav(buf);
                      url = URL.createObjectURL(wavBlob);
                      ctx.close();
                    } catch { /* ignore */ }
                  }
                  return {
                    ...p,
                    url,
                    name: p.name || `Take ${index + 1}`
                  };
                }) || [];
                return { ...t, phrases: updatedPhrases };
              });

              // Ensure metronome track exists
              let finalTracks = tracksWithUrls;
              if (!finalTracks.some((t: Track) => t.id === 'metronome')) {
                finalTracks = [
                  { id: 'metronome', name: 'Metronome', color: '#718096', isMuted: false, isSolo: false, volume: 1, pan: 0, offset: 0, phrases: [], envelope: [] },
                  ...finalTracks
                ];
              }

              set((state) => {
                state.tracks = finalTracks;
                state.cues = projectData.cues || [];
                state.bpm = projectData.bpm || 120;
                state.timeSignature = projectData.timeSignature || [4, 4];
                state.globalLatencyMs = projectData.globalLatencyMs || 0;
              });
              alert('Project loaded successfully!');
            } else {
              alert('No saved project found.');
            }
          } catch (err) {
            console.error('Error loading project:', err);
            alert('Failed to load project.');
          }
        },
        newSong: () => {
          // Start from a blank canvas: reset song content (tracks, cues, lyrics,
          // transport) to defaults. Deliberately keeps device latency calibration
          // and customTags (app setup, not song content). The saved project blob
          // (awnn_project) is untouched so "Load Project" can restore the last
          // saved song. A new blank canvas starts out clean: suppress the
          // dirty-tracking subscribers for this atomic reset.
          suppressDirty = true;
          set((state) => {
            state.tracks = defaultTracks();
            state.cues = [];
            state.bpm = 120;
            state.timeSignature = [4, 4];
            state.lyricsText = '';
            state.lyricsSegments = [];
            state.lyricsUndo = [];
            state.lyricsRedo = [];
            state.pendingVoice = null;
            state.currentTime = 0;
            state.duration = 0;
            state.selectedTrackId = null;
            state.selectedPhraseId = null;
            state.syncLoop = null;
            state.activeTagId = '[ALL]';
            state.songName = null;
            state.songDirty = false;
          });
          suppressDirty = false;
        },

        markSongSaved: () => {
          // The .awnn file now reflects the current song content. The
          // suppression flag keeps the dirty-tracking subscribers below
          // from immediately re-dirtying during this atomic reset.
          suppressDirty = true;
          set({ songDirty: false });
          suppressDirty = false;
        },

        setSongName: (name) => set({ songName: name }),

      })
    ),
    {
      name: 'awnn-settings',
      partialize: (state) => ({
        bpm: state.bpm,
        timeSignature: state.timeSignature,
        zoom: state.zoom,
        globalLatencyMs: state.globalLatencyMs,
        moveLocked: state.moveLocked,
        envelopeLocked: state.envelopeLocked,
        rawRecordingMode: state.rawRecordingMode,
        preRollMode: state.preRollMode,
        waveformQuality: state.waveformQuality,
        appMode: state.appMode,
        lyricsText: state.lyricsText,
        lyricsSegments: state.lyricsSegments,
        lyricsViewMode: state.lyricsViewMode,
        activeTagId: state.activeTagId,
        tagPreviewMode: state.tagPreviewMode,
        customTags: state.customTags,
        comboTagSeparator: state.comboTagSeparator,
        sectionTags: state.sectionTags,
        toolbarProposal: state.toolbarProposal,
        toolbarVisibleLabels: state.toolbarVisibleLabels,
        deviceLatencyCache: state.deviceLatencyCache,
        headLength: state.headLength,
        startupDelayMs: state.startupDelayMs,
        bufferSafetyMs: state.bufferSafetyMs,
        metronomeEnabled: state.metronomeEnabled,
        barLinesEnabled: state.barLinesEnabled,
        metronomeTrackVisible: state.metronomeTrackVisible,
        extraLatencyMs: state.extraLatencyMs,
        smallBtnSize: state.smallBtnSize,
        mediumBtnSize: state.mediumBtnSize,
        largeBtnSize: state.largeBtnSize,
        trackHeight: state.trackHeight,
        metronomeHeight: state.metronomeHeight,
        sidebarWidth: state.sidebarWidth,
      }),
    },
  )
)
);

// Dirty-tracking: the song becomes unsaved whenever its content changes.
// Uses subscribeWithSelector so transport ticks, zoom, appMode toggles and
// latency updates never fire — only the fields that make up the song.
const dirtySourceKeys: Array<'tracks' | 'cues' | 'bpm' | 'timeSignature' | 'lyricsText' | 'lyricsSegments'> = [
  'tracks', 'cues', 'bpm', 'timeSignature', 'lyricsText', 'lyricsSegments',
];
for (const key of dirtySourceKeys) {
  useStore.subscribe(
    (s) => s[key],
    () => {
      if (!suppressDirty) useStore.setState({ songDirty: true });
    }
  );
}
