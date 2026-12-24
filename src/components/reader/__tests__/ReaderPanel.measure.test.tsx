/**
 * A Reader row is measured only once its line is loaded (#99). An unloaded row's
 * measurement cost a walk over every row position in the mount frame, and the page landing
 * overwrote it a frame later (`src/utils/reader/panels/CLAUDE.md`).
 *
 * A real `Virtualizer` under the real `ReaderPanel`, per the `RowRemeasure.test.ts` recipe:
 * no-op scroll and rect observers, and a `measureElement` option standing in for layout
 * (happy-dom has none). A rebuild is counted by reads of the last row's key, which only a
 * walk to the end of the book makes.
 */
import React from 'react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { Virtualizer } from '@tanstack/react-virtual';
import ReaderPanel from '../ReaderPanel';
import type { PanelRow } from '../../../utils/reader/PanelRows';

afterEach(cleanup);

const LINE_COUNT = 200;

function panelOverRealVirtualizer() {
  const scrollEl = document.createElement('div');
  document.body.appendChild(scrollEl);
  let lastKeyReads = 0;
  const virtualizer = new Virtualizer<HTMLDivElement, Element>({
    count: LINE_COUNT,
    getScrollElement: () => scrollEl,
    estimateSize: () => 10,
    initialRect: { width: 400, height: 100 },
    getItemKey: (index) => {
      if (index === LINE_COUNT - 1) lastKeyReads++;
      return index;
    },
    scrollToFn: () => {},
    observeElementRect: () => {},
    observeElementOffset: () => {},
    // A loaded row renders three lines tall; the estimate is one.
    measureElement: () => 30,
  });
  const resizeItem = vi.spyOn(virtualizer, 'resizeItem');

  const unloaded = (): PanelRow => ({
    text: undefined,
    isPending: true,
    lang: 'zh',
    isBlank: false,
  });
  const loaded = (): PanelRow => ({ text: '第一章', isPending: false, lang: 'zh', isBlank: false });

  const panel = (getRow: (index: number) => PanelRow, contentVersion: number) => (
    <ReaderPanel
      title="Original"
      variant="original"
      scrollRef={{ current: scrollEl as HTMLDivElement }}
      virtualizer={virtualizer}
      rows={virtualizer.getVirtualItems()}
      totalSize={virtualizer.getTotalSize()}
      contentVersion={contentVersion}
      getRow={getRow}
      onScroll={() => {}}
    />
  );
  const rebuildsDuring = (act: () => void) => {
    const before = lastKeyReads;
    act();
    // The render after, as the Reader's: a walk owed by a resize is paid here.
    virtualizer.getVirtualItems();
    return lastKeyReads - before;
  };
  return { virtualizer, resizeItem, unloaded, loaded, panel, rebuildsDuring };
}

describe('ReaderPanel measuring rows', () => {
  test('a row mounted without its line is not measured and walks nothing', () => {
    const { virtualizer, resizeItem, unloaded, panel, rebuildsDuring } = panelOverRealVirtualizer();
    virtualizer.getVirtualItems();

    const rebuilds = rebuildsDuring(() => render(panel(unloaded, 0)));

    expect(resizeItem).not.toHaveBeenCalled();
    expect(rebuilds).toBe(0);
    expect(virtualizer.measurementsCache[0].size).toBe(10);
  });

  test('the same row is measured once its line arrives', () => {
    const { virtualizer, resizeItem, unloaded, loaded, panel } = panelOverRealVirtualizer();
    virtualizer.getVirtualItems();
    const { rerender } = render(panel(unloaded, 0));

    rerender(panel(loaded, 1));

    expect(resizeItem).toHaveBeenCalled();
    virtualizer.getVirtualItems();
    expect(virtualizer.measurementsCache[0].size).toBe(30);
  });
});
