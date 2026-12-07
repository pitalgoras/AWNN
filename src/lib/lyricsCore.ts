import { TAG_COLOR_MAP } from './utils';
import { normalizeVoicingTag } from './lyricsFormat';
import type { VoiceTag } from './utils';

/** Palette value for the eraser tool (never written into the text). */
export const ERASER = 'eraser';

export type TagPreviewMode = 'hidden' | 'chip' | 'full';

export interface ParsedElement {
  type: 'time-tag' | 'voice-tag' | 'section-tag' | 'word' | 'space';
  text: string;
  startChar: number;
  endChar: number;
  colorId?: string;
  time?: number;
}

export interface ParsedLine {
  id: number;
  time: number | null;
  elements: ParsedElement[];
  startIndex: number;
  endIndex: number;
}

export function buildTagColorMap(customTags: VoiceTag[]): Record<string, string> {
  const map: Record<string, string> = { ...TAG_COLOR_MAP };
  for (const ct of customTags) {
    map[ct.id] = ct.color;
  }
  return map;
}

export function isVoicingTag(tagText: string, tagColorMap: Record<string, string>): boolean {
  return tagColorMap[tagText] !== undefined;
}

// Any other [text] on one line is a voicing (if known) or a section header. A
// bracket without a partner is a word, so no typed character is ever dropped.
// (Past: names with accents, digits first or punctuation lost their brackets.)
const TOKENIZE_RE = /(\[T:\d+(\.\d+)?\])|(\[(ALL|S|A|T|B|Acc|S[+&]A|T[+&]B)\])|(\[(?=[^[\]\n]*\S)[^[\]\n]+\])|(\n)|([^\s[\]]+|[[\]])|([ \t\u00a0]+)/g;

export function parseLyrics(text: string, tagColorMap: Record<string, string>): ParsedLine[] {
  const list: ParsedLine[] = [];
  let currentLine: ParsedLine = { id: 0, time: null, elements: [], startIndex: 0, endIndex: 0 };
  let currentVoiceColor = 'transparent';
  let charIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = TOKENIZE_RE.exec(text)) !== null) {
    const matchText = match[0];
    const startChar = match.index;
    const endChar = match.index + matchText.length;

    if (match[1]) {
      const timeMatch = match[1].match(/\[T:(\d+(\.\d+)?)\]/);
      if (timeMatch) currentLine.time = parseFloat(timeMatch[1]);
      currentLine.elements.push({ type: 'time-tag', text: matchText, startChar, endChar, time: currentLine.time ?? undefined });
    } else if (match[3]) {
      const vId = tagColorMap[match[0]];
      if (vId) currentVoiceColor = vId;
      currentLine.elements.push({ type: 'voice-tag', text: matchText, startChar, endChar, colorId: currentVoiceColor });
    } else if (match[5]) {
      const normalizedTag = normalizeVoicingTag(matchText);
      const vId = tagColorMap[normalizedTag];
      if (vId) {
        currentVoiceColor = vId;
        currentLine.elements.push({ type: 'voice-tag', text: normalizedTag, startChar, endChar, colorId: currentVoiceColor });
      } else {
        currentLine.elements.push({ type: 'section-tag', text: matchText, startChar, endChar });
      }
    } else if (match[6]) {
      currentLine.endIndex = endChar;
      list.push(currentLine);
      currentLine = { id: list.length, time: null, elements: [], startIndex: endChar, endIndex: 0 };
    } else if (match[7]) {
      currentLine.elements.push({ type: 'word', text: matchText, startChar, endChar, colorId: currentVoiceColor });
    } else if (match[8]) {
      currentLine.elements.push({ type: 'space', text: matchText, startChar, endChar, colorId: currentVoiceColor });
    }
    charIndex = endChar;
  }

  currentLine.endIndex = charIndex;
  list.push(currentLine);

  return list;
}

function isVoicingTagText(tag: string, tagColorMap: Record<string, string>): boolean {
  return isVoicingTag(tag, tagColorMap) || isVoicingTag(normalizeVoicingTag(tag), tagColorMap);
}

/**
 * Last VOICING tag before `position`. Section tags ([Chorus], [Outro]…) and
 * time tags ([T:12.5]) are ignored — they are not voicings. (Past: any
 * bracketed tag matched, so painting the first word after a section header
 * replaced the header with the voicing and re-inserted it after the word.)
 */
