import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render } from '@testing-library/react';
import { useRef } from 'react';
import type { VirtualItem } from '@tanstack/react-virtual';

/**
 * Seeding (#116): a panel mounting for the same book again starts from the row sizes and
 * column metrics its last mount ended with, so the reopen's second walk set doesn't run.
 *
 * The virtualizer is mocked down to what seeding touches: the `initialMeasurementsCache`
 * it is handed, the estimate it sees on its first render, `takeSnapshot` and `measure`.
 * One instance per mount, as the real hook keeps.
 */
interface MountRecord {
  initialMeasurementsCache: VirtualItem[] | undefined;
  firstEstimate: number;
  snapshot: VirtualItem[];
  measure: ReturnType<typeof vi.fn>;
}
const mounts: MountRecord[] = [];

vi.mock(import('@tanstack/react-virtual'), () => ({
  useVirtualizer: ((options: {
    estimateSize: (index: number) => number;
    initialMeasurementsCache?: VirtualItem[];
  }) => {
    const ref = useRef<{ instance: unknown } | null>(null);
    if (!ref.current) {
      const record: MountRecord = {
        initialMeasurementsCache: options.initialMeasurementsCache,
        firstEstimate: options.estimateSize(0),
        snapshot: [{ index: 0, key: mounts.length, start: 0, size: 123, end: 123, lane: 0 }],
        measure: vi.fn(),
      };
      mounts.push(record);
      ref.current = {
        instance: {
          getTotalSize: () => 0,
          getVirtualItems: () => [],
          measureElement: vi.fn(),
          measurementsCache: [],
          takeSnapshot: () => record.snapshot,
          measure: record.measure,
        },
      };
    }
    return ref.current.instance;
  }) as never,
}));

import { useReaderPanel } from '../useReaderPanel';
import { forgetRowSizeSeeds } from '../../utils/reader/panels/RowSizeSeeds';

/** The panel's column width in pixels, as `clientWidth` reports it. */
let columnWidthPx = 600;

/** A panel with its scroll element attached, so `useColumnMetrics` measures it. */
function Panel({ textKey, panel }: { textKey: string; panel: 'translation' | 'original' }) {
  const { scrollRef } = useReaderPanel({
    lineCount: 10,
    emPerChar: 1,
    // Long enough to wrap, so the estimate depends on the column width.
    charCountAt: () => 200,
    isBlankAt: () => false,
    seedKey: { textKey, panel },
  });
  return <div ref={scrollRef} style={{ fontSize: '20px' }} />;
}

function mountPanel(textKey: string, panel: 'translation' | 'original' = 'translation') {
  const view = render(<Panel textKey={textKey} panel={panel} />);
  return { record: mounts[mounts.length - 1]!, unmount: view.unmount };
}

describe('useReaderPanel seeding', () => {
  beforeEach(() => {
    mounts.length = 0;
    columnWidthPx = 600;
    forgetRowSizeSeeds();
    document.documentElement.removeAttribute('style');
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => columnWidthPx);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('starts a remount of the same book from its last row sizes and column metrics', () => {
    const first = mountPanel('book-a');
    first.unmount();
    const fresh = mountPanel('book-b');
    fresh.unmount();
    const again = mountPanel('book-a');

    expect(first.record.initialMeasurementsCache).toBeUndefined();
    // book-b's unmount replaced book-a's seed: only the last book is kept.
    expect(again.record.initialMeasurementsCache).toBeUndefined();

    again.unmount();
    const reopened = mountPanel('book-a');
    expect(reopened.record.initialMeasurementsCache).toBe(again.record.snapshot);
    // The first render estimated with the measured column (600 / 20 = 30 em), not the
    // 40 em default an unseeded mount starts from.
    expect(reopened.record.firstEstimate).not.toBe(first.record.firstEstimate);
    expect(reopened.record.measure).not.toHaveBeenCalled();
  });

  it('gives each panel its own seed', () => {
    mountPanel('book-a', 'translation').unmount();
    const original = mountPanel('book-a', 'original');
    expect(original.record.initialMeasurementsCache).toBeUndefined();
  });

  it('takes no seed left under other Appearance settings', () => {
    mountPanel('book-a').unmount();
    // Appearance writes its settings as custom properties on the root (ADR-024).
    document.documentElement.style.setProperty('--reader-font-family', 'serif');
    const reopened = mountPanel('book-a');
    expect(reopened.record.initialMeasurementsCache).toBeUndefined();
  });

  it('drops the seeded sizes once the column measures differently', () => {
    mountPanel('book-a').unmount();
    columnWidthPx = 900;
    const reopened = mountPanel('book-a');
    expect(reopened.record.initialMeasurementsCache).toBeDefined();
    expect(reopened.record.measure).toHaveBeenCalledTimes(1);
  });
});
