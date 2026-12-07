import type { ParsedLine, TagPreviewMode } from './lyricsCore';
import { expandCaretToWord } from './lyricsCore';
import { TAG_COLOR_MAP, getContrastColor, getTagLabel } from './utils';

interface ZoneGroup { colorId: string; elements: ParsedLine['elements'] }

function buildVoiceZones(elements: ParsedLine['elements']): ZoneGroup[] {
  const zones: ZoneGroup[] = [];
  let current: ZoneGroup | null = null;

  const flush = () => {
    if (current && current.elements.length > 0) {
      zones.push(current);
      current = null;
    }
  };

  for (const el of elements) {
    if (el.type === 'section-tag' || el.type === 'time-tag') {
      flush();
      zones.push({ colorId: 'none', elements: [el] });
      continue;
    }
    const effectiveColor = el.colorId || 'transparent';
    if (!current) {
      current = { colorId: effectiveColor, elements: [el] };
    } else if (effectiveColor === current.colorId) {
      current.elements.push(el);
    } else {
      flush();
      current = { colorId: effectiveColor, elements: [el] };
    }
  }
  flush();
  return zones;
}

function renderElement(el: ParsedLine['elements'][0], tagPreviewMode: TagPreviewMode): Node {
  if (el.type === 'time-tag') {
    const span = document.createElement('span');
    span.setAttribute('data-raw', el.text);
    span.style.cssText = 'display:none';
    return span;
  }

  if (el.type === 'voice-tag') {
    const span = document.createElement('span');
    span.setAttribute('data-raw', el.text);
    span.setAttribute('data-voice-tag', '');
    span.setAttribute('data-start', String(el.startChar));
    span.setAttribute('data-end', String(el.endChar));
    span.contentEditable = 'false';
    const bg = el.colorId || TAG_COLOR_MAP[el.text] || 'transparent';
    if (tagPreviewMode === 'hidden') {
      span.style.cssText = 'display:none';
    } else if (tagPreviewMode === 'chip') {
      const label = getTagLabel(el.text);
      span.textContent = label;
      span.style.cssText = `display:inline-flex;align-items:center;padding:0 6px;border-radius:4px;font-size:11px;font-weight:700;line-height:1.4;cursor:default;background:${bg};color:${getContrastColor(bg)};margin:0 1px;`;
    } else {
      span.textContent = el.text;
      span.style.cssText = `display:inline;cursor:default;color:${bg};`;
    }
    return span;
  }

  if (el.type === 'section-tag') {
    // Ordinary editable text, brackets included (faint), so the cursor can be
    // placed in it. No data-raw: it serializes from what is typed. Inline, not
    // block: Enter would split a block inside the line instead of the line.
    // (Past: a locked element without brackets that the cursor skipped.)
    const span = document.createElement('span');
    const bracket = (text: string) => {
      const b = document.createElement('span');
      b.textContent = text;
      b.style.opacity = '0.45';
      return b;
    };
    span.append(bracket('['), el.text.slice(1, -1), bracket(']'));
    span.className = 'section-tag text-[10px] font-bold text-zinc-500 italic tracking-[0.15em]';
    span.setAttribute('data-start', String(el.startChar));
    span.setAttribute('data-end', String(el.endChar));
    return span;
  }

  if (el.type === 'word') {
    const span = document.createElement('span');
    span.textContent = el.text;
    const bg = el.colorId || 'transparent';
    if (bg !== 'transparent') {
      span.style.backgroundColor = bg;
      span.style.color = getContrastColor(bg);
    }
    span.className = 'inline-block transition-colors text-sm md:text-base h-[1.5rem] leading-[1.5rem] align-top';
    // Position in the raw text and voice, for Paint-mode hit-testing and the
    // "what changed" flash. Not data-raw, so serialization is unaffected.
    span.setAttribute('data-word', '');
    span.setAttribute('data-start', String(el.startChar));
    span.setAttribute('data-end', String(el.endChar));
    span.setAttribute('data-color', bg);
    return span;
  }

  if (el.type === 'space') {
    if (el.colorId && el.colorId !== 'transparent') {
      const span = document.createElement('span');
      span.textContent = el.text;
      span.className = 'inline-block transition-colors h-[1.5rem] leading-[1.5rem] align-top';
      span.style.cssText = `background:${el.colorId};white-space:pre;`;
      return span;
    }
    return document.createTextNode(el.text);
  }

  return document.createTextNode('');
}

/**
 * Left-edge colour bar showing the voice(s) of a line's words, so voices are
 * visible at a glance in every tag view (split top-to-bottom when a line
 * changes voice). Lines without voiced words get a transparent bar to keep
 * the text aligned.
 */
