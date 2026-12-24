/**
 * Holding a scrolled list of rows still while the rows above it change height. Rows are the
 * `[data-index]` elements of the scroller, in order. WebKit's own scroll anchoring is not relied on.
 */

/** The topmost row on screen, and how far its top is from the scroller's. */
export interface TopLine {
  index: number;
  offset: number;
}

const topOf = (element: Element): number => element.getBoundingClientRect().top;

/** `null` when the scroller has no row with a height. */
export function topLineOf(scroller: HTMLElement | null): TopLine | null {
  if (!scroller) return null;
  const rows = scroller.querySelectorAll('[data-index]');
  const top = topOf(scroller);
  let [low, high] = [0, rows.length];
  while (low < high) {
    const middle = (low + high) >> 1;
    if (rows[middle].getBoundingClientRect().bottom > top) high = middle;
    else low = middle + 1;
  }
  return low < rows.length ? { index: low, offset: topOf(rows[low]) - top } : null;
}

/** Scrolls so that the row is again where it was. */
export function holdTopLine(scroller: HTMLElement | null, held: TopLine | null): void {
  const row = held && scroller?.querySelectorAll('[data-index]')[held.index];
  if (!scroller || !row) return;
  const moved = topOf(row) - topOf(scroller) - held.offset;
  if (moved !== 0) scroller.scrollTop += moved;
}
