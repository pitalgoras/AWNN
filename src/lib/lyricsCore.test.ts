import { describe, it, expect } from 'vitest';
import { parseLyrics, expandCaretToWord, applyTagToSelection, buildTagColorMap, collapseEmptyVoicings, moveVoicingsToWords, tagAround, cleanupLyrics, fillVoiceFrom, brushVoice, eraseVoiceChange, dropRedundantVoicings, findNextWord, expandRangeToWords, voiceAt, insertVoiceAt } from './lyricsCore';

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

describe('paint mode (Edit text / Paint redesign)', () => {
  const map = buildTagColorMap([]);
  const w = (raw: string, word: string, nth = 0) => {
    let i = -1;
    for (let k = 0; k <= nth; k++) i = raw.indexOf(word, i + 1);
    return [i, i + word.length] as const;
  };
  const fill = (raw: string, word: string, tag: string, nth = 0) => {
    const [s, e] = w(raw, word, nth);
    return collapseEmptyVoicings(fillVoiceFrom(raw, s, e, tag, map), map);
  };

  describe('tap fills forward until the next voice change', () => {
    it('fills to the end when there is no later voice change', () => {
      expect(fill('[S] one two three', 'two', '[A]')).toBe('[S] one [A] two three');
    });

    it('stops at the next voice change', () => {
      expect(fill('[S] one two [T] three', 'two', '[A]')).toBe('[S] one [A] two [T] three');
    });

    it('sequential top-to-bottom flow: one tap per voice change', () => {
      let raw = 'verse one\nverse two\nchorus';
      raw = fill(raw, 'verse', '[S]');
      raw = fill(raw, 'verse', '[A]', 1);
      raw = fill(raw, 'chorus', '[ALL]');
      expect(raw).toBe('[S] verse one\n[A] verse two\n[ALL] chorus');
    });

    it('tapping the first word of a zone replaces its voice change', () => {
      expect(fill('[S] one\n[A] two three', 'two', '[T]')).toBe('[S] one\n[T] two three');
    });

    it('merges with a following zone of the same voice', () => {
      expect(fill('[S] one [A] two [S] three', 'two', '[S]')).toBe('[S] one two three');
    });

    it('filling with the voice already active changes nothing', () => {
      expect(fill('[S] one two', 'two', '[S]')).toBe('[S] one two');
    });

    it('keeps a section header above the filled word', () => {
      expect(fill('[S] one\n[Chorus]\ntwo three', 'two', '[A]')).toBe('[S] one\n[Chorus]\n[A] two three');
    });
  });

  describe('drag brushes only the stroked words', () => {
    it('restores the previous voice after the stroke', () => {
      const raw = '[S] one two three four';
      const s = raw.indexOf('two'), e = raw.indexOf('three') + 5;
      expect(collapseEmptyVoicings(brushVoice(raw, s, e, '[A]', map), map)).toBe('[S] one [A] two three [S] four');
    });

    it('a stroke covering the whole zone up to the next change needs no restore', () => {
      const raw = '[S] one two [T] three';
      const s = raw.indexOf('two'), e = s + 3;
      expect(collapseEmptyVoicings(brushVoice(raw, s, e, '[A]', map), map)).toBe('[S] one [A] two [T] three');
    });
  });

  describe('eraser removes a voice change', () => {
    it('removes the change governing the tapped word; the previous voice continues', () => {
      const raw = '[S] one [A] two three';
      expect(eraseVoiceChange(raw, raw.indexOf('three'), map)).toBe('[S] one two three');
    });

    it('works when tapping the tag itself', () => {
      const raw = '[S] one [A] two';
      expect(eraseVoiceChange(raw, raw.indexOf('[A]'), map)).toBe('[S] one two');
    });

    it('merges zones that become the same voice', () => {
      const raw = '[S] one [A] two [S] three';
      expect(eraseVoiceChange(raw, raw.indexOf('two'), map)).toBe('[S] one two three');
    });

    it('does nothing before the first voice change', () => {
      expect(eraseVoiceChange('one [S] two', 0, map)).toBe('one [S] two');
    });
  });

  describe('dropRedundantVoicings', () => {
    it('removes repeats across lines and treats long names as their short tag', () => {
      expect(dropRedundantVoicings('[S] a\n[S] b [Soprano] c [A] d', map)).toBe('[S] a\nb c [A] d');
    });
  });
});