function applyVoiceBar(lineDiv: HTMLElement, line: ParsedLine): void {
  const colors: string[] = [];
  for (const el of line.elements) {
    if (el.type !== 'word') continue;
    const c = el.colorId && el.colorId !== 'transparent' ? el.colorId : 'transparent';
    if (colors[colors.length - 1] !== c) colors.push(c);
  }
  lineDiv.style.paddingLeft = '6px';
  if (colors.length === 0 || colors.every(c => c === 'transparent')) {
    lineDiv.style.borderLeft = '3px solid transparent';
    return;
  }
  if (colors.length === 1) {
    lineDiv.style.borderLeft = `3px solid ${colors[0]}`;
    return;
  }
  const step = 100 / colors.length;
  const stops = colors.map((c, i) => `${c} ${i * step}% ${(i + 1) * step}%`).join(', ');
  lineDiv.style.borderLeft = '3px solid';
  lineDiv.style.borderImage = `linear-gradient(to bottom, ${stops}) 1`;
}

/**
 * Placeholder that lets the cursor stand on a line without text. Browsers skip
 * a line element with nothing in it. data-raw="" → not part of the lyrics text.
 */
function fillerBreak(): HTMLElement {
  const br = document.createElement('br');
  br.setAttribute('data-raw', '');
  return br;
}

export function renderRawToDOM(container: HTMLElement, parsedLines: ParsedLine[], tagPreviewMode: TagPreviewMode): void {
  const frag = document.createDocumentFragment();

  for (const line of parsedLines) {
    if (line.elements.length === 0) {
      const emptyDiv = document.createElement('div');
      emptyDiv.setAttribute('data-line', String(line.id));
      emptyDiv.className = 'w-full leading-[1.5rem] min-h-[1.5rem]';
      emptyDiv.style.paddingLeft = '6px';
      emptyDiv.style.borderLeft = '3px solid transparent';
      emptyDiv.appendChild(fillerBreak());
      frag.appendChild(emptyDiv);
      continue;
    }

    const lineDiv = document.createElement('div');
    lineDiv.setAttribute('data-line', String(line.id));
    lineDiv.className = 'w-full leading-[1.5rem] min-h-[1.5rem]';
    applyVoiceBar(lineDiv, line);

    const zones = buildVoiceZones(line.elements);
    let hasContent = false;

    for (const zone of zones) {
      if (zone.colorId === 'none' || zone.colorId === 'transparent') {
        for (const el of zone.elements) {
          lineDiv.appendChild(renderElement(el, tagPreviewMode));
          hasContent = true;
        }
      } else {
        const wrapper = document.createElement('span');
        wrapper.className = 'inline voice-zone';
        wrapper.style.cssText = `background:${zone.colorId};color:${getContrastColor(zone.colorId)};`;
        for (const el of zone.elements) {
          const child = renderElement(el, tagPreviewMode);
          if (child instanceof HTMLElement && child.hasAttribute('data-raw')) {
            child.style.cssText += `;background:${zone.colorId};color:${getContrastColor(zone.colorId)};`;
          }
          wrapper.appendChild(child);
          hasContent = true;
        }
        lineDiv.appendChild(wrapper);
      }
    }

    // Lines with only time/voicing tags have no text for the cursor either.
    if (line.elements.every(el => el.type === 'time-tag' || el.type === 'voice-tag')) lineDiv.appendChild(fillerBreak());

    if (hasContent) frag.appendChild(lineDiv);
  }

  container.innerHTML = '';
  container.appendChild(frag);
}

// Browsers type spaces into contenteditable as non-breaking spaces (e.g. after
// a chip or at the end of a line). The lyrics text always uses plain spaces;
// same length, so char offsets are unaffected. (Past: the parser dropped
// U+00A0, so the next re-render glued words together: "[S] z" → "[S]z".)
const plainSpaces = (t: string) => t.replace(/\u00a0/g, ' ');

function serializeNode(node: Node): string {
  let text = '';
  for (const child of node.childNodes) {
    if (child.nodeType === Node.TEXT_NODE) {
      text += plainSpaces(child.nodeValue ?? '');
    } else if (child instanceof HTMLElement) {
      if (child.hasAttribute('data-raw')) {
        text += child.getAttribute('data-raw') ?? '';
      } else if (child.tagName === 'BR') {
        text += '\n';
      } else {
        text += serializeNode(child);
      }
    }
  }
  return text;
}

/**
 * Mark the filler <br> browsers keep at the end of a line (new empty lines,
 * trailing spaces) as not being text, so it does not serialize as an extra
 * newline. It stays in the DOM: the cursor needs it on empty lines.
 */
export function markFillerBreaks(root: HTMLElement): void {
  for (const line of Array.from(root.children)) {
    if (line.tagName !== 'DIV') continue;
    let last: Node | null = line.lastChild;
    while (last instanceof HTMLElement && last.tagName !== 'BR' && !last.hasAttribute('data-raw')) last = last.lastChild;
    if (last instanceof HTMLElement && last.tagName === 'BR') last.setAttribute('data-raw', '');
    // Lines created by the browser must survive serialization when empty.
    if (!line.hasAttribute('data-line')) line.setAttribute('data-line', '');
  }
}