export function findPrevTag(raw: string, position: number, tagColorMap: Record<string, string>): { tag: string; index: number } | null {
  const before = raw.slice(0, position);
  const re = /\[[^\]]+\]/g;
  let m: RegExpExecArray | null;
  let last: { tag: string; index: number } | null = null;
  while ((m = re.exec(before)) !== null) {
    if (isVoicingTagText(m[0], tagColorMap)) last = { tag: m[0], index: m.index };
  }
  return last;
}

/**
 * Expand a collapsed caret position to the word it should paint.
 * - Caret touching/inside a word (non-space char immediately before it): that word.
 * - Caret in whitespace (or at line start): the next word on the same line,
 *   skipping spaces/tabs and bracketed tags.
 * - No word available: returns the collapsed caret unchanged.
 */
export function expandCaretToWord(raw: string, pos: number): { start: number; end: number } {
  const before = raw.slice(0, pos);
  const touching = before.match(/(\S+)$/);
  if (touching) {
    const after = raw.slice(pos).match(/^(\S+)/);
    return { start: pos - touching[1].length, end: pos + (after ? after[1].length : 0) };
  }
  let i = pos;
  while (i < raw.length && raw[i] !== '\n') {
    if (raw[i] === ' ' || raw[i] === '\t') { i++; continue; }
    if (raw[i] === '[') {
      const close = raw.indexOf(']', i);
      if (close === -1) break;
      i = close + 1;
      continue;
    }
    const start = i;
    while (i < raw.length && /\S/.test(raw[i])) i++;
    return { start, end: i };
  }
  return { start: pos, end: pos };
}

/**
 * Invariant: a voicing never changes without at least one word assigned to it.
 * When two voicing tags follow each other with no word in between (only
 * whitespace, newlines, time tags or section tags), the earlier one is removed —
 * the last voicing wins. Non-voicing tags are kept. A trailing voicing tag at
 * the very end (waiting for the next typed word) is kept.
 */
export function collapseEmptyVoicings(raw: string, tagColorMap: Record<string, string>): string {
  const remove: { start: number; end: number }[] = [];
  let pending: { start: number; end: number } | null = null;
  let i = 0;
  while (i < raw.length) {
    const ch = raw[i];
    if (ch === '[') {
      const close = raw.indexOf(']', i);
      const nl = raw.indexOf('\n', i);
      if (close !== -1 && (nl === -1 || close < nl)) {
        const tag = raw.slice(i, close + 1);
        if (isVoicingTag(normalizeVoicingTag(tag), tagColorMap) || isVoicingTag(tag, tagColorMap)) {
          if (pending) remove.push(pending);
          pending = { start: i, end: close + 1 };
        }
        i = close + 1;
        continue;
      }
    }
    if (/\s/.test(ch)) { i++; continue; }
    // A word: any run of non-space characters up to whitespace or a tag
    // (an unmatched '[' counts as word text).
    pending = null;
    i++;
    while (i < raw.length && !/\s/.test(raw[i]) && raw[i] !== '[') i++;
  }
  if (remove.length === 0) return raw;

  let out = '';
  let last = 0;
  for (const r of remove) {
    let end = r.end;
    // Drop one following space too (tags are inserted as "[S] "), unless that
    // would glue two words together.
    const prevCh = r.start > 0 ? raw[r.start - 1] : '\n';
    if (raw[end] === ' ' && /\s/.test(prevCh)) end++;
    out += raw.slice(last, r.start);
    last = end;
  }
  return out + raw.slice(last);
}

/**
 * Invariant: a voicing tag sits right before the first word it voices; empty
 * lines are voiceless. A tag separated from its word by a line break moves down
 * to that word ("[S]\n\nHello" → "\n\n[S] Hello"), past section headers and
 * time tags. Line breaks are kept. A tag with no word after it stays.
 * `caret`: while typing, tags on the caret's line stay (their words are about
 * to be typed). Expects collapseEmptyVoicings to have run.
 */
export function moveVoicingsToWords(raw: string, tagColorMap: Record<string, string>, caret?: number): string {
  const tags = Array.from(raw.matchAll(/\[[^\]\n]+\]/g)).filter(m => isVoicingTagText(m[0], tagColorMap));
  let out = raw;
  // Last to first, so earlier positions stay valid.
  for (const m of tags.reverse()) {
    let start = m.index!;
    let end = start + m[0].length;
    const word = findNextWord(out, end);
    if (!word || !out.slice(end, word.start).includes('\n')) continue;
    if (caret !== undefined) {
      const lineStart = raw.lastIndexOf('\n', start) + 1;
      const nl = raw.indexOf('\n', start);
      if (caret >= lineStart && caret <= (nl === -1 ? raw.length : nl)) continue;
    }
    const isBlank = (c: string) => c === ' ' || c === '\t';
    while (isBlank(out[end])) end++;
    // Nothing left after the tag on its line: drop the space before it too.
    if (out[end] === '\n') while (start > 0 && isBlank(out[start - 1])) start--;
    out = out.slice(0, start) + out.slice(end, word.start) + m[0] + ' ' + out.slice(word.start);
  }
  return out;
}

