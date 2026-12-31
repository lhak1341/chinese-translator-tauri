/** A half-open range of raw file lines: `[start, end)`. */
export interface LineRange {
  start: number;
  end: number;
}

/**
 * - `fetch`: the viewport and its overscan, or {@link FETCH_VIEWPORTS} viewports on each side if
 *   more; translated now.
 * - `keep`: the same with {@link KEEP_VIEWPORTS}; no translated line inside it is dropped.
 *
 * The separate keep band is hysteresis: with one threshold, a reader crossing a boundary back and
 * forth could drop and translate the same lines every time.
 */
export interface TranslationBands {
  fetch: LineRange;
  keep: LineRange;
}

export interface BandGeometry {
  /** The reading anchor's line (GLOSSARY.md "Reading Anchor"). */
  anchorLine: number;
  viewportLines: number;
  /** Lines rendered beyond the viewport in each direction. */
  overscanLines: number;
  lineCount: number;
}

/**
 * How far the measured viewport height must move, in lines, to be adopted. Without it, a row
 * growing as its translation lands changes the visible count, which changes the bands, which
 * re-renders, which re-measures: a loop that never settles.
 */
export const VIEWPORT_LINES_HYSTERESIS = 2;

/** Viewports of translated slack on each side of the viewport. */
export const FETCH_VIEWPORTS = 2;

/** Must stay well above {@link FETCH_VIEWPORTS}. */
export const KEEP_VIEWPORTS = 6;

export interface MeasuredRow {
  start: number;
  size: number;
}

/**
 * Counted rather than derived from an estimated row height: rows wrap to wildly different heights
 * once Vietnamese replaces Chinese, so the estimate would be wrong by a factor, and every band
 * with it.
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
 * it (so a lone U+3000 paragraph indent and U+00A0 count). The Window Filler never sends one, and
 * the Reader's panels show it, and estimate it, at zero height.
 *
 * `undefined` (a line whose page has not been fetched) is NOT blank here: its row keeps its
 * full estimated height, so the scrollbar does not shrink and then grow as pages land.
 */
export function isBlankLine(line: string | undefined): boolean {
  return line?.trim() === '';
}

/**
 * Each band is clipped to the book. `keep` holds `fetch`, and both hold the overscan, even when it
 * is larger than their own reach.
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

  return { fetch, keep };
}
