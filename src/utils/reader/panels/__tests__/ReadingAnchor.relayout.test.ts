import { describe, expect, it } from 'vitest';
import { Virtualizer } from '@tanstack/react-virtual';
import type { ReadingPosition } from '../../../../types/ReaderTypes';
import { ReadingAnchor, computeAnchor } from '../ReadingAnchor';

/**
 * ReadingAnchor on a real virtualizer, for what a mock of one cannot show: after
 * scrollToIndex it keeps re-aiming at the line's top for as long as rows measure (#84).
 *
 * jsdom has no layout, so the scroll element is a plain object and the test runs each frame
 * by hand in the browser's order: scroll event, animation frames, then render and measure.
 */
const LINES = 400;
const heightOf = (index: number): number => 50 + (index % 5) * 12;

function openReader(position: ReadingPosition) {
  let now = 0;
  let nextId = 1;
  let queued: { id: number; fn: () => void }[] = [];
  let scrollTop = 0;
  let isScrollEventDue = false;
  let onOffset: (offset: number, isScrolling: boolean) => void = () => {};
  let height = heightOf;
  const saved: ReadingPosition[] = [];

  const request = (fn: () => void): number => {
    queued.push({ id: nextId, fn });
    return nextId++;
  };
  const cancel = (id: number): void => {
    queued = queued.filter((frame) => frame.id !== id);
  };
  const scrollEl = {
    clientHeight: 600,
    scrollHeight: 1e7,
    ownerDocument: {
      defaultView: {
        requestAnimationFrame: request,
        cancelAnimationFrame: cancel,
        performance: { now: () => now },
      },
    },
    get scrollTop() {
      return scrollTop;
    },
    set scrollTop(value: number) {
      if (value !== scrollTop) isScrollEventDue = true;
      scrollTop = value;
    },
  } as unknown as HTMLDivElement;

  const virtualizer = new Virtualizer<HTMLDivElement, HTMLDivElement>({
    count: LINES,
    getScrollElement: () => scrollEl,
    estimateSize: () => 40,
    overscan: 5,
    scrollToFn: (offset, { adjustments = 0 }) => {
      scrollEl.scrollTop = offset + adjustments;
    },
    observeElementRect: (_instance, report) => report({ width: 500, height: 600 }),
    observeElementOffset: (_instance, report) => {
      onOffset = report;
    },
  });
  const measureRows = (): void => {
    for (const row of virtualizer.getVirtualItems()) {
      virtualizer.resizeItem(row.index, height(row.index));
    }
  };

  const anchor = new ReadingAnchor({
    persist: (_fingerprint, saving) => {
      saved.push(saving);
      return Promise.resolve();
    },
    now: () => now,
    timers: { set: () => 0, clear: () => {} },
    frames: { request, cancel },
  });
  anchor.setInputs({
    master: { scrollRef: { current: scrollEl }, virtualizer },
    relayout: () => {
      virtualizer.measure();
      measureRows();
    },
    lineCount: LINES,
    isRefilling: () => false,
  });
  virtualizer._willUpdate();

  const runFrames = (count: number): void => {
    for (let i = 0; i < count; i += 1) {
      now += 16;
      if (isScrollEventDue) {
        isScrollEventDue = false;
        onOffset(scrollTop, true);
        anchor.onScroll();
      }
      const frames = queued;
      queued = [];
      for (const frame of frames) frame.fn();
      virtualizer._willUpdate();
      measureRows();
      virtualizer._willUpdate();
    }
  };

  anchor.setActive(true);
  anchor.open('book', position);
  runFrames(200);

  return {
    anchor,
    saved,
    runFrames,
    scaleRows: (factor: number): void => {
      height = (index) => Math.round(heightOf(index) * factor);
    },
    inView: () => computeAnchor(scrollTop, virtualizer.getVirtualItems()),
  };
}

describe('ReadingAnchor on a real virtualizer', () => {
  const position = { line: 200, fraction: 0.7 };

  it('opens on the saved line and fraction', () => {
    const { inView } = openReader(position);

    expect(inView()?.line).toBe(200);
    expect(inView()?.fraction).toBeCloseTo(0.7, 1);
  });

  it.each([1.4, 0.7])(
    'an Appearance change (rows x%s) keeps the place within the line, and saves nothing',
    (factor) => {
      const { anchor, inView, runFrames, saved, scaleRows } = openReader(position);

      scaleRows(factor);
      anchor.appearanceChanged();
      runFrames(200);
      anchor.setActive(false); // writes whatever is pending

      expect(inView()?.line).toBe(200);
      expect(inView()?.fraction).toBeCloseTo(0.7, 1);
      expect(saved).toEqual([]);
    }
  );

  it.each([1.4, 0.7])(
    'rows that resize (x%s) while the Reader is hidden do not move the anchor',
    (factor) => {
      const { anchor, inView, runFrames, saved, scaleRows } = openReader(position);

      anchor.setActive(false);
      scaleRows(factor);
      anchor.appearanceChanged();
      runFrames(60);
      expect(anchor.readLine()).toBe(200);
      anchor.setActive(true);
      runFrames(200);
      anchor.setActive(false); // writes whatever is pending

      expect(inView()?.line).toBe(200);
      expect(inView()?.fraction).toBeCloseTo(0.7, 1);
      expect(saved).toEqual([]);
    }
  );
});