export function removeTagsInRange(raw: string, start: number, end: number, tagColorMap: Record<string, string>): string {
  const before = raw.slice(0, start);
  const middle = raw.slice(start, end);
  const after = raw.slice(end);
  const cleaned = middle.replace(/\[[^\]]+\]/g, (m) => {
    return tagColorMap[m] !== undefined ? '' : m;
  });
  return before + cleaned + after;
}

export function applyTagToWord(raw: string, startChar: number, endChar: number, targetTag: string, tagColorMap: Record<string, string>): string {
  const textBefore = raw.slice(0, startChar);
  const last = findPrevTag(raw, startChar, tagColorMap);
  const V = last ? last.tag : null;
  const VIndex = last ? last.index : -1;

  let isRightBefore = false;
  if (V) {
    const afterV = raw.slice(VIndex + V.length, startChar);
    const cleaned = afterV.replace(/\[T:\d+(\.\d+)?\]/g, '');
    const hasText = /\S/.test(cleaned);
    const hasVoicing = afterV.match(/\[[^\]]+\]/g)?.some(t => isVoicingTag(t, tagColorMap)) ?? false;
    isRightBefore = !hasText && !hasVoicing;
  }

  const removeForwardDuplicates = (text: string, fromIndex: number): string => {
    const voicingTagPattern = /\[[^\]]+\]/g;
    let output = text.slice(0, fromIndex);
    let rest = text.slice(fromIndex);
    let m: RegExpExecArray | null;
    voicingTagPattern.lastIndex = 0;
    while ((m = voicingTagPattern.exec(rest)) !== null) {
      if (!isVoicingTag(m[0], tagColorMap)) continue;
      if (m[0] === targetTag) {
        output += rest.slice(0, m.index);
        rest = rest.slice(m.index + m[0].length);
        // Drop the space the tag was inserted with, so no double space is left
        // behind. (Past: "two  three" after removing "[S] ".)
        if (rest[0] === ' ' && /\s/.test(output[output.length - 1] ?? '\n')) rest = rest.slice(1);
        voicingTagPattern.lastIndex = 0;
        continue;
      } else {
        break;
      }
    }
    output += rest;
    return output;
  };

  let newText = raw;
  if (V && V === targetTag) {
    newText = removeForwardDuplicates(raw, endChar);
  } else if (V && V !== targetTag) {
    if (isRightBefore) {
      newText = raw.slice(0, VIndex) + targetTag + raw.slice(VIndex + V.length);
      newText = removeForwardDuplicates(newText, endChar);
    } else {
      const toInsert = targetTag + ' ';
      newText = raw.slice(0, startChar) + toInsert + raw.slice(startChar);
      newText = removeForwardDuplicates(newText, endChar + toInsert.length);
    }
  } else {
    const toInsert = targetTag + ' ';
    newText = raw.slice(0, startChar) + toInsert + raw.slice(startChar);
    newText = removeForwardDuplicates(newText, endChar + toInsert.length);
  }

  return newText;
}

export function applyTagToSelection(raw: string, selStart: number, selEnd: number, targetTag: string, tagColorMap: Record<string, string>): string {
  const endTagMatch = findPrevTag(raw, selEnd, tagColorMap);
  const endTag = endTagMatch ? endTagMatch.tag : null;
  const cleaned = removeTagsInRange(raw, selStart, selEnd, tagColorMap);
  const cleanedEnd = selEnd - (raw.length - cleaned.length); // selection end after removing inner tags
  let out = applyTagToWord(cleaned, selStart, selStart, targetTag, tagColorMap);
  if (endTag && endTag !== targetTag) {
    // Restore the voicing that was active at the end of the selection, placed
    // directly before the next real word (skipping whitespace, newlines and
    // section/time tags). Not needed if the next thing is already a voicing,
    // or if there is no following word. (Past: inserted right after the
    // selection, giving "Hello[S]  world", and used an offset that ignored
    // tags removed from inside the selection.)
    let i = cleanedEnd + (out.length - cleaned.length);
    while (i < out.length) {
      if (/\s/.test(out[i])) { i++; continue; }
      if (out[i] === '[') {
        const close = out.indexOf(']', i);
        if (close !== -1) {
          if (isVoicingTagText(out.slice(i, close + 1), tagColorMap)) { i = -1; break; }
          i = close + 1;
          continue;
        }
      }
      break;
    }
    if (i >= 0 && i < out.length) {
      out = out.slice(0, i) + endTag + ' ' + out.slice(i);
    }
  }
  return out;
}

