import { afterEach, describe, expect, test } from 'vitest';
import { Virtualizer } from '@tanstack/react-virtual';

/**
 * How many times one ResizeObserver delivery rebuilds the row positions. A rebuild walks
 * every row from the first changed one to the end of the book, so it is counted by the
 * virtualizer asking for the last row's key, which nothing else in a resize does.
 *
 * In virtual-core 3.19.11 a delivery turned `sync` by its first scroll correction rebuilt
 * once per resized row after that, ≈930 times in a cold open of 大唐双龙传 (≈2.1 s); 3.19.17
 * shifts each row by the pending resizes above it instead. Assigning
 * `shouldAdjustScrollPositionOnItemSizeChange` turns that shift off.
 */

type Deliver = (entries: { target: Element }[]) => void;

const realResizeObserver = window.ResizeObserver;
afterEach(() => {
  window.ResizeObserver = realResizeObserver;
  document.body.innerHTML = '';
});

/** A ResizeObserver whose deliveries the test makes by hand. */
function fakeResizeObserver(): { deliver: Deliver } {
  const handle: { deliver: Deliver } = {
    deliver: () => {
      throw new Error('no ResizeObserver was created');
    },
  };
  window.ResizeObserver = class {
    constructor(callback: ResizeObserverCallback) {
      handle.deliver = (entries) =>
        callback(entries as unknown as ResizeObserverEntry[], this as unknown as ResizeObserver);
    }
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  return handle;
}

const LINE_COUNT = 2000;
const MOUNTED = Array.from({ length: 10 }, (_, i) => 100 + i);

/**
 * A book of 2,000 estimated rows, scrolled to 5,000 px with rows 100–109 mounted above the
 * offset, so resizing them corrects the scroll position and makes the delivery `sync`.
 */
function scrolledBook() {
  const observer = fakeResizeObserver();
  const scrollEl = document.createElement('div');
  document.body.appendChild(scrollEl);
  let lastKeyReads = 0;
  const virtualizer = new Virtualizer<HTMLDivElement, HTMLDivElement>({
    count: LINE_COUNT,
    getScrollElement: () => scrollEl,
    estimateSize: () => 10,
    initialOffset: 5000,
    getItemKey: (index) => {
      if (index === LINE_COUNT - 1) lastKeyReads++;
      return index;
    },
    scrollToFn: () => {},
    observeElementRect: () => {},
    observeElementOffset: () => {},
    measureElement: (element) => Number(element.dataset.height),
  });
  virtualizer._willUpdate();
  // A render reads the list before any row mounts.
  virtualizer.getVirtualItems();
  const rows = MOUNTED.map((index) => {
    const row = document.createElement('div');
    row.dataset.index = String(index);
    row.dataset.height = '30';
    scrollEl.appendChild(row);
    virtualizer.measureElement(row);
    return row;
  });
  // The render after the rows mounted, as the Reader's does.
  virtualizer.getVirtualItems();
  const rebuildsDuring = (act: () => void) => {
    const before = lastKeyReads;
    act();
    return lastKeyReads - before;
  };
  return { virtualizer, rows, deliver: observer.deliver, rebuildsDuring };
}

describe('one ResizeObserver delivery', () => {
  test('rebuilds the row positions at most once, however many rows it resizes', () => {
    const { virtualizer, rows, deliver, rebuildsDuring } = scrolledBook();
    rows.forEach((row) => (row.dataset.height = '50'));

    const rebuilds = rebuildsDuring(() => deliver(rows.map((target) => ({ target }))));

    expect(rebuilds).toBeLessThanOrEqual(1);
    // The shift is not a shortcut that loses sizes: every row lands where a full rebuild puts it.
    virtualizer.getVirtualItems();
    const items = virtualizer.measurementsCache;
    expect(MOUNTED.map((index) => items[index].size)).toEqual(MOUNTED.map(() => 50));
    expect(items[LINE_COUNT - 1].start).toBe((LINE_COUNT - 1) * 10 + MOUNTED.length * 40);
  });
});
