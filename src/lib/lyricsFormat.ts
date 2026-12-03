const TIME_TAG_RE = /^\[T:(\d+(?:\.\d+)?)\]\s*/;
const BRACKET_TAG_RE = /^(\[[^\]]+\])\s*/;

export const EXPANDED_TAG_MAP: Record<string, string> = {
  Soprano: 'S',
  Alto: 'A',
  Tenor: 'T',
  Bass: 'B',
  Accompaniment: 'Acc',
  Harmony: 'Har',
  All: 'ALL',
};

export function normalizeVoicingTag(tag: string): string {
  const inner = tag.replace(/[[\]]/g, '');
  const canonical = EXPANDED_TAG_MAP[inner] ?? inner;
  return `[${canonical}]`;
}

/**
 * Clean lyrics text coming from the clipboard or a text file: Windows/Mac
 * line endings → \n, non-breaking spaces → plain spaces, zero-width
 * characters removed, trailing spaces on each line removed, leading/trailing
 * blank lines dropped. Bracket tags are left untouched (the parser handles them).
 */
export function normalizeLyricsText(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/\u00a0/g, ' ')
    .replace(/[\u200b-\u200d\ufeff]/g, '')
    .split('\n')
    .map(line => line.replace(/[ \t]+$/, ''))
    .join('\n')
    .replace(/^\n+|\n+$/g, '');
}
