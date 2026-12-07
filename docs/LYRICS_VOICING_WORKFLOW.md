# Lyrics Mode — Voicing Workflow (one mode)

**Status: implemented 2026-12-03, refined 2026-12-07** (`devhistory.md` §AA; except §6, deferred). Outcome of a usability review focused on
mobile. *(Past plan, same day: separate "Edit text" and "Paint" modes with tap-to-fill and drag-to-brush
inside Paint. Dropped in favour of one mode to avoid mode-locking.)*

## 1. Workflows and constraints

1. **Get the text in:** paste from a document, type it, or import a text file. Typing by ear while the
   recording plays is a real case.
2. **Edit:** from light fixes to thorough finishing, in the same editor for typed and pasted text.
   Power users type voice tags (`[S]`, `[Alto]`, …) directly.
3. **Voice:** voicing changes are few and rarely one word long. The main flow is sequential, top to
   bottom: one change per verse or section.
4. **Anchor lines to the recording:** deferred (§6).

Mobile constraints: a fingertip is wider than the gap between two words; a `contenteditable` raises the
keyboard on focus; no hover; long-press belongs to the OS; mis-taps are frequent, so undo is mandatory.

## 2. Start panel

Empty lyrics show large buttons: **Paste lyrics** (clipboard, plain text, cleaned by
`normalizeLyricsText`), **Type lyrics**, **Import text file**, **Type while listening** (only when a
track has recordings). See `FEATURES.md` → Lyrics Start Panel.

## 3. Voice buttons: one use per press (like Office's Format Painter)

| Situation when a voice is pressed | Result |
|---|---|
| Text is selected in the editor | Applied to the selection now (widened to whole words); the voice after it is restored |
| Nothing selected | The voice **waits** (button pulses, floating hint "Tap where Alto starts, or type"; *past: hint in the toolbar*) |

A waiting voice is placed by the next action, then cleared:

- **Tap on the text:** fills from the tapped word until the next voice change (or the end). The tap
  does not move the cursor or raise the keyboard. A tap in the space between words → next word on the
  line (caret rule, unchanged). A tap on a section header → from its first word. A tap on a voice chip
  → from the word after it (replaces that change). A tap on empty space → keeps waiting.
- **Typing or pasting:** the tag goes where the new text starts (`Hello|` + `W` → `Hello [A] W`);
  nothing is inserted if that voice is already active there.
- **Pressing the same voice again or Esc** cancels; pressing another voice replaces it.

Sequential flow: S → tap verse 1, A → tap verse 2, ALL → tap the chorus.

A blinking cursor alone never triggers a paint. *(Past: a press painted the word at the cursor,
including the last remembered one — so the first press after opening lyrics mode painted the last word
of the song — and a 500 ms long-press toggled "Spree" mode, in which switching voices repainted the last
painted word.)*

## 4. Eraser, undo, feedback

- **Eraser** (toolbar): with a selection, removes the voice changes inside it; otherwise waits like a
  voice — tap a word or chip to remove the voice change governing it; the previous voice continues.
- **Undo / redo** (toolbar buttons, Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y). One step per change; typing
  is one step per pause *(past: per typing session)*. While there is uncommitted typing, the browser's own undo handles it.
- **Flash:** after a voicing change, the words whose voice changed flash briefly.
- **Voice bar:** a coloured bar on each line's left edge shows its voice(s), split when a line changes
  voice.
- Repeated voices are merged after every voicing action (`[S] a [S] b` → `[S] a b`).

## 5. Editor details

- Empty lines are voiceless: a voicing tag always sits right before its first word. A tag followed by empty
  lines moves down past them (`moveVoicingsToWords`), once the cursor has left its line.
  *(Past: it stayed where it was inserted.)*
- Empty lines hold a placeholder `<br data-raw="">` so the cursor can stand on them; it is not part of
  the text. *(Past: empty line elements, which browsers skip.)*
- The toolbar stays in place above the lyrics and is always one row; its buttons are as big as the voice
  buttons (36/44/52 px). Section tags are in a **Section** menu. While a voice waits, the hint floats over the
  top of the lyrics, or over the bottom if the cursor is at the top; taps go through it to the words. *(Past: it scrolled away;
  24 px buttons; one button per section; the hint wrapped it onto an extra row.)*
- Section headers are ordinary text: place the cursor in one and edit it, brackets (shown faint)
  included. Any `[text]` that is not a voicing or time tag is a section. *(Past: a locked block; only
  plain letters, digits, spaces and `-+&` were accepted.)* A voice is never inserted inside a header.
- Typed tags take effect as soon as `]` is typed (not on blur).
- Typed text takes the colour of its voice after a short pause in typing (400 ms). *(Past: only on
  blur or when another voice was applied.)*
- Paste inside the editor is plain text, cleaned like the start panel.
- Non-breaking spaces typed by the browser are stored as plain spaces. *(Past: the parser dropped them,
  so a re-render glued words: `[S] z` → `[S]z`.)*
- Chord marks in pasted text are out of scope (possible future import/paste filter).
- The **RAW** view stays: it is the only view that shows time anchors (`[T:…]` are hidden in Chip, Hide
  and Full).

## 6. Deferred: time anchoring

To be designed as its own workflow. Done: anchor icons on unanchored lines are always faintly visible
(no hover needed on touch). Known issues: anchors fire on pointer-down (scrolling the gutter can stamp a
line); re-anchoring inserts a second time tag that does not take effect; no way to clear or nudge an
anchor outside RAW/Full; the auto-sync wand inserts placeholder times (line index × 2 s).
