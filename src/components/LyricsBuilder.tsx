import React, { useState, useMemo, useRef, useEffect, useLayoutEffect, useCallback } from 'react';
import { useStore } from '../store/useStore';
import { cn, getTagLongLabel } from '../lib/utils';
import { buildTagColorMap, parseLyrics, cleanupLyrics, postProcessSpaceColors, fillVoiceFrom, eraseVoiceChange, findNextWord, insertVoiceAt, expandRangeToWords, removeTagsInRange, dropRedundantVoicings, ERASER } from '../lib/lyricsCore';
import { renderRawToDOM, serializeEditor, getSelectedCharRange, setEditorRef, getCharOffset, rangeAtCharOffset, setCaretAtCharOffset, setLastCaretPos, getLastCaretPos, hitTestVoiceTap, setPendingCaret, takePendingCaret, requestVoiceFlash, takeVoiceFlashRequest, captureEditorSelection, markFillerBreaks } from '../lib/lyricsDOM';
import type { TagPreviewMode } from '../lib/lyricsCore';
import { normalizeLyricsText } from '../lib/lyricsFormat';
import { Anchor, Wand2, Eye, EyeOff, List, ClipboardPaste, Keyboard, FileUp, Headphones, Eraser, Undo2, Redo2, X, ChevronDown } from 'lucide-react';
import { VerticalHeatmap } from './VerticalHeatmap';
import { useToolbarContext } from '../hooks/useToolbarContext';
import { useAdaptiveLabels } from '../hooks/useAdaptiveLabels';

interface Props {
  startRecording: (trackId: string) => void;
  stopRecording: () => void;
  /** Toggles transport playback (from useAudioEngine). Used by "Type while listening". */
  playPause?: () => void;
  /** An on-screen keyboard is covering part of the page. */
  keyboardOpen?: boolean;
}

/** Pause in typing after which the new text is saved and gets its voice colour. */
const TYPING_COMMIT_MS = 400;

/** Gap between the floating waiting-voice hint and the edge of the lyrics area. */
const HINT_MARGIN = 8;

const TAG_PREVIEW_OPTIONS: { value: TagPreviewMode; label: string }[] = [
  { value: 'chip', label: 'Chip' },
  { value: 'hidden', label: 'Hide' },
  { value: 'full', label: 'Full' },
];