describe('one-mode voicing helpers', () => {
  const map = buildTagColorMap([]);

  it('findNextWord skips tags and crosses lines', () => {
    const raw = '[Chorus]\n[S] Sing it';
    const r = findNextWord(raw, 8)!;
    expect(raw.slice(r.start, r.end)).toBe('Sing');
  });

  it('findNextWord does not swallow a tag glued to the word', () => {
    const raw = 'two[S] three';
    const r = findNextWord(raw, 0)!;
    expect(raw.slice(r.start, r.end)).toBe('two');
  });

  it('expandRangeToWords widens a selection that cuts words', () => {
    const raw = 'Hello World again';
    const r = expandRangeToWords(raw, 2, 8);
    expect(raw.slice(r.start, r.end)).toBe('Hello World');
  });

  it('expandRangeToWords keeps a selection already on word edges', () => {
    const raw = 'Hello World again';
    expect(expandRangeToWords(raw, 6, 11)).toEqual({ start: 6, end: 11 });
  });

  it('voiceAt reads the active voice, null before any voicing', () => {
    expect(voiceAt('one [S] two', 2, map)).toBeNull();
    expect(voiceAt('one [Soprano] two', 14, map)).toBe('[S]');
  });

  it('insertVoiceAt puts the tag in front of typed text, with spacing', () => {
    expect(insertVoiceAt('Hello W', 5 + 1, '[A]', map)).toEqual({ text: 'Hello [A] W', inserted: 4 });
    expect(insertVoiceAt('HelloW', 5, '[A]', map)).toEqual({ text: 'Hello [A] W', inserted: 5 });
  });

  it('insertVoiceAt does nothing when that voice is already active', () => {
    expect(insertVoiceAt('[A] Hello W', 10, '[A]', map)).toEqual({ text: '[A] Hello W', inserted: 0 });
  });
});

describe('non-breaking spaces (typed by contenteditable)', () => {
  it('the parser keeps them as spaces instead of dropping them', () => {
    const map = buildTagColorMap([]);
    const [line] = parseLyrics('[S]\u00a0z', map);
    expect(line.elements.map(e => e.type)).toEqual(['voice-tag', 'space', 'word']);
  });
});

describe('moveVoicingsToWords', () => {
  const map = buildTagColorMap([]);
  const move = (raw: string, caret?: number) => moveVoicingsToWords(raw, map, caret);

  it('moves a tag past empty lines to the first word', () => {
    expect(move('[S]\n\nHello')).toBe('\n\n[S] Hello');
    expect(move('[S] \nHello')).toBe('\n[S] Hello');
  });

  it('moves a tag at the end of a line, leaving no trailing space', () => {
    expect(move('[S] one [A] \n\ntwo')).toBe('[S] one\n\n[A] two');
  });

  it('passes section headers and time tags', () => {
    expect(move('[S]\n[Chorus]\n[T:1.50] Hello')).toBe('\n[Chorus]\n[T:1.50] [S] Hello');
  });

  it('moves several tags independently', () => {
    expect(move('[S]\none\n[A]\n\ntwo')).toBe('\n[S] one\n\n\n[A] two');
  });

  it('leaves correct and trailing tags alone', () => {
    for (const t of ['\n\n[S] Hello', '[S] [T:1.50] Hello', 'one\n[S]\n', '[Chorus]\n\nHello']) expect(move(t)).toBe(t);
  });

  it('keeps a tag on the line being typed, moves it once the caret leaves', () => {
    expect(move('one\n[S]\ntwo', 7)).toBe('one\n[S]\ntwo');
    expect(move('one\n[S]\ntwo', 8)).toBe('one\n\n[S] two');
    expect(move('[S] \nHello', 5)).toBe('\n[S] Hello');
  });

  it('is stable when applied twice', () => {
    const once = move('[S]\n\none [A]\n\ntwo');
    expect(move(once)).toBe(once);
  });
});

describe('editable section headers', () => {
  const map = buildTagColorMap([]);
  const tokens = (raw: string) => parseLyrics(raw, map).flatMap(l => l.elements.map(e => `${e.type}:${e.text}`));

  it('accepts any name in brackets', () => {
    for (const t of ['[Verse 2]', '[Refr\u00e3o]', '[2nd verse]', "[Chorus (x2), loud!]"]) expect(tokens(t)).toEqual([`section-tag:${t}`]);
  });

  it('keeps every character while a tag is half edited', () => {
    for (const t of ['[Verse', 'Verse]', '[]', '[ ]', '[Ver[se]', 'a ] b [ c']) {
      expect(parseLyrics(t, map).flatMap(l => l.elements.map(e => e.text)).join('')).toBe(t);
    }
    expect(tokens('[Verse\nHello]')).not.toContain('section-tag:[Verse\nHello]');
  });

  it('still recognises voicings and time tags', () => {
    expect(tokens('[T:1.50][S+A][Alto]')).toEqual(['time-tag:[T:1.50]', 'voice-tag:[S+A]', 'voice-tag:[A]']);
  });

  it('tagAround finds the tag only strictly inside it', () => {
    const raw = 'a [Verse] b';
    expect(tagAround(raw, 2)).toBeNull();
    expect(tagAround(raw, 3)).toEqual({ start: 2, end: 9 });
    expect(tagAround(raw, 8)).toEqual({ start: 2, end: 9 });
    expect(tagAround(raw, 9)).toBeNull();
    expect(tagAround('[Verse', 3)).toBeNull();
  });

  it('a selection never applies inside a header', () => {
    const raw = '[Verse]\nHello World';
    expect(expandRangeToWords(raw, 2, 4)).toEqual({ start: 7, end: 7 });
    expect(expandRangeToWords(raw, 3, 10)).toEqual({ start: 7, end: 13 });
  });

  it('a voice waiting while typing in a header goes to the first word after it', () => {
    const r = insertVoiceAt('[Verse]\nHello', 3, '[S]', map);
    expect(r.inserted).toBe(0);
    expect(moveVoicingsToWords(r.text, map)).toBe('[Verse]\n[S] Hello');
  });
});