export function serializeEditor(root: HTMLElement): string {
  let text = '';
  let first = true;
  for (const child of root.childNodes) {
    let s = '';
    if (child.nodeType === Node.TEXT_NODE) {
      s = plainSpaces(child.nodeValue ?? '');
    } else if (child instanceof HTMLElement) {
      s = serializeNode(child);
    }
    if (s || (child instanceof HTMLElement && child.hasAttribute('data-line'))) {
      if (!first) text += '\n';
      text += s;
      first = false;
    }
  }
  return text;
}

/**
 * Character offset (in serializeEditor() coordinates) of a DOM boundary point.
 * Computed by serializing everything from the start of the editor up to the
 * point, so it is consistent with serializeEditor by construction — including
 * carets whose container is a line <div>, empty lines, <br>s and tag spans.
 */
export function getCharOffset(root: HTMLElement, node: Node, offset: number): number {
  const r = document.createRange();
  r.setStart(root, 0);
  try {
    r.setEnd(node, offset);
  } catch {
    return 0;
  }
  const holder = document.createElement('div');
  holder.appendChild(r.cloneContents());
  let len = serializeEditor(holder).length;
  // A boundary right at the start of a line element produces an empty clone of
  // that line, which serializeEditor skips unless it carries data-line.
  // Account for the newline that line will be preceded by.
  const last = holder.lastChild;
  if (last instanceof HTMLElement && !last.hasAttribute('data-line') && !serializeNode(last) && holder.childNodes.length > 1) {
    len += 1;
  }
  return len;
}

/** Inverse of getCharOffset: DOM boundary point for a serialized char offset. */
function findBoundaryAtOffset(root: HTMLElement, pos: number): { node: Node; offset: number } {
  let remaining = pos;
  let first = true;
  for (const child of root.childNodes) {
    const s = child.nodeType === Node.TEXT_NODE ? plainSpaces(child.nodeValue ?? '') : child instanceof HTMLElement ? serializeNode(child) : '';
    if (!s && !(child instanceof HTMLElement && child.hasAttribute('data-line'))) continue;
    if (!first) {
      if (remaining === 0) break; // end of previous line
      remaining -= 1; // newline between lines
    }
    first = false;
    if (remaining <= s.length) {
      if (child.nodeType === Node.TEXT_NODE) return { node: child, offset: remaining };
      return findInNode(child, remaining);
    }
    remaining -= s.length;
  }
  return { node: root, offset: root.childNodes.length };
}

function findInNode(node: Node, pos: number): { node: Node; offset: number } {
  let remaining = pos;
  for (let i = 0; i < node.childNodes.length; i++) {
    const c = node.childNodes[i];
    if (c.nodeType === Node.TEXT_NODE) {
      const len = (c.nodeValue ?? '').length;
      if (remaining <= len) return { node: c, offset: remaining };
      remaining -= len;
    } else if (c instanceof HTMLElement) {
      const isAtom = c.tagName === 'BR' || c.hasAttribute('data-raw');
      const len = c.hasAttribute('data-raw') ? (c.getAttribute('data-raw') ?? '').length : c.tagName === 'BR' ? 1 : serializeNode(c).length;
      if (isAtom) {
        if (remaining === 0) return { node, offset: i };       // before the tag/br
        if (remaining < len) return { node, offset: i + 1 };   // inside a tag → after it
        remaining -= len;
      } else {
        if (remaining <= len) return findInNode(c, remaining);
        remaining -= len;
      }
    }
  }
  return { node, offset: node.childNodes.length };
}

/** Collapsed DOM Range at a serialized char offset (does not touch the selection). */
export function rangeAtCharOffset(root: HTMLElement, pos: number): Range {
  const { node, offset } = findBoundaryAtOffset(root, Math.max(0, pos));
  const r = document.createRange();
  r.setStart(node, offset);
  r.collapse(true);
  return r;
}

/** Move the real selection to a serialized char offset. */
export function setCaretAtCharOffset(root: HTMLElement, pos: number): void {
  const sel = window.getSelection();
  if (!sel) return;
  sel.removeAllRanges();
  sel.addRange(rangeAtCharOffset(root, pos));
}

// Last known caret position (serialized char offset) inside the editor.
// Kept up to date by LyricsBuilder on every selection change so painting and
// section-tag insertion still work after focus moves to a toolbar button.
let _lastCaretPos: number | null = null;
export function setLastCaretPos(pos: number | null) { _lastCaretPos = pos; }
export function getLastCaretPos() { return _lastCaretPos; }