/** Remove a tag occupying [start, end), plus one following space when that cannot glue two words. */
function cutTag(raw: string, start: number, end: number): string {
  const prevCh = start > 0 ? raw[start - 1] : '\n';
  if (raw[end] === ' ' && /\s/.test(prevCh)) end++;
  return raw.slice(0, start) + raw.slice(end);
}

/**
 * Remove voicing tags that repeat the voice already active before them
 * ("[S] Hello [S] World" → "[S] Hello World"). Works across lines. Text before
 * the first voicing tag has no voice, so a first tag is never redundant.
 */
export function dropRedundantVoicings(raw: string, tagColorMap: Record<string, string>): string {
  let out = raw;
  let active: string | null = null;
  const re = /\[[^\]\n]+\]/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(out)) !== null) {
    if (!isVoicingTagText(m[0], tagColorMap)) continue;
    const norm = normalizeVoicingTag(m[0]);
    if (norm === active) {
      out = cutTag(out, m.index, m.index + m[0].length);
      re.lastIndex = m.index;
      continue;
    }
    active = norm;
  }
  return out;
}

/**
 * Paint mode, tap: the voice applies from this word until the next voice
 * change (or the end of the text) — paint-bucket fill bounded by voice changes.
 */
export function fillVoiceFrom(raw: string, wordStart: number, wordEnd: number, tag: string, tagColorMap: Record<string, string>): string {
  return dropRedundantVoicings(applyTagToWord(raw, wordStart, wordEnd, tag, tagColorMap), tagColorMap);
}

/**
 * Paint mode, drag: only the words in [start, end) change; the voice that was
 * active after them is restored. Text with no voice yet has nothing to restore.
 */
export function brushVoice(raw: string, start: number, end: number, tag: string, tagColorMap: Record<string, string>): string {
  return dropRedundantVoicings(applyTagToSelection(raw, start, end, tag, tagColorMap), tagColorMap);
}

/**
 * Paint mode, eraser: remove the voice change that governs `pos` (the last
 * voicing tag starting at or before it). The previous voice continues.
 */
export function eraseVoiceChange(raw: string, pos: number, tagColorMap: Record<string, string>): string {
  // Search up to the end of the tag when `pos` sits on one, else just past `pos`.
  const close = raw[pos] === '[' ? raw.indexOf(']', pos) : -1;
  const limit = close !== -1 ? close + 1 : pos + 1;
  const prev = findPrevTag(raw, Math.min(raw.length, limit), tagColorMap);
  if (!prev) return raw;
  return dropRedundantVoicings(cutTag(raw, prev.index, prev.index + prev.tag.length), tagColorMap);
}

/** First word starting at or after `fromPos` (skips whitespace and bracket tags, crosses lines). */
export function findNextWord(raw: string, fromPos: number): { start: number; end: number } | null {
  for (let i = fromPos; i < raw.length; i++) {
    if (raw[i] === '[') {
      const close = raw.indexOf(']', i);
      if (close === -1) break;
      i = close;
      continue;
    }
    if (/\s/.test(raw[i])) continue;
    const start = i;
    while (i < raw.length && /\S/.test(raw[i]) && raw[i] !== '[') i++;
    return { start, end: i };
  }
  return null;
}

/** The bracket tag that `pos` is strictly inside of ("[Ver|se]"), or null. */
export function tagAround(raw: string, pos: number): { start: number; end: number } | null {
  const open = pos > 0 ? raw.lastIndexOf('[', pos - 1) : -1;
  if (open === -1) return null;
  const m = raw.slice(open).match(/^\[[^[\]\n]+\]/);
  return m && pos < open + m[0].length ? { start: open, end: open + m[0].length } : null;
}

/**
 * Widen [start, end) so it never cuts a word in half (selections from the
 * editor). An end inside a section header moves out of it; a selection entirely
 * inside one comes back empty (start === end): there is nothing to voice.
 */
