/**
 * Line-anchored cross-panel scrolling: the arithmetic, with no DOM in it.
 *
 * Panels are aligned by **line index**, never by a pixel ratio. With tens of rows visible out of
 * 75,000+, almost every row is unmeasured, so each panel's total height is a large and shifting
 * estimate, and `scrollTop / scrollHeight` compounds three of them. A line index has no such
 * error: only the fraction inside the line is approximate, and that error stays within the row.
 */

/** A reading position as the panels exchange it: a line, and how far into it (0..1). */
export interface LineAnchor {
  line: number;
  fraction: number;
}

/**
 * One panel's row geometry, in that panel's own pixels. Both methods answer for *every* index: a
 * row that has never been mounted gets its estimate.
 */
export interface RowMetrics {
  start: (index: number) => number;
  size: (index: number) => number;
}

function clampFraction(fraction: number): number {
  if (!Number.isFinite(fraction)) return 0;
  return Math.max(0, Math.min(1, fraction));
}

/**
 * The scroll offset that puts `anchor` at the top of a panel's viewport. The fraction is of *this*
 * panel's row height, not the driving panel's: the same line is a different height in each.
 */
export function offsetForAnchor(anchor: LineAnchor, metrics: RowMetrics): number {
  const size = metrics.size(anchor.line);
  const start = metrics.start(anchor.line);
  if (!(size > 0)) return start;
  return start + clampFraction(anchor.fraction) * size;
}

/**
 * The line at `scrollTop`, and how far into it: the inverse of {@link offsetForAnchor}.
 *
 * Binary search, because this runs once per animation frame while the master scrolls, over 75,000
 * rows. Row starts never decrease with the index, which is what makes the search valid; a blank
 * line's height is 0, so neighbours can share a start.
 */
export function anchorAtOffset(
  scrollTop: number,
  metrics: RowMetrics,
  lineCount: number
): LineAnchor | null {
  if (lineCount <= 0) return null;
  if (!(scrollTop > 0)) return { line: 0, fraction: 0 };

  let low = 0;
  let high = lineCount - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (metrics.start(middle) <= scrollTop) {
      low = middle;
    } else {
      high = middle - 1;
    }
  }

  const size = metrics.size(low);
  const fraction = size > 0 ? clampFraction((scrollTop - metrics.start(low)) / size) : 0;
  return { line: low, fraction };
}

/**
 * A virtualizer's measurement cache, as {@link RowMetrics}. The fallbacks are for the time before
 * the cache is first built. Structurally typed, so this module needs no library.
 */
export function virtualizerMetrics(virtualizer: {
  measurementsCache: Array<{ start: number; size: number }>;
  options: { estimateSize: (index: number) => number };
}): RowMetrics {
  return {
    start: (index) =>
      virtualizer.measurementsCache[index]?.start ??
      index * virtualizer.options.estimateSize(index),
    size: (index) =>
      virtualizer.measurementsCache[index]?.size ?? virtualizer.options.estimateSize(index),
  };
}

export function clampOffset(offset: number, scrollHeight: number, clientHeight: number): number {
  const max = Math.max(0, scrollHeight - clientHeight);
  return Math.max(0, Math.min(max, offset));
}

export interface RowEstimate {
  /** Height of one wrapped visual line, in px. */
  lineHeight: number;
  /** The row's vertical padding, top plus bottom, in px. */
  padding: number;
  /** Width of the text column, in `em` of this panel's own font size. */
  columnEm: number;
  /**
   * Width one source Chinese character takes in this panel, in em: 1 in the Chinese panel, more
   * where the character becomes a longer run of Latin text.
   */
  emPerChar: number;
  /**
   * Upward bias on the estimated width, because the two errors do not read the same: a row that
   * shrinks when it is measured looks like settling, one that grows looks like the page fighting
   * you. On the width and not the height, so a short line is still estimated at one line.
   */
  bias: number;
}

/**
 * Height to assume for a row that has never been mounted, from its Chinese character count. Not a
 * fixed height: that underestimates every long line, so the error adds up down the document
 * instead of cancelling.
 */
export function estimateRowSize(charCount: number, estimate: RowEstimate): number {
  const columnEm = Math.max(1, estimate.columnEm);
  const widthEm = Math.max(0, charCount) * estimate.emPerChar * estimate.bias;
  const wrapped = Math.max(1, Math.ceil(widthEm / columnEm));
  return wrapped * estimate.lineHeight + estimate.padding;
}