export const LyricsBuilder: React.FC<Props> = ({ startRecording, stopRecording, playPause, keyboardOpen = false }) => {
  const {
    lyricsText,
    setLyricsText,
    lyricsViewMode,
    setLyricsViewMode,
    setActiveTagId,
    currentTime,
    duration,
    tracks,
    isRecording,
    selectedTrackId,
    setSelectedTrackId,
    sectionTags,
    customTags,
    tagPreviewMode,
    setTagPreviewMode,
    isPlaying,
    pendingVoice,
    setPendingVoice,
    undoLyrics,
    redoLyrics,
    lyricsUndo,
    lyricsRedo,
  } = useStore();

  const toolbarContext = useToolbarContext('vertical');
  const isPortrait = toolbarContext.isPortrait;
  const screenSize = toolbarContext.screenSize;

  const lyricsRef = useRef<HTMLDivElement>(null);
  const { getLabel: lyricsGetLabel } = useAdaptiveLabels(
    lyricsRef as React.RefObject<HTMLElement>,
    'vertical',
    8
  );

  const { smallBtnSize, mediumBtnSize, largeBtnSize } = useStore();
  const btnClassBase = screenSize === 'small'
    ? `min-h-[${smallBtnSize}px] p-1 text-[9px]`
    : screenSize === 'medium'
    ? `min-h-[${mediumBtnSize}px] p-1.5 text-[10px]`
    : `min-h-[${largeBtnSize}px] p-2 text-xs`;

  const getBtnClass = (isSquare = false) => cn(btnClassBase, isSquare ? 'aspect-square' : '');
  // Toolbar buttons: same size as the voice and combo buttons in TrackBar.
  const toolBtnSize = screenSize === 'small' ? smallBtnSize : screenSize === 'medium' ? mediumBtnSize : largeBtnSize;
  const btnIconSize = Math.round(toolBtnSize * 0.45);
  // Phone portrait: the voice palette covers the bottom of the lyrics. Leave its
  // full height (3 rows) free at the end, so the last lines can scroll above it.
  const endSpace: React.CSSProperties = isPortrait && screenSize === 'small' ? { paddingBottom: 3 * toolBtnSize + 45 } : {};
  const toolBtnBox: React.CSSProperties = { width: toolBtnSize, height: toolBtnSize };
  const toolBtnClass = 'flex items-center justify-center shrink-0 rounded transition-colors';

  const [showRaw, setShowRaw] = useState(false);
  // Start panel (empty lyrics): big buttons for the entry workflows. Dismissed
  // once the user starts typing; comes back if the editor is left empty.
  const [startPanelDismissed, setStartPanelDismissed] = useState(false);
  const [pasteFallbackHint, setPasteFallbackHint] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Section menu: closes on a tap outside it or Esc.
  const [showSections, setShowSections] = useState(false);
  const sectionMenuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!showSections) return;
    const onDown = (e: PointerEvent) => { if (!sectionMenuRef.current?.contains(e.target as Node)) setShowSections(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setShowSections(false); };
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('keydown', onKey);
    };
  }, [showSections]);

  const containerRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<HTMLDivElement>(null);
  const caretOverlayRef = useRef<HTMLDivElement>(null);
  const hintRef = useRef<HTMLDivElement>(null);

  const PIXELS_PER_SECOND = 20;

  const tagColorMap = useMemo(() => buildTagColorMap(customTags), [customTags]);

  const parsedLines = useMemo(() => {
    const lines = parseLyrics(lyricsText, tagColorMap);
    postProcessSpaceColors(lines);
    return lines;
  }, [lyricsText, tagColorMap]);

  const lastRawRef = useRef(lyricsText);
  useEffect(() => {
    lastRawRef.current = lyricsText;
  }, [lyricsText]);

  // ── Always-visible blinking caret ────────────────────────────────────────
  // The native caret is hidden (caret-color: transparent) and replaced by an
  // overlay positioned at the tracked caret offset. It stays visible when focus
  // moves to the palette/toolbar and survives re-renders after painting.
  // The hint sits at the top of the lyrics; if the cursor is there, at the bottom
  // (above the voice palette, which covers the lower part in phone portrait).
  const placeHint = useCallback(() => {
    const hint = hintRef.current;
    const container = containerRef.current;
    const overlay = caretOverlayRef.current;
    if (!hint || !container) return;
    const area = container.getBoundingClientRect();
    const height = hint.offsetHeight;
    let top = HINT_MARGIN;
    if (overlay && overlay.style.display !== 'none') {
      const caret = overlay.getBoundingClientRect();
      if (caret.top < area.top + top + height + HINT_MARGIN && caret.bottom > area.top) {
        const palette = document.querySelector('[data-voice-palette]');
        const bottom = palette ? Math.min(area.bottom, palette.getBoundingClientRect().top) : area.bottom;
        top = Math.max(top, bottom - area.top - height - HINT_MARGIN);
      }
    }
    hint.style.top = `${top}px`;
  }, []);

  const updateCaretOverlay = useCallback(() => {
    const el = editorRef.current;
    const overlay = caretOverlayRef.current;
    const container = containerRef.current;
    if (!overlay) return;
    const hide = () => { overlay.style.display = 'none'; placeHint(); };
    if (!el || !container) return hide();

    const sel = window.getSelection();
    const focused = document.activeElement === el;
    let range: Range | null = null;
    if (focused && sel && sel.rangeCount > 0 && el.contains(sel.focusNode)) {
      if (!sel.isCollapsed) return hide(); // native selection highlight is shown instead
      range = sel.getRangeAt(0).cloneRange();
    } else {
      const pos = getLastCaretPos();
      if (pos === null) return hide();
      range = rangeAtCharOffset(el, Math.min(pos, serializeEditor(el).length));
    }

    let rect: { left: number; top: number; height: number } | null = null;
    const rects = range.getClientRects();
    if (rects.length > 0 && (rects[0].height > 0 || rects[0].width > 0)) {
      rect = { left: rects[0].left, top: rects[0].top, height: rects[0].height };
    } else {
      // Collapsed ranges at element boundaries / empty lines have no client rect.
      const node = range.startContainer;
      const offset = range.startOffset;
      if (node.nodeType === Node.TEXT_NODE && (node.nodeValue ?? '').length > 0) {
        const probe = document.createRange();
        const len = (node.nodeValue ?? '').length;
        if (offset > 0) { probe.setStart(node, offset - 1); probe.setEnd(node, offset); }
        else { probe.setStart(node, 0); probe.setEnd(node, Math.min(1, len)); }
        const pr = probe.getBoundingClientRect();
        rect = { left: offset > 0 ? pr.right : pr.left, top: pr.top, height: pr.height };
      } else if (node instanceof HTMLElement) {
        const child = node.childNodes[offset] as Node | undefined;
        const prev = offset > 0 ? node.childNodes[offset - 1] : undefined;
        const visible = (n?: Node) => n instanceof HTMLElement && n.getBoundingClientRect().height > 0 ? n.getBoundingClientRect() : null;
        const pr = visible(prev);
        const cr = visible(child);
        const nr = node.getBoundingClientRect();
        if (pr) rect = { left: pr.right, top: pr.top, height: pr.height };
        else if (cr) rect = { left: cr.left, top: cr.top, height: cr.height };
        else {
          const pad = parseFloat(getComputedStyle(node).paddingLeft) || 0;
          rect = { left: nr.left + pad, top: nr.top + (parseFloat(getComputedStyle(node).paddingTop) || 0), height: Math.min(nr.height || 24, 24) };
        }
      }
    }
    if (!rect) return hide();

    const bounds = container.getBoundingClientRect();
    if (rect.top + rect.height < bounds.top || rect.top > bounds.bottom) return hide();

    overlay.style.display = 'block';
    overlay.style.left = `${Math.round(rect.left)}px`;
    overlay.style.top = `${Math.round(rect.top)}px`;
    overlay.style.height = `${Math.round(rect.height || 24)}px`;
    // Restart the blink so the caret is solid right after it moves.
    overlay.style.animation = 'none';
    void overlay.offsetWidth;
    overlay.style.animation = '';
    placeHint();
  }, [placeHint]);

  useLayoutEffect(() => { if (pendingVoice) placeHint(); }, [pendingVoice, placeHint]);

  // With an on-screen keyboard, the browser does not know the voice palette covers
  // the end of the lyrics: keep the line being typed above it.
  const keepCaretVisible = useCallback(() => {
    const container = containerRef.current;
    const overlay = caretOverlayRef.current;
    const el = editorRef.current;
    if (!container || !overlay || !el || document.activeElement !== el) return;
    const sel = window.getSelection();
    const pos = sel?.focusNode && el.contains(sel.focusNode) ? getCharOffset(el, sel.focusNode, sel.focusOffset) : null;
    if (pos === null) return;
    const range = rangeAtCharOffset(el, pos);
    const line = (range.startContainer instanceof Element ? range.startContainer : range.startContainer.parentElement)?.closest('[data-line]');
    const caret = overlay.style.display !== 'none' ? overlay.getBoundingClientRect() : line?.getBoundingClientRect();
    if (!caret) return;
    const area = container.getBoundingClientRect();
    const palette = document.querySelector('[data-voice-palette]')?.getBoundingClientRect().top ?? area.bottom;
    const below = caret.bottom + 8 - Math.min(area.bottom, palette);
    if (below > 0) container.scrollTop += below;
    else if (caret.top < area.top) container.scrollTop -= area.top - caret.top + 8;
  }, []);
  useEffect(() => {
    if (!keyboardOpen) return;
    const timer = setTimeout(() => { updateCaretOverlay(); keepCaretVisible(); }, 200); // after the palette has shrunk
    document.addEventListener('input', keepCaretVisible);
    return () => { clearTimeout(timer); document.removeEventListener('input', keepCaretVisible); };
  }, [keyboardOpen, keepCaretVisible, updateCaretOverlay]);

  // Track the caret on every selection change (mouse, touch and keyboard).
  useEffect(() => {
    const onSelectionChange = () => {
      const el = editorRef.current;
      const sel = window.getSelection();
      if (el && sel && sel.rangeCount > 0 && sel.focusNode && el.contains(sel.focusNode)) {
        setLastCaretPos(getCharOffset(el, sel.focusNode, sel.focusOffset));
      }
      updateCaretOverlay();
    };
    document.addEventListener('selectionchange', onSelectionChange);
    window.addEventListener('resize', updateCaretOverlay);
    window.addEventListener('scroll', updateCaretOverlay, true);
    return () => {
      document.removeEventListener('selectionchange', onSelectionChange);
      window.removeEventListener('resize', updateCaretOverlay);
      window.removeEventListener('scroll', updateCaretOverlay, true);
    };
  }, [updateCaretOverlay]);

  // Start with the caret at the end of the text so it is visible immediately.
  useEffect(() => {
    if (getLastCaretPos() === null) setLastCaretPos(lyricsText.length);
    return () => setLastCaretPos(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const el = editorRef.current;
    if (!el) { updateCaretOverlay(); return; }
    setEditorRef(el);
    const oldRaw = serializeEditor(el);
    const oldColors = Array.from(el.querySelectorAll('[data-word]'), n => n.getAttribute('data-color'));
    renderRawToDOM(el, parsedLines, tagPreviewMode);

    // After a voicing change, flash the words whose voice changed so the user
    // sees how far it reached. Voicing never changes the words themselves, so
    // old and new word lists line up one to one.
    if (takeVoiceFlashRequest()) {
      const spans = el.querySelectorAll('[data-word]');
      if (spans.length === oldColors.length) {
        spans.forEach((n, i) => { if (n.getAttribute('data-color') !== oldColors[i]) n.classList.add('lyrics-flash'); });
      }
    }

    // An explicit caret target (paste, voice inserted while typing) wins.
    const forced = takePendingCaret();
    if (forced !== null) {
      const p = Math.max(0, Math.min(forced, lyricsText.length));
      setLastCaretPos(p);
      if (document.activeElement === el) setCaretAtCharOffset(el, p);
    }

    // Otherwise keep the caret where it was relative to the text: if text was
    // inserted or removed at/before the caret (painting, section tags), shift it.
    const pos = forced === null ? getLastCaretPos() : null;
    if (pos !== null) {
      // Diff old vs new text as [common prefix][changed][common suffix].
      // Caret before the change: unchanged. Caret after it: shifted by the
      // length difference. Caret inside it: moved to the end of the new chunk.
      let prefix = 0;
      const max = Math.min(oldRaw.length, lyricsText.length);
      while (prefix < max && oldRaw[prefix] === lyricsText[prefix]) prefix++;
      let suffix = 0;
      while (suffix < max - prefix && oldRaw[oldRaw.length - 1 - suffix] === lyricsText[lyricsText.length - 1 - suffix]) suffix++;
      const oldChangeEnd = oldRaw.length - suffix;
      const newChangeEnd = lyricsText.length - suffix;
      let newPos: number;
      if (pos < prefix) newPos = pos;
      else if (pos >= oldChangeEnd) newPos = pos + (lyricsText.length - oldRaw.length);
      else newPos = newChangeEnd;
      newPos = Math.max(0, Math.min(newPos, lyricsText.length));
      setLastCaretPos(newPos);
      if (document.activeElement === el) setCaretAtCharOffset(el, newPos);
    }
    updateCaretOverlay();
    return () => setEditorRef(null);
  }, [parsedLines, tagPreviewMode, showRaw, lyricsText, updateCaretOverlay]);

  const handleRecord = async (trackId: string) => {
    if (isRecording) {
      stopRecording();
    } else {
      setSelectedTrackId(trackId);
      startRecording(trackId);
    }
  };

  const handleAnchorLine = (lineStartIndex: number) => {
    const tTag = `[T:${currentTime.toFixed(2)}] `;
    const currentRaw = editorRef.current ? serializeEditor(editorRef.current) : lyricsText;
    const newText = currentRaw.slice(0, lineStartIndex) + tTag + currentRaw.slice(lineStartIndex);
    setLyricsText(newText);
  };

  const insertSectionTag = (tagName: string) => {
    const tTag = `[${tagName}]`;
    const currentRaw = editorRef.current ? serializeEditor(editorRef.current) : lyricsText;
    let cursorPos = -1;
    const range = editorRef.current ? getSelectedCharRange(editorRef.current, false) : null;
    const lastPos = getLastCaretPos();
    if (range) {
      cursorPos = range.start;
    } else if (lastPos !== null) {
      cursorPos = Math.min(lastPos, currentRaw.length);
    }
    let newText: string;
    if (cursorPos >= 0) {
      // Insert the section tag on its own line ABOVE the caret's line,
      // leaving that line intact. The caret stays on the same text.
      const lineStart = cursorPos === 0 ? 0 : currentRaw.lastIndexOf('\n', cursorPos - 1) + 1;
      newText = currentRaw.slice(0, lineStart) + tTag + '\n' + currentRaw.slice(lineStart);
    } else {
      newText = tTag + '\n' + currentRaw;
    }
    setLyricsText(newText);
  };

  const handleAutoSync = () => {
    let newText = editorRef.current ? serializeEditor(editorRef.current) : lyricsText;
    let addedOffset = 0;
    parsedLines.forEach((line: any, i: number) => {
      if (line.time === null && line.elements.some((e: any) => e.type === 'word')) {
        const simulatedTime = (i * 2).toFixed(2);
        const tTag = `[T:${simulatedTime}] `;
        const insertPos = line.startIndex + addedOffset;
        newText = newText.slice(0, insertPos) + tTag + newText.slice(insertPos);
        addedOffset += tTag.length;
      }
    });
    const tagMap = buildTagColorMap(customTags);
    setLyricsText(cleanupLyrics(newText, tagMap));
  };

  // ── Waiting voice (one-mode voicing) ─────────────────────────────────────
  // A voice pressed in the palette waits in `pendingVoice`. The next tap on the
  // text places it (fill from that word to the next voice change; the eraser
  // removes the voice change there); typing or pasting inserts it where the new
  // text starts. One use, then it is cleared.
  const editorFocusedRef = useRef(false);
  const voiceTapRef = useRef<{ id: number; x: number; y: number; wasFocused: boolean } | null>(null);
  const pendingInsertRef = useRef<{ pos: number; voice: string } | null>(null);

  const placePendingVoice = (x: number, y: number, wasFocused: boolean) => {
    const el = editorRef.current;
    const state = useStore.getState();
    const voice = state.pendingVoice;
    if (!el || !voice) return;
    markFillerBreaks(el);
    const hit = hitTestVoiceTap(el, x, y);
    if (!hit) return; // tapped empty space: keep waiting
    const raw = serializeEditor(el);
    let newRaw: string;
    if (voice === ERASER) {
      if (hit.kind === 'section') return;
      newRaw = eraseVoiceChange(raw, hit.start, tagColorMap);
    } else {
      const target = hit.kind === 'word' ? hit : findNextWord(raw, hit.end);
      if (!target) return;
      newRaw = fillVoiceFrom(raw, target.start, target.end, voice, tagColorMap);
    }
    state.setPendingVoice(null);
    // A tap that only placed a voice must not leave the keyboard open.
    if (!wasFocused && document.activeElement === el) el.blur();
    if (newRaw !== raw) {
      requestVoiceFlash();
      setLyricsText(newRaw);
    }
  };

  // While a voice waits and the editor is not being typed in, a tap must not
  // raise the on-screen keyboard.
  useEffect(() => {
    const el = editorRef.current;
    if (!el) return;
    if (pendingVoice && document.activeElement !== el) el.setAttribute('inputmode', 'none');
    else el.removeAttribute('inputmode');
  }, [pendingVoice, showRaw]);

  // Safari focuses on the mouse events that follow a tap, whatever pointerdown does:
  // keep the keyboard closed when a tap only places a voice, and open while tools
  // and voices are pressed during typing.
  const voiceTapRunningRef = useRef(false);
  useEffect(() => {
    const el = editorRef.current;
    const onTouchEnd = (e: TouchEvent) => { if (voiceTapRunningRef.current && e.cancelable) e.preventDefault(); };
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as Element;
      const onVoiceTap = voiceTapRunningRef.current && !!el?.contains(target);
      const button = target.closest?.('button');
      const onTool = editorFocusedRef.current && !!button?.closest('[data-voice-palette], [data-lyrics-toolbar], aside') && button.title !== 'Add a combined voice';
      if (onVoiceTap || onTool) e.preventDefault();
    };
    el?.addEventListener('touchend', onTouchEnd, { passive: false });
    document.addEventListener('mousedown', onMouseDown, true);
    return () => {
      el?.removeEventListener('touchend', onTouchEnd);
      document.removeEventListener('mousedown', onMouseDown, true);
    };
  }, [showRaw]);

  const handleEditorPointerDown = (e: React.PointerEvent) => {
    if (e.isPrimary) voiceTapRunningRef.current = !!useStore.getState().pendingVoice;
    if (!useStore.getState().pendingVoice || !e.isPrimary) return;
    // Placing a voice: don't move the cursor, select text or focus the editor.
    e.preventDefault();
    voiceTapRef.current = { id: e.pointerId, x: e.clientX, y: e.clientY, wasFocused: editorFocusedRef.current };
  };

  const handleEditorPointerUp = (e: React.PointerEvent) => {
    const t = voiceTapRef.current;
    voiceTapRef.current = null;
    if (!t || t.id !== e.pointerId) return;
    if (Math.hypot(e.clientX - t.x, e.clientY - t.y) > 10) return; // a scroll, not a tap
    placePendingVoice(e.clientX, e.clientY, t.wasFocused);
  };

  // Typing: remember where the new text starts, then insert the waiting voice
  // there once the input (or IME composition) is done. Typed tags take effect
  // as soon as their closing "]" is typed. Native listeners: React's
  // onBeforeInput does not expose inputType.
  useEffect(() => {
    const el = editorRef.current;
    if (!el) return;
    const caretOffset = () => {
      const sel = window.getSelection();
      if (!sel || sel.rangeCount === 0 || !sel.focusNode || !el.contains(sel.focusNode)) return null;
      return getCharOffset(el, sel.focusNode, sel.focusOffset);
    };
    const onBeforeInput = (e: Event) => {
      const ie = e as InputEvent;
      const voice = useStore.getState().pendingVoice;
      if (!voice || voice === ERASER || !ie.inputType.startsWith('insert') || pendingInsertRef.current) return;
      const sel = window.getSelection();
      if (!sel || sel.rangeCount === 0) return;
      const r = sel.getRangeAt(0);
      pendingInsertRef.current = { pos: getCharOffset(el, r.startContainer, r.startOffset), voice };
    };
    // Once typing pauses, save it so the new words take their voice's colour.
    // Skipped (until the next input) when a re-render would disturb the user:
    // text selected, caret on an empty line, or a tag still being typed (the
    // parser drops an unclosed "[").
    let commitTimer: number | undefined;
    const cancelCommit = () => window.clearTimeout(commitTimer);
    const commitTyping = () => {
      const sel = window.getSelection();
      if (document.activeElement !== el || !sel || !sel.isCollapsed || pendingInsertRef.current) return;
      const before = caretOffset();
      if (before === null) return;
      const current = serializeEditor(el);
      const lineStart = before === 0 ? 0 : current.lastIndexOf('\n', before - 1) + 1;
      if (!current.slice(lineStart).split('\n', 1)[0].trim()) return;
      if (/\[[^\]\n]*(\n|$)/.test(current)) return;
      markFillerBreaks(el);
      const raw = serializeEditor(el);
      const state = useStore.getState();
      if (raw === state.lyricsText) return;
      const caret = caretOffset() ?? raw.length;
      setLastCaretPos(caret);
      state.setLyricsText(raw, caret);
    };
    const scheduleCommit = () => {
      cancelCommit();
      commitTimer = window.setTimeout(commitTyping, TYPING_COMMIT_MS);
    };
    const afterTyping = (data: string) => {
      scheduleCommit();
      const state = useStore.getState();
      const map = buildTagColorMap(state.customTags);
      const ins = pendingInsertRef.current;
      if (ins) {
        pendingInsertRef.current = null;
        state.setPendingVoice(null);
        const raw = serializeEditor(el);
        const caret = caretOffset() ?? raw.length;
        const { text, inserted } = insertVoiceAt(raw, ins.pos, ins.voice, map);
        if (text !== raw) {
          setPendingCaret(caret + inserted);
          state.setLyricsText(text);
        }
        return;
      }
      if (data.includes(']')) {
        const raw = serializeEditor(el);
        if (raw !== state.lyricsText) state.setLyricsText(raw, caretOffset() ?? raw.length);
      }
    };
    const onInput = (e: Event) => {
      const ie = e as InputEvent;
      if (ie.isComposing) { cancelCommit(); return; }
      afterTyping(ie.data ?? '');
    };
    const onCompositionEnd = (e: CompositionEvent) => afterTyping(e.data ?? '');
    el.addEventListener('beforeinput', onBeforeInput);
    el.addEventListener('input', onInput);
    el.addEventListener('compositionend', onCompositionEnd);
    el.addEventListener('compositionstart', cancelCommit);
    return () => {
      cancelCommit();
      el.removeEventListener('compositionstart', cancelCommit);
      el.removeEventListener('beforeinput', onBeforeInput);
      el.removeEventListener('input', onInput);
      el.removeEventListener('compositionend', onCompositionEnd);
    };
  }, [showRaw]);

  // Paste inside the editor arrives as plain text (formatting from the source
  // document is dropped), with the waiting voice in front of it if any.
  const handlePaste = (e: React.ClipboardEvent) => {
    const el = editorRef.current;
    if (!el) return;
    e.preventDefault();
    const text = normalizeLyricsText(e.clipboardData.getData('text/plain'));
    if (!text) return;
    const state = useStore.getState();
    const raw = serializeEditor(el);
    const range = getSelectedCharRange(el, false) ?? { start: raw.length, end: raw.length };
    let newRaw = raw.slice(0, range.start) + text + raw.slice(range.end);
    let caret = range.start + text.length;
    if (state.pendingVoice && state.pendingVoice !== ERASER) {
      const r = insertVoiceAt(newRaw, range.start, state.pendingVoice, tagColorMap);
      newRaw = r.text;
      caret += r.inserted;
      state.setPendingVoice(null);
    }
    if (newRaw === state.lyricsText) return;
    setPendingCaret(caret);
    setLyricsText(newRaw);
  };

  // ── Undo / redo ──────────────────────────────────────────────────────────
  // Uncommitted typing is saved first, so undo always steps back from what
  // is on screen.
  const flushEditor = () => {
    const el = editorRef.current;
    if (!el) return;
    const raw = serializeEditor(el);
    if (raw !== useStore.getState().lyricsText) setLyricsText(raw);
  };
  const handleUndo = () => { flushEditor(); undoLyrics(); };
  const handleRedo = () => { flushEditor(); redoLyrics(); };

  // Eraser: with text selected, removes the voice changes inside it; otherwise
  // it waits like a voice for a tap on a voice change.
  const eraserSelRef = useRef<{ start: number; end: number } | null>(null);
  const handleEraser = () => {
    const sel = eraserSelRef.current;
    eraserSelRef.current = null;
    const el = editorRef.current;
    const raw = el ? serializeEditor(el) : '';
    const r = sel ? expandRangeToWords(raw, sel.start, sel.end) : null;
    if (r && r.start < r.end) {
      const newRaw = dropRedundantVoicings(removeTagsInRange(raw, r.start, r.end, tagColorMap), tagColorMap);
      setPendingVoice(null);
      if (newRaw !== raw) { requestVoiceFlash(); setLyricsText(newRaw); }
      return;
    }
    setPendingVoice(pendingVoice === ERASER ? null : ERASER);
  };

  const handleBlur = useCallback(() => {
    if (!editorRef.current) return;
    markFillerBreaks(editorRef.current);
    const newRaw = serializeEditor(editorRef.current);
    // Also when unchanged: a tag left alone on the line being typed can now
    // move to its word (the store ignores the call if nothing changes).
    setLyricsText(newRaw);
    if (!newRaw.trim()) {
      setStartPanelDismissed(false);
      setPasteFallbackHint(false);
    }
  }, [setLyricsText]);

  const handleKeyDown = useCallback((e: React.KeyboardEvent) => {
    const state = useStore.getState();
    if (e.key === 'Escape' && state.pendingVoice) {
      e.preventDefault();
      state.setPendingVoice(null);
      return;
    }
    const mod = e.ctrlKey || e.metaKey;
    const isUndo = mod && !e.shiftKey && e.key.toLowerCase() === 'z';
    const isRedo = mod && ((e.shiftKey && e.key.toLowerCase() === 'z') || e.key.toLowerCase() === 'y');
    if (!isUndo && !isRedo) return;
    // While there is uncommitted typing, the browser's own undo handles it.
    const el = editorRef.current;
    if (el && serializeEditor(el) !== state.lyricsText) return;
    e.preventDefault();
    if (isUndo) state.undoLyrics(); else state.redoLyrics();
  }, []);

  // ── Start panel actions ──────────────────────────────────────────────────
  const hasRecordings = tracks.some(t => t.id !== 'metronome' && t.phrases.length > 0);
  const showStartPanel = !lyricsText.trim() && !startPanelDismissed && !showRaw;

  const focusEditorAtStart = () => {
    const el = editorRef.current;
    if (!el) return;
    el.focus();
    setCaretAtCharOffset(el, 0);
  };

  const startTyping = () => {
    setStartPanelDismissed(true);
    setPasteFallbackHint(false);
    focusEditorAtStart();
  };

  const loadLyrics = (text: string) => {
    const clean = normalizeLyricsText(text);
    if (!clean.trim()) return false;
    setLyricsText(clean);
    return true;
  };

  const handlePasteLyrics = async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (loadLyrics(text)) return;
    } catch {
      // Clipboard read refused or unsupported: fall back to a normal paste.
    }
    setPasteFallbackHint(true);
    setStartPanelDismissed(true);
    focusEditorAtStart();
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    loadLyrics(await file.text());
  };

  const handleTypeWhileListening = () => {
    if (!isPlaying) playPause?.();
    startTyping();
  };

  const startButtonClass = 'flex items-center gap-3 min-h-[72px] px-4 py-3 rounded-xl bg-zinc-800 hover:bg-zinc-700 active:bg-zinc-600 border border-zinc-700 text-left transition-colors';

  const cycleTagPreview = () => {
    const modes: TagPreviewMode[] = ['chip', 'hidden', 'full'];
    const idx = modes.indexOf(tagPreviewMode);
    setTagPreviewMode(modes[(idx + 1) % modes.length]);
  };

  const previewModeIcon = tagPreviewMode === 'hidden' ? <EyeOff size={btnIconSize} /> : tagPreviewMode === 'full' ? <List size={btnIconSize} /> : <Eye size={btnIconSize} />;

  return (
    <div className="h-full flex flex-col overflow-hidden bg-zinc-950 text-zinc-200">
      {/* Outside the scroll container, so it stays visible while the lyrics scroll.
          Always one row: nothing in it may wrap or change its height. */}
      <div data-lyrics-toolbar className="relative z-50 flex items-center gap-1 sm:gap-1.5 p-1.5 border-b border-zinc-800 bg-zinc-900 shrink-0">
        {sectionTags.some(Boolean) && (
          <div ref={sectionMenuRef} className="relative shrink-0">
            <button
              onPointerDown={(e) => e.preventDefault()}
              onClick={() => setShowSections(v => !v)}
              className={cn(toolBtnClass, "gap-1 px-2 text-xs font-bold", showSections ? "bg-zinc-700 text-zinc-100" : "bg-zinc-800 text-zinc-300 hover:bg-zinc-700")}
              style={{ height: toolBtnSize }}
              aria-haspopup="menu"
              aria-expanded={showSections}
              title="Insert a section above the cursor's line"
            >
              Section <ChevronDown size={14} />
            </button>
            {showSections && (
              <div role="menu" className="absolute left-0 top-full mt-1 min-w-full max-h-[65vh] overflow-y-auto flex flex-col gap-1 p-1 rounded-lg border border-zinc-700 bg-zinc-900 shadow-xl">
                {sectionTags.filter(Boolean).map((tag) => (
                  <button
                    key={tag}
                    role="menuitem"
                    onPointerDown={(e) => e.preventDefault()}
                    onClick={() => { insertSectionTag(tag); setShowSections(false); }}
                    className="shrink-0 px-3 text-left whitespace-nowrap rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-200 text-xs font-bold transition-colors"
                    style={{ height: toolBtnSize }}
                  >
                    {tag}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
        <button
          onPointerDown={(e) => { e.preventDefault(); eraserSelRef.current = captureEditorSelection(); }}
          onClick={handleEraser}
          className={cn(toolBtnClass, pendingVoice === ERASER ? "bg-yellow-500/20 text-yellow-300 animate-pulse" : "bg-zinc-800 text-zinc-400 hover:bg-zinc-700")}
          style={toolBtnBox}
          title="Eraser: tap a voice change to remove it, or select text first"
        >
          <Eraser size={btnIconSize} />
        </button>
        <button
          onPointerDown={(e) => e.preventDefault()}
          onClick={handleUndo}
          disabled={lyricsUndo.length === 0}
          className={cn(toolBtnClass, "bg-zinc-800 text-zinc-400 hover:bg-zinc-700 disabled:opacity-30")}
          style={toolBtnBox}
          title="Undo (Ctrl+Z)"
        >
          <Undo2 size={btnIconSize} />
        </button>
        <button
          onPointerDown={(e) => e.preventDefault()}
          onClick={handleRedo}
          disabled={lyricsRedo.length === 0}
          className={cn(toolBtnClass, "bg-zinc-800 text-zinc-400 hover:bg-zinc-700 disabled:opacity-30")}
          style={toolBtnBox}
          title="Redo (Ctrl+Shift+Z)"
        >
          <Redo2 size={btnIconSize} />
        </button>

        <div className="flex-1" />
        <button
          onClick={cycleTagPreview}
          className={cn(toolBtnClass, "bg-zinc-800 text-zinc-400 hover:bg-zinc-700")}
          style={toolBtnBox}
          title={`Tags: ${tagPreviewMode}`}
        >
          {previewModeIcon}
        </button>
        <button
          onClick={() => setShowRaw(v => !v)}
          className={cn(toolBtnClass, "font-mono text-[11px] font-bold", showRaw ? "bg-yellow-500/20 text-yellow-400" : "bg-zinc-800 text-zinc-500 hover:bg-zinc-700")}
          style={toolBtnBox}
          title="Toggle RAW view"
        >
          RAW
        </button>
        <button
          onClick={handleAutoSync}
          className={cn(toolBtnClass, "bg-zinc-800 text-zinc-400 hover:bg-zinc-700")}
          style={toolBtnBox}
          title="Auto-sync time tags"
        >
          <Wand2 size={btnIconSize} />
        </button>
      </div>

      {/* Waiting-voice hint: floats over the lyrics, so nothing moves when a voice
          is pressed. Taps go through it to the words below, except on its X.
          placeHint() keeps it away from the cursor. */}
      {pendingVoice && (
        <div className="relative z-[45] h-0 shrink-0 pointer-events-none">
          <div
            ref={hintRef}
            role="status"
            className="absolute left-1/2 -translate-x-1/2 w-max max-w-[95%] flex items-center pl-3 rounded-full border border-yellow-500/40 bg-zinc-900/90 text-yellow-300 text-xs font-bold shadow-xl"
            style={{ top: HINT_MARGIN }}
          >
            <span className="truncate">
              {pendingVoice === ERASER ? 'Tap a voice change to remove it' : `Tap where ${getTagLongLabel(pendingVoice)} starts, or type`}
            </span>
            <button
              onPointerDown={(e) => e.preventDefault()}
              onClick={() => setPendingVoice(null)}
              className="pointer-events-auto shrink-0 flex items-center justify-center rounded-full hover:bg-yellow-500/20"
              style={{ width: 36, height: 36 }}
              title="Cancel (Esc)"
            >
              <X size={16} />
            </button>
          </div>
        </div>
      )}

      <div
        ref={containerRef}
        className="flex-1 flex flex-row overflow-y-auto relative scroll-smooth min-w-0 min-h-0"
      >
        <VerticalHeatmap scrollContainerRef={containerRef} />

        <div className="w-8 md:w-10 border-l border-r border-zinc-800 flex flex-col shrink-0 bg-zinc-950 relative">
          {parsedLines.map((line: any, idx: number) => (
            <button key={`anchor-${idx}`}
              onPointerDown={(e) => { e.stopPropagation(); handleAnchorLine(line.startIndex); }}
              className={cn("w-full flex items-center justify-center transition-colors relative group",
                lyricsViewMode === 'scaled' ? "absolute min-w-full" : "h-[1.5rem]"
              )}
              style={lyricsViewMode === 'scaled' && line.time !== null ? { top: `${line.time * PIXELS_PER_SECOND}px`, marginTop: '-0.75rem' } : {}}
              title="Anchor line to current playback time"
            >
              <Anchor size={12} className={cn("transition-opacity", line.time !== null ? "opacity-100" : "opacity-20 group-hover:opacity-100 text-zinc-600")} />
            </button>
          ))}
          <div className="absolute bottom-2 left-0 right-0 flex justify-center">
            <button
              onClick={() => setLyricsViewMode(lyricsViewMode === 'scaled' ? 'fixed' : 'scaled')}
              className={cn(
                "p-0.5 px-1 rounded text-[8px] font-bold transition-colors",
                lyricsViewMode === 'scaled' ? "bg-yellow-500/10 text-yellow-500 border border-yellow-500/20" : "bg-zinc-800 text-zinc-400 hover:bg-zinc-700"
              )}
              title="Toggle Scaled vs Fixed layout"
            >
              {lyricsViewMode === 'scaled' ? 'Scaled' : 'Fixed'}
            </button>
          </div>
        </div>

        <div className="flex-1 relative max-w-4xl">
          {showStartPanel && (
            <div className="max-w-xl mx-auto mt-8 px-4">
              <div className="text-zinc-400 text-sm text-center mb-4">How do you want to add the lyrics?</div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <button onClick={handlePasteLyrics} className={startButtonClass}>
                  <ClipboardPaste size={28} className="shrink-0 text-zinc-300" />
                  <span>
                    <span className="block text-sm font-semibold text-zinc-100">Paste lyrics</span>
                    <span className="block text-[11px] text-zinc-400">From a document, website or message</span>
                  </span>
                </button>
                <button onClick={startTyping} className={startButtonClass}>
                  <Keyboard size={28} className="shrink-0 text-zinc-300" />
                  <span>
                    <span className="block text-sm font-semibold text-zinc-100">Type lyrics</span>
                    <span className="block text-[11px] text-zinc-400">Start with an empty page</span>
                  </span>
                </button>
                <button onClick={() => fileInputRef.current?.click()} className={startButtonClass}>
                  <FileUp size={28} className="shrink-0 text-zinc-300" />
                  <span>
                    <span className="block text-sm font-semibold text-zinc-100">Import text file</span>
                    <span className="block text-[11px] text-zinc-400">A .txt file on this device</span>
                  </span>
                </button>
                {hasRecordings && playPause && (
                  <button onClick={handleTypeWhileListening} className={startButtonClass}>
                    <Headphones size={28} className="shrink-0 text-zinc-300" />
                    <span>
                      <span className="block text-sm font-semibold text-zinc-100">Type while listening</span>
                      <span className="block text-[11px] text-zinc-400">Plays the recording while you type</span>
                    </span>
                  </button>
                )}
              </div>
              <div className="text-zinc-500 text-[11px] text-center mt-4 leading-relaxed">
                Voices: type tags like [S] or [Alto] as you write, or tap a voice in the palette and then a word.
              </div>
              <input ref={fileInputRef} type="file" accept=".txt,text/plain" className="hidden" onChange={handleImportFile} />
            </div>
          )}
          {pasteFallbackHint && !lyricsText.trim() && (
            <div className="text-zinc-400 text-[11px] text-center mt-4 px-4">
              Paste here with Ctrl+V (⌘V), or long-press the page and choose Paste.
            </div>
          )}

          {showRaw ? (
            <pre className="w-full font-mono text-[11px] leading-relaxed p-6 whitespace-pre-wrap break-all text-zinc-400 outline-none select-text" style={{ ...endSpace, minHeight: `${Math.max(duration * PIXELS_PER_SECOND, 200)}px` }}>
              {lyricsText || '(empty)'}
            </pre>
          ) : (
          <div
            ref={editorRef}
            contentEditable
            suppressContentEditableWarning
            className={cn(
              "w-full font-serif outline-none cursor-text select-text whitespace-pre-wrap p-6",
              lyricsViewMode === 'scaled' ? "h-full" : ""
            )}
            style={{ caretColor: 'transparent', ...endSpace, ...(lyricsViewMode === 'scaled' ? { minHeight: `${duration * PIXELS_PER_SECOND}px` } : {}) }}
            onPointerDown={handleEditorPointerDown}
            onPointerUp={handleEditorPointerUp}
            onPointerCancel={() => { voiceTapRef.current = null; }}
            onPaste={handlePaste}
            onFocus={() => { editorFocusedRef.current = true; setStartPanelDismissed(true); updateCaretOverlay(); }}
            onBlur={() => { editorFocusedRef.current = false; handleBlur(); updateCaretOverlay(); }}
            onKeyDown={handleKeyDown}
          />
          )}
          <div ref={caretOverlayRef} aria-hidden className="lyrics-caret" style={{ display: 'none' }} />
        </div>
      </div>
    </div>
  );
};
