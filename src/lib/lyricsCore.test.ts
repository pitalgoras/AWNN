import { describe, it, expect } from 'vitest';
import { expandCaretToWord, applyTagToSelection, buildTagColorMap, collapseEmptyVoicings, cleanupLyrics } from './lyricsCore';

const word = (raw: string, pos: number) => {
  const { start, end } = expandCaretToWord(raw, pos);
  return raw.slice(start, end);
};

describe('expandCaretToWord', () => {
  it('caret at the start of a word (after a space) selects that word, not the previous one', () => {
    expect(word('Hello World', 6)).toBe('World');
  });

  it('caret inside a word selects the whole word', () => {
    expect(word('Hello World', 8)).toBe('World');
  });

  it('caret right after a word selects that word', () => {
    expect(word('Hello World', 5)).toBe('Hello');
  });

  it('caret in a run of spaces selects the next word', () => {
    expect(word('Hello   World', 6)).toBe('World');
  });

  it('caret at text start selects the first word', () => {
    expect(word('Hello World', 0)).toBe('Hello');
  });

  it('skips tags when looking for the next word', () => {
    expect(word('Hello [S] World', 6)).toBe('World');
  });

  it('does not jump to the next line', () => {
    const r = expandCaretToWord('Hello \nWorld', 6);
    expect(r).toEqual({ start: 6, end: 6 });
  });

  it('caret at start of a line after a newline selects that line\'s first word', () => {
    expect(word('Hello\nWorld', 6)).toBe('World');
  });
});

describe('painting a word at the caret (regression: previous word was split)', () => {
  it('tags the clicked word without touching the previous one', () => {
    const map = buildTagColorMap([]);
    const raw = 'Hello World';
    const { start, end } = expandCaretToWord(raw, 6);
    expect(applyTagToSelection(raw, start, end, '[S]', map)).toBe('Hello [S] World');
  });
});

describe('collapseEmptyVoicings — a voicing never changes without at least one word', () => {
  const map = buildTagColorMap([]);
  const c = (raw: string) => collapseEmptyVoicings(raw, map);

  it('last voicing replaces the previous one when no word is between them', () => {
    expect(c('[S] [A] Hello')).toBe('[A] Hello');
  });

  it('collapses a run of three to the last one', () => {
    expect(c('[S] [T] [A] Hello')).toBe('[A] Hello');
  });

  it('keeps both when a word is between them', () => {
    expect(c('[S] Hello [A] World')).toBe('[S] Hello [A] World');
  });

  it('collapses across line breaks with no word in between', () => {
    expect(c('Hi [S]\n[A] World')).toBe('Hi \n[A] World');
  });

  it('keeps time and section tags that sit between the voicings', () => {
    expect(c('[S] [T:12.5] [A] Hello')).toBe('[T:12.5] [A] Hello');
    expect(c('[S]\n[Verse]\n[A] Hello')).toBe('\n[Verse]\n[A] Hello');
  });

  it('keeps a trailing voicing at the end of the text', () => {
    expect(c('Hello [S]')).toBe('Hello [S]');
  });

  it('applies to [ALL] too: the later tag wins', () => {
    expect(c('[ALL] [S] Hello')).toBe('[S] Hello');
    expect(c('[S] [ALL] Hello')).toBe('[ALL] Hello');
  });

  it('removing a tag glued to a word keeps the word separated from the next tag', () => {
    expect(c('Hello[S] [A] World')).toBe('Hello [A] World');
    expect(c('[S] [A]World')).toBe('[A]World');
  });

  it('treats an unmatched bracket as word text (no hang)', () => {
    expect(c('[S] a[b [A] c')).toBe('[S] a[b [A] c');
  });

  it('painting a word followed by another voicing no longer leaves two tags in a row', () => {
    const raw = '[S] Hello [A] World';
    const painted = applyTagToSelection(raw, 4, 9, '[B]', map); // select "Hello"
    expect(c(painted)).not.toMatch(/\[(S|A|T|B|ALL)\]\s*\[(S|A|T|B|ALL)\]/);
  });

  it('cleanupLyrics enforces the rule and keeps time tags', () => {
    expect(cleanupLyrics('[T:1.00] [S] [A] Hello', map)).toBe('[T:1.00] [A] Hello');
  });
});

describe('painting next to section tags (regression: word jumped above the section header)', () => {
  const map = buildTagColorMap([]);
  const paint = (raw: string, word: string, tag: string) => {
    const start = raw.indexOf(word);
    return collapseEmptyVoicings(applyTagToSelection(raw, start, start + word.length, tag, map), map);
  };

  it('first word after a section header: header stays above, tag goes before the word', () => {
    expect(paint('[Chorus]\nHello world', 'Hello', '[A]')).toBe('[Chorus]\n[A] Hello world');
  });

  it('section header after an existing voicing is kept in place', () => {
    const out = paint('[S] Hi\n[Outro]\nHello world', 'Hello', '[A]');
    expect(out).toBe('[S] Hi\n[Outro]\n[A] Hello [S] world');
  });

  it('painting the word before a section header does not move the header', () => {
    const out = paint('[S] Hi there\n[Verse]\nNext', 'there', '[A]');
    expect(out.indexOf('[Verse]')).toBeLessThan(out.indexOf('Next'));
    expect(out).toContain('[A] there');
  });

  it('time tags are not treated as voicings either', () => {
    expect(paint('[T:1.00] Hello world', 'Hello', '[S]')).toBe('[T:1.00] [S] Hello world');
  });
});
