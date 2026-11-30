import { TAG_COLOR_MAP } from './utils';
import { normalizeVoicingTag } from './lyricsFormat';
import type { VoiceTag } from './utils';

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

const TOKENIZE_RE = /(\[T:\d+(\.\d+)?\])|(\[(ALL|S|A|T|B|Acc|S[+&]A|T[+&]B)\])|(\[[A-Za-z][A-Za-z0-9\s\-+&]*?\])|(\n)|([^\s\[\]\n]+)|([ \t]+)/g;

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
