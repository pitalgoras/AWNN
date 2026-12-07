import React, { useRef, useState, useMemo, useEffect } from 'react';
import { useStore } from '../store/useStore';
import { cn, getContrastColor, blendColors, getTrackShortLabel, getTrackTagLabel, getTagColor } from '../lib/utils';
import { buildTagColorMap, brushVoice, dropRedundantVoicings, expandRangeToWords, removeTagsInRange, ERASER } from '../lib/lyricsCore';
import { getEditorRef, serializeEditor, captureEditorSelection, requestVoiceFlash } from '../lib/lyricsDOM';
import { Mic, Activity, RotateCcw } from 'lucide-react';
import { useToolbarContext } from '../hooks/useToolbarContext';
import { useAdaptiveLabels } from '../hooks/useAdaptiveLabels';
import { VoicingChooserModal } from './modals/VoicingChooserModal';

export const TrackBar = ({ mode = 'mixer' as const, keyboardOpen = false, handlers }: { mode?: 'mixer' | 'lyrics'; keyboardOpen?: boolean; handlers: any }) => {
  const tracks = useStore(s => s.tracks);
  const selectedTrackId = useStore(s => s.selectedTrackId);
  const activeTagId = useStore(s => s.activeTagId);
  const pendingVoice = useStore(s => s.pendingVoice);
  const isRecording = useStore(s => s.isRecording);
  
  const envelopeLocked = useStore(s => s.envelopeLocked);
  const trackHeight = useStore(s => s.trackHeight);
  const metronomeHeight = useStore(s => s.metronomeHeight);
  const toolbarProposal = useStore(s => s.toolbarProposal);
  const toolbarVisibleLabels = useStore(s => s.toolbarVisibleLabels);
  const toolbarVertical = useToolbarContext('vertical');
  const screenSize = toolbarVertical.screenSize;
  const isPortrait = toolbarVertical.isPortrait;
  
  // Responsive sizing based on screenSize
  const { smallBtnSize, mediumBtnSize, largeBtnSize } = useStore();
  const toolbarBtnSize = screenSize === 'small' 
    ? `min-h-[${smallBtnSize}px] p-1 text-[9px]`
    : screenSize === 'medium' 
    ? `min-h-[${mediumBtnSize}px] p-1.5 text-[10px]`
    : `min-h-[${largeBtnSize}px] p-2 text-xs`;
  
  const getToolbarBtnClass = (isSquare = false) => cn(toolbarBtnSize, isSquare ? 'aspect-square' : '');
  
  const { isAbbreviated, getLabel } = useAdaptiveLabels(
    { current: null } as React.RefObject<HTMLElement>,
    'vertical',
    (tracks || []).length + 1
  );
  
  const { 
    handleTrackPointerDown, 
    handleTrackPointerUp, 
    handleTrackPointerLeave, 
    handleRecord, 
    handleMutePointerDown, 
    handleMutePointerUp,
    handleUndoRecording,
  } = handlers;

  const recordLongPressTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  
  const isCompact = toolbarProposal === 3;
  const showLabels = toolbarVisibleLabels && !isCompact;
  
  const lyricsHeightMultiplier = 1;
  const singleRowThreshold = 80;
  const useSingleRow = mode === 'lyrics' ? true : (trackHeight * lyricsHeightMultiplier) < singleRowThreshold;
  const muteBtnWidth = mode === 'lyrics' ? '' : isCompact ? 'w-8 h-8' : 'flex-1';
  
  const [showVoicingChooser, setShowVoicingChooser] = useState(false);
  const customTags = useStore(s => s.customTags);
  const markCustomTagUsed = useStore(s => s.markCustomTagUsed);
  const comboTagSeparator = useStore(s => s.comboTagSeparator);

  const tagColorMap = useMemo(() => buildTagColorMap(customTags), [customTags]);

  const FIXED_TAG_IDS = useMemo(() => new Set(['[ALL]', '[Har]', '[S+A]', '[T+B]']), []);

  const fixedComboTags = useMemo(() => {
    if (mode !== 'lyrics') return [];
    const tracksList = tracks || [];
    const soprano = tracksList.find(t => t.id === '2');
    const alto = tracksList.find(t => t.id === '3');
    const tenor = tracksList.find(t => t.id === '4');
    const bass = tracksList.find(t => t.id === '5');
    const sep = comboTagSeparator;

    return [
      {
        id: '[ALL]', label: 'All', color: getTagColor('[ALL]'),
        trackIds: [], isComposite: false,
      },
      {
        id: '[Har]', label: 'Har', color: getTagColor('[Har]'),
        trackIds: [], isComposite: false,
      },
      {
        id: '[S+A]',
        label: `S${sep}A`,
        color: soprano && alto ? blendColors(soprano.color, alto.color) : '#888',
        trackIds: ['2', '3'], isComposite: true,
      },
      {
        id: '[T+B]',
        label: `T${sep}B`,
        color: tenor && bass ? blendColors(tenor.color, bass.color) : '#888',
        trackIds: ['4', '5'], isComposite: true,
      },
    ];
  }, [tracks, comboTagSeparator, mode]);

  const displayTags = useMemo(() => [...fixedComboTags, ...customTags], [fixedComboTags, customTags]);

  const btnSize = screenSize === 'small' ? smallBtnSize : screenSize === 'medium' ? mediumBtnSize : largeBtnSize;

  const asideRef = useRef<HTMLElement>(null);
  const tracksContainerRef = useRef<HTMLDivElement>(null);
  const [asideHeight, setAsideHeight] = useState(0);
  const isBottomPalette = mode === 'lyrics' && isPortrait && screenSize === 'small';

  // The aside only exists in the sidebar layout: re-observe when it comes back
  // (e.g. after rotating the phone).
  useEffect(() => {
    const aside = asideRef.current;
    if (!aside) return;
    const ro = new ResizeObserver(() => {
      // Only count what is on screen (100vh can extend below the browser bars).
      setAsideHeight(Math.min(aside.clientHeight, window.innerHeight - aside.getBoundingClientRect().top));
    });
    ro.observe(aside);
    return () => ro.disconnect();
  }, [isBottomPalette]);

  // Combo voices + the "+" button. Below the tracks they take rows of 3; if that
  // does not fit, they get their own panel, in as few columns as its height allows.
  const COMBO_GAP = 4;
  const comboCount = displayTags.length + 1;
  const nonMetronomeTracks = (tracks || []).filter(t => t.id !== 'metronome').length;
  const comboBarRows = Math.ceil(comboCount / 3);
  const comboBarHeight = comboBarRows * btnSize + (comboBarRows - 1) * COMBO_GAP + 13; // p-1.5 + border
  const tracksFit = asideHeight > 0 && nonMetronomeTracks * (btnSize + 6) + comboBarHeight <= asideHeight;
  const comboPanelRows = asideHeight === 0 ? comboCount : Math.max(1, Math.min(comboCount, Math.floor((asideHeight - 16 + COMBO_GAP) / (btnSize + COMBO_GAP)))); // p-1.5 + mt-1

  // Phones in portrait: the box shows two rows (voice, mute) to leave room for the
  // lyrics, and grows to three to show the record buttons. The voice row is the
  // label for the buttons under it, so it is never hidden. While recording, the box
  // is always open, so the stop button is never hidden either.
  // (useToolbarContext re-renders on resize, so innerWidth is current.)
  const RECORD_PEEK = 8;
  const isPhonePalette = isBottomPalette && window.innerWidth < 500;
  const [paletteOpen, setPaletteOpen] = useState(false);
  // Typing with an on-screen keyboard: only the voices, in one row above it.
  const voicesOnly = isBottomPalette && keyboardOpen && !isRecording;
  const hideRecordRow = isPhonePalette && !voicesOnly && !paletteOpen && !isRecording;

  // Swipe up opens the box, swipe down closes it. Capture handlers, because the
  // voice buttons stop propagation; a swipe must not also press the button it
  // started on. touch-action: pan-x leaves sideways scrolling to the browser.
  const paletteSwipeRef = useRef<{ id: number; x: number; y: number; swiped: boolean } | null>(null);
  const swallowClickRef = useRef(false);
  const paletteSwipeHandlers = isPhonePalette && !voicesOnly ? {
    onPointerDownCapture: (e: React.PointerEvent) => {
      if (!e.isPrimary) return;
      swallowClickRef.current = false;
      paletteSwipeRef.current = { id: e.pointerId, x: e.clientX, y: e.clientY, swiped: false };
    },
    onPointerMoveCapture: (e: React.PointerEvent) => {
      const s = paletteSwipeRef.current;
      if (!s || s.id !== e.pointerId || s.swiped) return;
      const dy = e.clientY - s.y;
      if (Math.abs(dy) < 16 || Math.abs(dy) < Math.abs(e.clientX - s.x)) return;
      s.swiped = true;
      swallowClickRef.current = true;
      voicePressRef.current = null;
      setPaletteOpen(dy < 0);
    },
    onPointerUpCapture: () => { paletteSwipeRef.current = null; },
    onPointerCancelCapture: () => { paletteSwipeRef.current = null; voicePressRef.current = null; },
    onClickCapture: (e: React.MouseEvent) => {
      if (!swallowClickRef.current) return;
      swallowClickRef.current = false;
      e.preventDefault();
      e.stopPropagation();
    },
  } : {};

  // Going back to the lyrics closes the box.
  useEffect(() => {
    if (!paletteOpen) return;
    const onDown = (e: PointerEvent) => { if (getEditorRef()?.contains(e.target as Node)) setPaletteOpen(false); };
    document.addEventListener('pointerdown', onDown, true);
    return () => document.removeEventListener('pointerdown', onDown, true);
  }, [paletteOpen]);

  // Recording in lyrics mode does not select the track, so remember which one it is.
  const [paletteRecordId, setPaletteRecordId] = useState<string | null>(null);

  // Exact size, so voices, record, mute and combos line up.
  const btnBox: React.CSSProperties = { width: btnSize, height: btnSize, minHeight: btnSize, flexShrink: 0 };

  // Voice palette (lyrics mode). One use per press:
  // - text selected in the editor → the voice is applied to it right away;
  // - otherwise the voice waits (pulses) until the next tap on the text, or the
  //   next typed text, places it. Pressing the waiting voice again cancels it.
  // (Past: a press painted the word at the cursor, even after focus had left
  // the editor, and a 500 ms long-press toggled Spree mode.)
  const voicePressRef = useRef<{ tagId: string; sel: { start: number; end: number } | null } | null>(null);

  const chooseVoice = (tagId: string, sel: { start: number; end: number } | null) => {
    const state = useStore.getState();
    const editor = getEditorRef();
    const raw = editor ? serializeEditor(editor) : '';
    const r = sel ? expandRangeToWords(raw, sel.start, sel.end) : null;
    if (r && r.start < r.end) {
      state.setActiveTagId(tagId);
      state.setPendingVoice(null);
      const newRaw = tagId === ERASER
        ? dropRedundantVoicings(removeTagsInRange(raw, r.start, r.end, tagColorMap), tagColorMap)
        : brushVoice(raw, r.start, r.end, tagId, tagColorMap);
      if (newRaw !== raw) {
        requestVoiceFlash();
        state.setLyricsText(newRaw);
      }
      return;
    }
    if (state.pendingVoice === tagId) {
      state.setPendingVoice(null);
      return;
    }
    if (tagId !== ERASER) state.setActiveTagId(tagId);
    state.setPendingVoice(tagId);
  };

  const handleVoicePointerDown = (e: React.PointerEvent, tagId: string) => {
    e.stopPropagation();
    // Keep the editor's focus, cursor and selection: the press must not clear
    // the selection it may apply to, nor hide the keyboard while typing.
    e.preventDefault();
    voicePressRef.current = { tagId, sel: captureEditorSelection() };
  };

  const handleVoicePointerUp = (e: React.PointerEvent, tagId: string) => {
    // The press belongs to the voice button, not the track row behind it
    // (a row tap selects the track).
    e.stopPropagation();
    const press = voicePressRef.current;
    voicePressRef.current = null;
    if (!press || press.tagId !== tagId) return;
    chooseVoice(tagId, press.sel);
    if (tagId !== ERASER && !FIXED_TAG_IDS.has(tagId)) {
      markCustomTagUsed(tagId);
    }
  };

  const handleVoicePointerLeave = () => {
    voicePressRef.current = null;
  };

  const isTagActive = (tagId: string) => activeTagId === tagId;
  const tagStateClass = (tagId: string) => cn(
    isTagActive(tagId) ? "ring-2 ring-white scale-105" : "hover:scale-105",
    pendingVoice === tagId && "animate-pulse",
  );



  /** Combo voices and "+". `rows`: fill top to bottom in that many rows; otherwise rows of 3. */
  const renderComboGrid = (rows?: number) => (
    <div
      className="grid shrink-0 content-start justify-start"
      style={{
        gap: COMBO_GAP,
        ...(rows
          ? { gridAutoFlow: 'column', gridTemplateRows: `repeat(${rows}, ${btnSize}px)`, gridAutoColumns: `${btnSize}px` }
          : { gridTemplateColumns: `repeat(3, ${btnSize}px)` }),
      }}
    >
      {displayTags.map(tag => (
        <button key={tag.id}
          onPointerDown={(e) => handleVoicePointerDown(e, tag.id)}
          onPointerUp={(e) => handleVoicePointerUp(e, tag.id)}
          onPointerLeave={handleVoicePointerLeave}
          className={cn("rounded font-bold transition-all select-none overflow-hidden", getToolbarBtnClass(true), tagStateClass(tag.id))}
          style={{ ...btnBox, backgroundColor: tag.color, color: getContrastColor(tag.color) }}
        >
          {tag.label}
        </button>
      ))}
      <button
        onClick={() => setShowVoicingChooser(true)}
        className={cn("rounded font-bold transition-all select-none", getToolbarBtnClass(true), "bg-zinc-800 text-zinc-400 hover:bg-zinc-700")}
        style={btnBox}
        title="Add a combined voice"
      >+</button>
    </div>
  );

  return (
    <>
      {isBottomPalette ? (
        /* Rows: voice, mute, record (same order as in landscape); combos share the rows.
           On phones the record row shows when the box is open: swipe up, or tap its red
           edge. Scrolls sideways if wider than the screen. */
        <div
          data-voice-palette
          {...paletteSwipeHandlers}
          className={cn(
            "fixed left-0 right-0 z-50 bg-zinc-900 border-t border-zinc-800 p-1.5 overflow-x-auto",
            isPhonePalette && "overflow-y-hidden transition-[height] duration-150"
          )}
          style={{
            bottom: 'var(--keyboard-inset)',
            paddingBottom: 'calc(6px + var(--safe-bottom))',
            ...(isPhonePalette ? {
              height: `calc(${voicesOnly ? btnSize + 13 : hideRecordRow ? 2 * btnSize + 2 * COMBO_GAP + 7 + RECORD_PEEK : 3 * btnSize + 2 * COMBO_GAP + 13}px + var(--safe-bottom))`,
              touchAction: 'pan-x',
              scrollbarWidth: 'none',
            } : {}),
          }}
        >
          <div className="flex flex-row gap-3 w-max">
            <div className="flex flex-row gap-1.5 shrink-0">
              {(tracks || []).filter(t => t.id !== 'metronome').map(track => (
              <div key={track.id} className="flex flex-col items-center gap-1 shrink-0">
                <button
                  onPointerDown={(e) => handleVoicePointerDown(e, `[${getTrackTagLabel(track)}]`)}
                  onPointerUp={(e) => handleVoicePointerUp(e, `[${getTrackTagLabel(track)}]`)}
                  onPointerLeave={handleVoicePointerLeave}
                  className={cn(
                    "rounded font-bold transition-all select-none",
                    getToolbarBtnClass(true),
                    tagStateClass(`[${getTrackTagLabel(track)}]`)
                  )}
                  style={{ ...btnBox, backgroundColor: track.color, color: getContrastColor(track.color) }}
                >
                  {getTrackShortLabel(track, 3)}
                </button>
                {!voicesOnly && (<>
                <button
                  style={btnBox}
                  onClick={() => {
                    const t = useStore.getState().tracks.find(t => t.id === track.id);
                    if (t) useStore.getState().updateTrack(t.id, { isMuted: !t.isMuted });
                  }}
                  className={cn(
                    "rounded flex items-center justify-center font-bold transition-colors",
                    getToolbarBtnClass(true),
                    track.isMuted ? "bg-red-500/20 text-red-400" : "bg-zinc-800 text-zinc-400 hover:bg-zinc-700"
                  )}
                >
                  M
                </button>
                <button
                  onClick={() => {
                    // Only the edge is visible: open the box, never start a recording.
                    if (hideRecordRow) { setPaletteOpen(true); return; }
                    if (!isRecording) setPaletteRecordId(track.id);
                    handleRecord(track.id);
                  }}
                  className={cn(
                    "rounded flex items-center justify-center transition-colors",
                    getToolbarBtnClass(true),
                    isRecording && paletteRecordId === track.id
                      ? "bg-red-500 text-white animate-pulse"
                      : "bg-zinc-800 text-red-400 hover:bg-zinc-700"
                  )}
                  tabIndex={hideRecordRow ? -1 : undefined} // focusing it would scroll the labels away
                  style={{ ...btnBox, ...(hideRecordRow ? { boxShadow: 'inset 0 3px 0 #ef4444' } : {}) }}
                  title={`Record ${track.name}`}
                >
                  <Mic className="w-4 h-4" />
                </button>
                </>)}
              </div>
            ))}
            </div>
            {renderComboGrid(voicesOnly ? 1 : isPhonePalette ? 2 : 3)}
          </div>
        </div>
      ) : (
        /* Landscape sidebar */
        <div className="flex">
          {/* Combo tags panel (left) - when there is no room below the tracks */}
          {!tracksFit && mode === 'lyrics' && (
            <div className="bg-zinc-900/30 border-r border-zinc-800 p-1.5 flex flex-col shrink-0 mt-1">
              {renderComboGrid(comboPanelRows)}
            </div>
          )}

          {/* Track rows sidebar */}
          <aside ref={asideRef} className="bg-zinc-900/30 shrink-0 flex flex-col border-r border-zinc-800 select-none"
            style={{ width: `${btnSize * 3 + 24}px` }}
          >
            {/* Tracks container (scrollable) */}
            <div ref={tracksContainerRef} className="flex flex-col flex-1 overflow-y-auto">
              {(tracks || []).filter(t => t.id !== 'metronome').map((track) => {
                const isMetronome = track.id === 'metronome';
                const isExpanded = track.id === selectedTrackId && !envelopeLocked && !isMetronome;
                const currentHeight = isMetronome ? metronomeHeight : Math.floor((isExpanded ? trackHeight * 1.5 : trackHeight) * lyricsHeightMultiplier);
                
                const shortLabel = getTrackShortLabel(track, 4);
                const trackColor = track.color || '#666';
                const contrastColor = getContrastColor(trackColor);
                
                return (
                  <div 
                    key={track.id}
                    onPointerDown={() => handleTrackPointerDown(track.id)}
                    onPointerUp={() => handleTrackPointerUp(track.id)}
                    onPointerLeave={handleTrackPointerLeave}
                    className={cn(
                      mode === 'lyrics' ? "pt-0.5 pb-0 px-1.5" : "p-1.5",
                      "transition-all cursor-pointer group relative overflow-hidden border-b border-zinc-800",
                      selectedTrackId === track.id ? "bg-zinc-800/80 shadow-sm" : "bg-zinc-900/50 hover:bg-zinc-800/50"
                    )}
                    style={{ height: currentHeight }}
                  >
                    <div 
                      className="absolute right-0 top-0 bottom-0 w-1.5"
                      style={{ backgroundColor: trackColor }} 
                    />
                    
                    <div className={cn(
                      "w-full h-full",
                      useSingleRow 
                        ? "flex flex-row items-center p-1 gap-1"
                        : "flex flex-col"
                    )}>
                      {!isMetronome && (
                        <div className={cn(
                          "flex gap-1",
                          useSingleRow ? "flex-1" : "w-full"
                        )}>
                          <button
                            onClick={() => { if (mode !== 'lyrics') useStore.getState().setSelectedTrackId(track.id); }}
                            onPointerDown={(e) => { if (mode === 'lyrics') handleVoicePointerDown(e, `[${getTrackTagLabel(track)}]`); }}
                            onPointerUp={(e) => { if (mode === 'lyrics') handleVoicePointerUp(e, `[${getTrackTagLabel(track)}]`); }}
                            onPointerLeave={handleVoicePointerLeave}
                            className={cn(
                              "rounded flex items-center justify-center font-bold transition-all",
                              mode === 'lyrics' ? getToolbarBtnClass(true) : "w-full h-full text-[10px]",
                              mode === 'lyrics' && (tagStateClass(`[${getTrackTagLabel(track)}]`))
                            )}
                            style={{ 
                              backgroundColor: trackColor,
                              color: contrastColor,
                              minHeight: mode === 'lyrics' ? undefined : '44px'
                            }}
                            title={track.name}
                          >
                            {shortLabel}
                          </button>
                        </div>
                      )}
                     
                      {useSingleRow ? (
                        <div className="flex gap-1 flex-1">
                          {isRecording && selectedTrackId === track.id ? (
                            <button
                              onPointerDown={(e) => handleMutePointerDown(e, track.id)}
                              className={cn(
                                "rounded flex items-center justify-center",
                                getToolbarBtnClass(true),
                                "bg-amber-500/20 text-amber-400 border border-amber-500/30",
                                muteBtnWidth
                              )}
                              title="Cancel recording"
                            >
                              <RotateCcw size={14} />
                            </button>
                          ) : (
                            <button 
                              onPointerDown={(e) => handleMutePointerDown(e, track.id)}
                              onPointerUp={(e) => handleMutePointerUp(e, track.id)}
                              className={cn(
                                "rounded flex items-center justify-center text-[10px] font-bold transition-all select-none",
                                muteBtnWidth,
                                getToolbarBtnClass(true),
                                track.isSolo 
                                  ? "bg-yellow-500 text-yellow-950 shadow-[0_0_10px_rgba(234,179,8,0.4)]" 
                                  : track.isMuted 
                                    ? "bg-red-500/20 text-red-400" 
                                    : "bg-zinc-800 text-zinc-400 hover:bg-zinc-700 hover:text-zinc-200"
                              )}
                              title="Tap to Mute, Hold to Solo"
                            >
                              {track.isSolo ? getLabel('Solo', 'S') : getLabel('Mute', 'M')}
                            </button>
                          )}
                            {!isMetronome && (
                              <button 
                                onPointerDown={(e) => {
                                  e.stopPropagation();
                                  recordLongPressTimer.current = setTimeout(() => {
                                    recordLongPressTimer.current = null;
                                    handleUndoRecording();
                                  }, 2000);
                                }}
                                onPointerUp={(e) => {
                                  e.stopPropagation();
                                  if (recordLongPressTimer.current) {
                                    clearTimeout(recordLongPressTimer.current);
                                    recordLongPressTimer.current = null;
                                    handleRecord(track.id);
                                  }
                                }}
                                onPointerLeave={() => {
                                  if (recordLongPressTimer.current) {
                                    clearTimeout(recordLongPressTimer.current);
                                    recordLongPressTimer.current = null;
                                  }
                                }}
                                className={cn(
                                  "rounded flex items-center justify-center transition-colors",
                                  muteBtnWidth,
                                  getToolbarBtnClass(true),
                                  isRecording && selectedTrackId === track.id
                                    ? "bg-red-500 text-white animate-pulse" 
                                    : "bg-zinc-800 text-red-400 hover:bg-zinc-700 hover:text-red-300"
                                )}
                              >
                                <Mic className="w-4 h-4" />
                              </button>
                            )}
                        </div>
                      ) : (
                        <div className={cn("flex gap-1", mode !== 'lyrics' && "p-1")}>
                          {isRecording && selectedTrackId === track.id ? (
                            <button
                              onPointerDown={(e) => handleMutePointerDown(e, track.id)}
                              className={cn(
                                "rounded flex items-center justify-center",
                                muteBtnWidth,
                                getToolbarBtnClass(true),
                                "bg-amber-500/20 text-amber-400 border border-amber-500/30"
                              )}
                              title="Cancel recording"
                            >
                              <RotateCcw size={14} />
                            </button>
                          ) : (
                            <button 
                              onPointerDown={(e) => handleMutePointerDown(e, track.id)}
                              onPointerUp={(e) => handleMutePointerUp(e, track.id)}
                              className={cn(
                                "rounded flex items-center justify-center text-[10px] font-bold transition-all select-none",
                                muteBtnWidth,
                                getToolbarBtnClass(true),
                                track.isSolo 
                                  ? "bg-yellow-500 text-yellow-950 shadow-[0_0_10px_rgba(234,179,8,0.4)]" 
                                  : track.isMuted 
                                    ? "bg-red-500/20 text-red-400" 
                                    : "bg-zinc-800 text-zinc-400 hover:bg-zinc-700 hover:text-zinc-200"
                              )}
                              title="Tap to Mute, Hold to Solo"
                            >
                              {isMetronome ? <Activity className="w-4 h-4" /> : (track.isSolo ? getLabel('Solo', 'S') : getLabel('Mute', 'M'))}
                            </button>
                          )}
                            {!isMetronome && (
                              <button 
                                onPointerDown={(e) => {
                                  e.stopPropagation();
                                  recordLongPressTimer.current = setTimeout(() => {
                                    recordLongPressTimer.current = null;
                                    handleUndoRecording();
                                  }, 2000);
                                }}
                                onPointerUp={(e) => {
                                  e.stopPropagation();
                                  if (recordLongPressTimer.current) {
                                    clearTimeout(recordLongPressTimer.current);
                                    recordLongPressTimer.current = null;
                                    handleRecord(track.id);
                                  }
                                }}
                                onPointerLeave={() => {
                                  if (recordLongPressTimer.current) {
                                    clearTimeout(recordLongPressTimer.current);
                                    recordLongPressTimer.current = null;
                                  }
                                }}
                                className={cn(
                                  "rounded flex items-center justify-center transition-colors",
                                  muteBtnWidth,
                                  getToolbarBtnClass(true),
                                  isRecording && selectedTrackId === track.id
                                    ? "bg-red-500 text-white animate-pulse" 
                                    : "bg-zinc-800 text-red-400 hover:bg-zinc-700 hover:text-red-300"
                                )}
                              >
                                <Mic className="w-4 h-4" />
                              </button>
                            )}
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>

            {/* LVP-style combo bar (inside aside, below tracks) - fills empty vertical space */}
            {tracksFit && mode === 'lyrics' && (
              <div className="border-t border-zinc-800 p-1.5 shrink-0">
                {renderComboGrid()}
              </div>
            )}
          </aside>
        </div>
      )}
      <VoicingChooserModal show={showVoicingChooser} onClose={() => setShowVoicingChooser(false)} />
    </>
  );
};
