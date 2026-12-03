import { describe, it, expect } from 'vitest';
import { normalizeLyricsText } from './lyricsFormat';

describe('normalizeLyricsText (paste / import cleanup)', () => {
  it('converts Windows and old Mac line endings', () => {
    expect(normalizeLyricsText('one\r\ntwo\rthree')).toBe('one\ntwo\nthree');
  });

  it('turns non-breaking spaces into plain spaces', () => {
    expect(normalizeLyricsText('Hello\u00a0World')).toBe('Hello World');
  });

  it('removes zero-width characters', () => {
    expect(normalizeLyricsText('\ufeffHel\u200blo')).toBe('Hello');
  });

  it('trims trailing spaces per line and blank lines at both ends, keeps inner blank lines', () => {
    expect(normalizeLyricsText('\n\nVerse one  \n\nVerse two\t\n\n')).toBe('Verse one\n\nVerse two');
  });

  it('leaves tags alone', () => {
    expect(normalizeLyricsText('[Chorus]\n[S] Sing')).toBe('[Chorus]\n[S] Sing');
  });
});
