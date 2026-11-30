import { describe, it, expect } from 'vitest';
import { expandCaretToWord, applyTagToSelection, buildTagColorMap } from './lyricsCore';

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

