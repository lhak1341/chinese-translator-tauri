import { useCallback, useEffect, useRef, useState } from 'react';
import type React from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import type { Virtualizer } from '@tanstack/react-virtual';
import { estimateRowSize, virtualizerMetrics } from '../utils/reader/panels/PanelSync';
import type { RowMetrics } from '../utils/reader/panels/PanelSync';
import { useColumnMetrics } from './useColumnMetrics';
import {
  currentAppearance,
  keepRowSizeSeed,
  rowSizeSeedFor,
} from '../utils/reader/panels/RowSizeSeeds';
import { sameColumnMetrics } from '../utils/reader/panels/ColumnMetrics';
import type { RowSizeSeedKey } from '../utils/reader/panels/RowSizeSeeds';

const ROW_ESTIMATE_BIAS = 1.08;

/** Rows rendered outside the viewport, so a flick does not expose blank space. */
export const OVERSCAN_ROWS = 24;

export interface UseReaderPanelOptions {
  lineCount: number;
  /** See `RowEstimate`. */
  emPerChar: number;
  /** Also 0 for a line that is not loaded yet. */
  charCountAt: (index: number) => number;
  /**
   * Whether this line is one of the file's own paragraph breaks, which renders at zero height
   * (`PanelRow.isBlank`) and is estimated at zero. Not the same as a `charCountAt` of 0: a line
   * that is not loaded keeps its full height, so the scrollbar does not shrink and then grow as
   * pages land.
   */
  isBlankAt: (index: number) => boolean;
  /** The row-size seed this panel starts from and leaves behind. Read once, at mount. */
  seedKey: RowSizeSeedKey;
}

export interface ReaderPanelGeometry {
  scrollRef: React.RefObject<HTMLDivElement | null>;
  virtualizer: Virtualizer<HTMLDivElement, Element>;
  metrics: RowMetrics;
}

/** One Reader panel's scrolling geometry. A line is a different height in each panel, so each has a
 * virtualizer of its own. */
export function useReaderPanel({
  lineCount,
  emPerChar,
  charCountAt,
  isBlankAt,
  seedKey,
}: UseReaderPanelOptions): ReaderPanelGeometry {
  const scrollRef = useRef<HTMLDivElement>(null);
  // Frozen at mount: a different text is a remount (`BookReader` is keyed by fingerprint, and an
  // Omissions or encoding change remounts it).
  const [seedKeyAtMount] = useState(seedKey);
  const [seed] = useState(() => rowSizeSeedFor(seedKeyAtMount));
  const columnMetrics = useColumnMetrics(scrollRef, seed?.metrics);
  const { columnEm, lineHeightPx, rowPaddingPx } = columnMetrics;
  const columnMetricsRef = useRef(columnMetrics);
  columnMetricsRef.current = columnMetrics;

  // The virtualizer does not watch `estimateSize`: a new value here reaches the rows it has not
  // measured when it next rebuilds their positions.
  const liveRef = useRef({
    columnEm,
    lineHeightPx,
    rowPaddingPx,
    emPerChar,
    charCountAt,
    isBlankAt,
  });
  liveRef.current = { columnEm, lineHeightPx, rowPaddingPx, emPerChar, charCountAt, isBlankAt };

  const estimateSize = useCallback(
    (index: number): number =>
      liveRef.current.isBlankAt(index)
        ? 0
        : estimateRowSize(liveRef.current.charCountAt(index), {
            lineHeight: liveRef.current.lineHeightPx,
            padding: liveRef.current.rowPaddingPx,
            columnEm: liveRef.current.columnEm,
            emPerChar: liveRef.current.emPerChar,
            bias: ROW_ESTIMATE_BIAS,
          }),
    []
  );

  const virtualizer = useVirtualizer({
    count: lineCount,
    getScrollElement: () => scrollRef.current,
    estimateSize,
    overscan: OVERSCAN_ROWS,
    initialMeasurementsCache: seed?.items,
  });

  // A seed fits only the column it was measured on, and the first measurement says whether it still
  // does (`RowSizeSeeds.ts`).
  const seedCheckedRef = useRef(seed === undefined);
  useEffect(() => {
    if (seedCheckedRef.current || !seed || columnMetrics === seed.metrics) return;
    seedCheckedRef.current = true;
    if (!sameColumnMetrics(columnMetrics, seed.metrics)) virtualizer.measure();
  }, [columnMetrics, seed, virtualizer]);

  useEffect(
    () => () => {
      keepRowSizeSeed(seedKeyAtMount, {
        items: virtualizer.takeSnapshot(),
        metrics: columnMetricsRef.current,
        appearance: currentAppearance(),
      });
    },
    [virtualizer, seedKeyAtMount]
  );

  return { scrollRef, virtualizer, metrics: virtualizerMetrics(virtualizer) };
}
