import { describe, expect, it } from 'vitest';
import {
  VIEWPORT_LINES_HYSTERESIS,
  computeBands,
  countVisibleLines,
  isBlankLine,
  nextViewportLines,
} from '../TranslationWindow';

describe('computeBands', () => {
  it('nests render inside fetch inside keep, each wider than the last', () => {
    const bands = computeBands({
      anchorLine: 500,
      viewportLines: 20,
      overscanLines: 5,
      lineCount: 1000,
    });

    expect(bands.render).toEqual({ start: 495, end: 525 });
    expect(bands.fetch).toEqual({ start: 460, end: 560 });
    expect(bands.keep).toEqual({ start: 380, end: 640 });
  });

  it('clips at the start of a book without moving the far edge inward', () => {
    const bands = computeBands({
      anchorLine: 0,
      viewportLines: 20,
      overscanLines: 5,
      lineCount: 1000,
    });

    expect(bands.render).toEqual({ start: 0, end: 25 });
    expect(bands.fetch).toEqual({ start: 0, end: 60 });
    expect(bands.keep).toEqual({ start: 0, end: 140 });
  });

  it('clips at the end of a book', () => {
    const bands = computeBands({
      anchorLine: 990,
      viewportLines: 20,
      overscanLines: 5,
      lineCount: 1000,
    });

    expect(bands.render).toEqual({ start: 985, end: 1000 });
    expect(bands.fetch).toEqual({ start: 950, end: 1000 });
    expect(bands.keep).toEqual({ start: 870, end: 1000 });
  });

  it('keeps the bands nested when a large overscan outruns a small viewport', () => {
    const bands = computeBands({
      anchorLine: 500,
      viewportLines: 2,
      overscanLines: 50,
      lineCount: 1000,
    });

    expect(bands.render).toEqual({ start: 450, end: 552 });
    expect(bands.fetch.start).toBeLessThanOrEqual(bands.render.start);
    expect(bands.fetch.end).toBeGreaterThanOrEqual(bands.render.end);
    expect(bands.keep.start).toBeLessThanOrEqual(bands.fetch.start);
    expect(bands.keep.end).toBeGreaterThanOrEqual(bands.fetch.end);
  });

  it('produces an empty band for an empty book rather than a negative range', () => {
    const bands = computeBands({
      anchorLine: 0,
      viewportLines: 20,
      overscanLines: 5,
      lineCount: 0,
    });

    expect(bands.render).toEqual({ start: 0, end: 0 });
    expect(bands.keep).toEqual({ start: 0, end: 0 });
  });
});

describe('isBlankLine', () => {
  it.each([
    ['', true],
    [' ', true],
    ['   ', true],
    ['\t', true],
    ['\t\n', true],
    ['\u00a0', true],
    ['\u3000', true],
    ['\u3000\u3000', true],
    ['你好', false],
    [' a ', false],
    ['\u3000你好', false],
  ])('%j → %s', (line, expected) => {
    expect(isBlankLine(line)).toBe(expected);
  });

  it('is not true for a line whose page has not landed: its row keeps its estimated height', () => {
    expect(isBlankLine(undefined)).toBe(false);
  });
});

describe('countVisibleLines', () => {
  /** Rows 30px tall, laid out from the top of the document. */
  const rows = Array.from({ length: 40 }, (_, i) => ({ start: i * 30, size: 30 }));

  it('counts every row overlapping the viewport, partial rows included', () => {
    // 300px of viewport starting 15px into row 0: rows 0..10 all overlap.
    expect(countVisibleLines(rows, 15, 300)).toBe(11);
  });

  it('counts a row flush with the viewport top and excludes one flush with the bottom', () => {
    expect(countVisibleLines(rows, 30, 300)).toBe(10);
  });

  it('returns zero before the scroll element has any layout', () => {
    expect(countVisibleLines(rows, 0, 0)).toBe(0);
    expect(countVisibleLines([], 0, 500)).toBe(0);
  });

  it('counts rows of unequal height, which is the case that matters', () => {
    const wrapped = [
      { start: 0, size: 120 }, // ends at 120: overlaps the viewport by 20px
      { start: 120, size: 30 },
      { start: 150, size: 240 }, // ends at 390: one tall wrapped paragraph
      { start: 390, size: 30 }, // starts before the bottom edge at 400
      { start: 420, size: 30 }, // entirely below the viewport
    ];

    expect(countVisibleLines(wrapped, 100, 300)).toBe(4);
  });
});

describe('nextViewportLines', () => {
  it('adopts a measurement that moved by the hysteresis or more', () => {
    expect(nextViewportLines(30, 30 + VIEWPORT_LINES_HYSTERESIS)).toBe(32);
    expect(nextViewportLines(30, 30 - VIEWPORT_LINES_HYSTERESIS)).toBe(28);
  });

  it('holds the previous count when a row grows under the reader', () => {
    expect(nextViewportLines(30, 29)).toBe(30);
    expect(nextViewportLines(30, 31)).toBe(30);
  });

  it('holds the previous count rather than collapsing to zero when nothing is measured', () => {
    expect(nextViewportLines(30, 0)).toBe(30);
  });
});
