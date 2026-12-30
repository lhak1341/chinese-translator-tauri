/**
 * **Panel rows** (GLOSSARY.md "Reader Panels"): what each of the Reader's three panels shows
 * for one raw file line, given its translation if it has landed.
 *
 * - A Vietnamese row nothing has translated yet shows its Chinese, dimmed, with no runs.
 * - The original panel is pending only on its own page, never on translation.
 * - A blank line is decided from the Chinese (`isBlankLine`, in `TranslationWindow.ts`), so all
 *   three panels collapse the same rows — and the panels' estimated row height asks the same
 *   function, so a row's collapse and its estimate cannot disagree.
 *
 * Pure — no engine, no DOM, no React.
 */

import type { NativeLine, NativeRun } from './NativeLines';
import { isBlankLine } from './TranslationWindow';

/** One line as a panel renders it. */
export interface PanelRow {
  /** The text to show. `undefined` is a line whose page has not been fetched yet. */
  text: string | undefined;
  /**
   * Whether this is stand-in content — the Chinese source in a panel that will eventually
   * show Vietnamese. Styled dimmer, but in the same element, so the row's height barely
   * changes when the real text lands.
   */
  isPending: boolean;
  /** Language of `text` as rendered, which changes while a row is pending. */
  lang: 'zh' | 'vi';
  /**
   * A blank line in the source file, which renders at zero height.
   *
   * Line breaks between paragraphs are not uniform across a library — one file runs its
   * paragraphs adjacent, the next separates them by one blank line, the one after by two —
   * and every row already carries the paragraph gap as its own bottom padding. Rendering a
   * blank line as a real row would add that file's own spacing on top of the setting's, so
   * the same Paragraph Spacing would read differently from book to book. Collapsed to
   * nothing, every file spaces its paragraphs by the setting alone.
   *
   * Decided from the *original* Chinese line, never from this panel's own text, so all
   * three panels collapse the same rows and stay aligned. An unfetched line is not blank —
   * it keeps its full height, so its row does not jump when its page lands.
   */
  isBlank: boolean;
  /**
   * The row cut into clickable runs, once the line is translated.
   *
   * The runs concatenate to exactly `text`, so a row does not reflow when highlighting
   * arrives — it is the same characters, in spans rather than one text node.
   */
  segments?: readonly NativeRun[];
}

export type Panel = 'translation' | 'original' | 'characterOnly';

/**
 * Panel `panel`'s row for a file line. `line` is that line as fetched now (`undefined` before its
 * page lands, or once it is gone: the original panel then has no text, translated or not).
 */
export function rowAt(
  translated: NativeLine | undefined,
  panel: Panel,
  line: string | undefined
): PanelRow {
  const isOriginal = panel === 'original';
  if (translated && !(isOriginal && line === undefined)) {
    const { text, runs } = translated.rows[panel];
    const lang = isOriginal ? 'zh' : 'vi';
    return { text, isPending: false, lang, isBlank: false, segments: runs };
  }
  // Text not reached yet shows its real Chinese, dimmed, rather than a blank or a grey bar:
  // scrolling ahead still shows something readable, at very nearly its final height.
  return {
    text: line,
    isPending: !isOriginal || line === undefined,
    lang: 'zh',
    isBlank: isBlankLine(line),
  };
}
