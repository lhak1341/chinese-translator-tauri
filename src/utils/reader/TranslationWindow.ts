/**
 * The arithmetic behind windowed translation: the bands around the reading anchor, how many
 * lines the viewport holds, and which lines are blank.
 *
 * Pure by design: no DOM, no engine, no React. The Window Filler (`NativeWindowFiller.ts`) owns
 * the scheduling, the engine calls and the lines.
 */

/** A half-open range of raw file lines: `[start, end)`. */
export interface LineRange {
  start: number;
  end: number;
}

/**
 * The three ranges, all in raw file lines.
 *
 * - `render` — viewport plus overscan; what is in the DOM.
 * - `fetch` — anchor ± {@link FETCH_VIEWPORTS} viewports; what gets translated now.
 * - `keep` — anchor ± {@link KEEP_VIEWPORTS} viewports; nothing is dropped inside it.
 *
 * The separate keep band is hysteresis, not redundancy: with a single threshold, a reader
 * crossing a boundary repeatedly would evict and re-request the same lines every time.
 */
export interface TranslationBands {
  render: LineRange;
  fetch: LineRange;
  keep: LineRange;
}

export interface BandGeometry {
  /** The topmost line touching the viewport — the same anchor the reading position uses. */
  anchorLine: number;
  /** How many lines the viewport itself holds. */
  viewportLines: number;
  /** Lines rendered beyond the viewport in each direction. */
  overscanLines: number;
  lineCount: number;
}

/**
 * How far the measured viewport height must move, in lines, before the bands are
 * recomputed from it.
 *
 * Without it, a row growing by one line as its translation lands changes the visible count,
 * which changes the bands, which re-renders, which re-measures — a loop that never settles.
 */
export const VIEWPORT_LINES_HYSTERESIS = 2;

/** Viewports of translated slack on each side of the viewport. */
export const FETCH_VIEWPORTS = 2;

/** Viewports inside which nothing is evicted. Must stay well above {@link FETCH_VIEWPORTS}. */
export const KEEP_VIEWPORTS = 6;

/** A row as the virtualizer measures it: where it starts and how tall it turned out. */
export interface MeasuredRow {
  start: number;
  size: number;
}

/**
 * How many lines the viewport actually holds, counted from measured rows.
 *
 * Counted rather than derived from an estimated row height: rows wrap to wildly different
 * heights once Vietnamese replaces Chinese, so a height-derived count would be wrong by a
 * factor, and every band computed from it wrong with it.
 */
export function countVisibleLines(
  rows: readonly MeasuredRow[],
  scrollTop: number,
  clientHeight: number
): number {
  if (clientHeight <= 0) return 0;
  const bottom = scrollTop + clientHeight;
  let visible = 0;
  for (const row of rows) {
    if (row.start < bottom && row.start + row.size > scrollTop) visible += 1;
  }
  return visible;
}

/**
 * The viewport-line count to adopt: the new measurement only when it has moved far enough
 * to be a real resize rather than a row growing under the reader. See
 * {@link VIEWPORT_LINES_HYSTERESIS}.
 */
export function nextViewportLines(
  previous: number,
  measured: number,
  hysteresis: number = VIEWPORT_LINES_HYSTERESIS
): number {
  if (measured <= 0) return previous;
  return Math.abs(previous - measured) >= hysteresis ? measured : previous;
}

function clamp(value: number, low: number, high: number): number {
  return Math.max(low, Math.min(high, value));
}

function clampRange(range: LineRange, lineCount: number): LineRange {
  const start = clamp(Math.floor(range.start), 0, lineCount);
  const end = clamp(Math.ceil(range.end), start, lineCount);
  return { start, end };
}

/**
 * Whether a line is one of the file's own paragraph breaks: only whitespace, as `trim()` reads
 * it (so a lone U+3000 paragraph indent and U+00A0 count). It is never translated, and the
 * Reader's panels render it at zero height and estimate it at zero too (`PanelRows`).
 *
 * `undefined` (a line whose page has not been fetched) is NOT blank here: its row keeps its
 * full estimated height, so the scrollbar does not shrink and then grow as pages land.
 */
export function isBlankLine(line: string | undefined): boolean {
  return line?.trim() === '';
}

/**
 * The three bands around an anchor, each clipped to the book.
 *
 * Bands are nested by construction — `render ⊆ fetch ⊆ keep` — even when a large overscan
 * against a small viewport would otherwise push the render range outside the fetch band.
 * Nothing downstream re-checks that, so it is enforced here rather than assumed.
 */
export function computeBands(geometry: BandGeometry): TranslationBands {
  const { anchorLine, lineCount } = geometry;
  const viewportLines = Math.max(1, Math.floor(geometry.viewportLines));
  const overscanLines = Math.max(0, Math.floor(geometry.overscanLines));
  const anchor = clamp(Math.floor(anchorLine), 0, Math.max(0, lineCount - 1));

  const render = clampRange(
    { start: anchor - overscanLines, end: anchor + viewportLines + overscanLines },
    lineCount
  );
  const fetchReach = FETCH_VIEWPORTS * viewportLines;
  const fetch = clampRange(
    {
      start: Math.min(anchor - fetchReach, render.start),
      end: Math.max(anchor + viewportLines + fetchReach, render.end),
    },
    lineCount
  );
  const keepReach = KEEP_VIEWPORTS * viewportLines;
  const keep = clampRange(
    {
      start: Math.min(anchor - keepReach, fetch.start),
      end: Math.max(anchor + viewportLines + keepReach, fetch.end),
    },
    lineCount
  );

  return { render, fetch, keep };
}