export function getSelectedCharRange(root: HTMLElement, expandWords = true): { start: number; end: number } | null {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return null;

  const range = sel.getRangeAt(0);
  if (!root.contains(range.commonAncestorContainer)) return null;

  let start = getCharOffset(root, range.startContainer, range.startOffset);
  let end = range.collapsed ? start : getCharOffset(root, range.endContainer, range.endOffset);

  if (expandWords && start === end) {
    ({ start, end } = expandCaretToWord(serializeEditor(root), start));
  }

  return { start, end };
}

// Module-level editor ref
let _editorRef: HTMLElement | null = null;

export function setEditorRef(el: HTMLElement | null) { _editorRef = el; }
export function getEditorRef() { return _editorRef; }

// Explicit caret target for the next re-render (e.g. end of pasted text). When
// set, LyricsBuilder uses it instead of the prefix/suffix diff.
let _pendingCaret: number | null = null;
export function setPendingCaret(pos: number | null) { _pendingCaret = pos; }
export function takePendingCaret(): number | null { const p = _pendingCaret; _pendingCaret = null; return p; }

// Set by a voicing change so the next re-render flashes the words whose voice changed.
let _flashRequested = false;
export function requestVoiceFlash() { _flashRequested = true; }
export function takeVoiceFlashRequest(): boolean { const f = _flashRequested; _flashRequested = false; return f; }

/**
 * The editor's current non-collapsed selection (serialized offsets), or null.
 * Read on pointer-down of a palette button, before the press can move focus or
 * clear the selection.
 */
export function captureEditorSelection(): { start: number; end: number } | null {
  if (!_editorRef) return null;
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return null;
  const range = sel.getRangeAt(0);
  if (!_editorRef.contains(range.commonAncestorContainer)) return null;
  const start = getCharOffset(_editorRef, range.startContainer, range.startOffset);
  const end = getCharOffset(_editorRef, range.endContainer, range.endOffset);
  return start < end ? { start, end } : null;
}

/** Serialized char offset under a screen point, or null if outside the editor. */
export function charOffsetFromPoint(root: HTMLElement, x: number, y: number): number | null {
  const doc = document as Document & {
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
    caretRangeFromPoint?: (x: number, y: number) => Range | null;
  };
  let node: Node | null = null;
  let offset = 0;
  if (doc.caretPositionFromPoint) {
    const p = doc.caretPositionFromPoint(x, y);
    if (p) { node = p.offsetNode; offset = p.offset; }
  } else if (doc.caretRangeFromPoint) {
    const r = doc.caretRangeFromPoint(x, y);
    if (r) { node = r.startContainer; offset = r.startOffset; }
  }
  if (!node || !root.contains(node)) return null;
  return getCharOffset(root, node, offset);
}

export type VoiceHit =
  | { kind: 'word'; start: number; end: number }
  | { kind: 'section'; start: number; end: number }
  | { kind: 'voice-tag'; start: number; end: number };

/**
 * What a tap that places a waiting voice is on. A word → that word. A section
 * header or voice chip → that tag. Anywhere else (spaces, line ends) → the
 * caret rule: inside/touching a word → that word, else the next word on the line.
 */
export function hitTestVoiceTap(root: HTMLElement, x: number, y: number): VoiceHit | null {
  // Offsets are measured in the live DOM: data-start/data-end date from the last
  // render and are wrong once something has been typed. (Past: they were used
  // directly, so a voice placed right after typing landed in the wrong place.)
  const el = document.elementFromPoint(x, y);
  if (el && root.contains(el)) {
    const tagged = el.closest('[data-start]');
    if (tagged instanceof HTMLElement && root.contains(tagged)) {
      const parent = tagged.parentNode!;
      const start = getCharOffset(root, parent, Array.prototype.indexOf.call(parent.childNodes, tagged));
      const end = start + (tagged.getAttribute('data-raw') ?? serializeNode(tagged)).length;
      // A word span that was typed in may hold several words: use the caret rule.
      const edited = end - start !== Number(tagged.getAttribute('data-end')) - Number(tagged.getAttribute('data-start'));
      if (tagged.hasAttribute('data-word') && !edited) return { kind: 'word', start, end };
      // After Enter in a header, the browser's new line is a copy of it: only a whole tag counts.
      if (tagged.classList.contains('section-tag') && /^\[[^[\]\n]+\]$/.test(serializeNode(tagged).trim())) return { kind: 'section', start, end };
      if (tagged.hasAttribute('data-voice-tag')) return { kind: 'voice-tag', start, end };
    }
  }
  const pos = charOffsetFromPoint(root, x, y);
  if (pos === null) return null;
  const raw = serializeEditor(root);
  const { start, end } = expandCaretToWord(raw, Math.min(pos, raw.length));
  return start < end ? { kind: 'word', start, end } : null;
}