export function expandRangeToWords(raw: string, start: number, end: number): { start: number; end: number } {
  start = tagAround(raw, start)?.end ?? start;
  end = tagAround(raw, end)?.start ?? end;
  if (start >= end) return { start, end: start };
  const isWordCh = (c: string | undefined) => c !== undefined && /\S/.test(c) && c !== '[' && c !== ']';
  while (start > 0 && isWordCh(raw[start - 1]) && isWordCh(raw[start])) start--;
  while (end < raw.length && isWordCh(raw[end - 1]) && isWordCh(raw[end])) end++;
  return { start, end };
}

/** The voice (canonical tag) active at `pos`, or null before the first voicing tag. */
export function voiceAt(raw: string, pos: number, tagColorMap: Record<string, string>): string | null {
  const prev = findPrevTag(raw, pos, tagColorMap);
  return prev ? normalizeVoicingTag(prev.tag) : null;
}

/**
 * A voice was waiting and the user started typing at `pos`: put the tag in
 * front of the typed text ("Hello|" + "W" → "Hello [A] W"). Returns the new
 * text and how many characters were inserted before `pos` (to move the caret).
 * Nothing is inserted if that voice is already active there. While typing in a
 * section header, the tag goes after the header (inserted: 0, the caret stays).
 */
export function insertVoiceAt(raw: string, pos: number, tag: string, tagColorMap: Record<string, string>): { text: string; inserted: number } {
  if (voiceAt(raw, pos, tagColorMap) === normalizeVoicingTag(tag)) return { text: raw, inserted: 0 };
  const header = tagAround(raw, pos);
  if (header) return { text: raw.slice(0, header.end) + ' ' + tag + ' ' + raw.slice(header.end), inserted: 0 };
  const needSpaceBefore = pos > 0 && !/\s/.test(raw[pos - 1]);
  const ins = (needSpaceBefore ? ' ' : '') + tag + ' ';
  return { text: raw.slice(0, pos) + ins + raw.slice(pos), inserted: ins.length };
}

export function cleanupLyrics(raw: string, tagColorMap: Record<string, string>): string {
  let cleaned = raw;

  cleaned = cleaned.split('\n').map(line => {
    const tTags = line.match(/\[T:\d+(\.\d+)?\]/g);
    if (tTags && tTags.length > 1) {
      let first = true;
      return line.replace(/\[T:\d+(\.\d+)?\]/g, (match) => {
        if (first) { first = false; return match; }
        return '';
      });
    }
    return line;
  }).join('\n');

  // Consecutive voicings with no word in between: the last one wins.
  // (Past: [X] [ALL] and [ALL] [X] both collapsed to [ALL], and a final regex
  // collapsed tag runs to the last voicing while also deleting time/section tags.)
  cleaned = collapseEmptyVoicings(cleaned, tagColorMap);

  cleaned = cleaned.split('\n').map(line => {
    let lastTag: string | null = null;
    return line.replace(/\[[^\]]+\]/g, (match) => {
      if (!isVoicingTag(match, tagColorMap)) return match;
      if (match === lastTag) return '';
      lastTag = match;
      return match;
    });
  }).join('\n');

  return cleaned;
}

export function postProcessSpaceColors(parsedLines: ParsedLine[]): void {
  for (const line of parsedLines) {
    const els = line.elements;
    let firstColorIdx = -1;
    let lastColorIdx = -1;
    for (let i = 0; i < els.length; i++) {
      if (els[i].colorId && els[i].colorId !== 'transparent') {
        if (firstColorIdx === -1) firstColorIdx = i;
        lastColorIdx = i;
      }
    }
    if (firstColorIdx === -1) continue;

    for (let i = 0; i < els.length; i++) {
      if (els[i].type !== 'space') continue;
      if (i < firstColorIdx || i > lastColorIdx) {
        delete els[i].colorId;
        continue;
      }
      let prevColor = 'transparent';
      for (let j = i - 1; j >= 0; j--) {
        if (els[j].colorId && els[j].colorId !== 'transparent') {
          prevColor = els[j].colorId;
          break;
        }
      }
      let nextColor = 'transparent';
      for (let j = i + 1; j < els.length; j++) {
        if (els[j].colorId && els[j].colorId !== 'transparent') {
          nextColor = els[j].colorId;
          break;
        }
      }
      if (prevColor !== nextColor) {
        delete els[i].colorId;
      }
    }
  }
}
