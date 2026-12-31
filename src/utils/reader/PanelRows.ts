import type { NativeLine, NativeRun } from './NativeLines';
import { isBlankLine } from './TranslationWindow';

/** One line as a panel renders it (GLOSSARY.md "Reader Panels"). */
export interface PanelRow {
  /** `undefined` is a line whose page is not held: not fetched yet, or evicted. */
  text: string | undefined;
  /** The Chinese standing in for Vietnamese to come, or a line of the original not held. */
  isPending: boolean;
  /** Language of `text` as rendered, which changes while a row is pending. */
  lang: 'zh' | 'vi';
  /**
   * A blank line in the source file, which renders at zero height.
   *
   * Files differ in how many blank lines they put between paragraphs, and every row already
   * carries the paragraph gap as its own bottom padding. A blank line at full height would add the
   * file's spacing to the setting's, so the same Paragraph Spacing would read differently from
   * book to book.
   *
   * Decided from the Chinese line, never from this panel's own text, so all three panels collapse
   * the same rows. The panels' height estimate asks the same function (`isBlankLine`), so a row's
   * collapse and its estimate cannot disagree. An unfetched line is not blank: it keeps its
   * estimated height.
   */
  isBlank: boolean;
  /** Once the line is translated. The runs concatenate to exactly `text`, so the original's row
   * does not reflow when they arrive. */
  segments?: readonly NativeRun[];
}

export type Panel = 'translation' | 'original' | 'characterOnly';

/** `line` is the file line as held now. While it is `undefined` the original panel has no text,
 * translated or not. */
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
  // The Chinese rather than a blank or a grey bar: scrolling ahead still shows something readable,
  // at very nearly its final height.
  return {
    text: line,
    isPending: !isOriginal || line === undefined,
    lang: 'zh',
    isBlank: isBlankLine(line),
  };
}
