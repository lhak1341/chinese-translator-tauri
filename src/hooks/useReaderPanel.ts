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

/**
 * Upward bias on an estimated row width. A row that shrinks when it is measured reads as
 * settling; one that grows reads as the page fighting the reader.
 */
const ROW_ESTIMATE_BIAS = 1.08;

/** Rows rendered outside the viewport, so a flick does not expose blank space. */
export const OVERSCAN_ROWS = 24;

export interface UseReaderPanelOptions {
  lineCount: number;
  /**
   * How wide one source Chinese character renders in this panel, in em: 1 for the Chinese
   * source, more where that character becomes a longer run of Latin text.
   */
  emPerChar: number;
  /** Chinese characters on this line — the estimate's only input. Must be stable. */
  charCountAt: (index: number) => number;
  /**
   * Whether this line is one of the file's own paragraph breaks, which renders at zero
   * height (see `PanelRow.isBlank`). Estimated at zero too, or a blank-heavy book's
   * scrollbar would claim a document several times the height of the one that renders.
   *
   * Not derivable from `charCountAt` returning 0: that is also an unfetched line, which
   * keeps its full height. Must be stable.
   */
  isBlankAt: (index: number) => boolean;
  /**
   * Which row-size seed this panel starts from and leaves behind (`RowSizeSeeds.ts`). Read
   * once, at mount.
   */
  seedKey: RowSizeSeedKey;
}

export interface ReaderPanelGeometry {
  scrollRef: React.RefObject<HTMLDivElement | null>;
  virtualizer: Virtualizer<HTMLDivElement, Element>;
  /** This panel's measurement cache, for cross-panel anchoring. */
  metrics: RowMetrics;
}

/**
 * One Reader panel's scrolling geometry: its element, its virtualizer, and the
 * measurement cache the cross-panel sync reads.
 *
 * Each panel keeps its **natural heights** — the same line is a different number of pixels
 * tall in each — so each needs a virtualizer of its own, differing only in how wide it
 * expects one source character to render.
 */
export function useReaderPanel({
  lineCount,
  emPerChar,
  charCountAt,
  isBlankAt,
  seedKey,
}: UseReaderPanelOptions): ReaderPanelGeometry {
  const scrollRef = useRef<HTMLDivElement>(null);
  // The last mount's row sizes and column metrics for this book and panel, if any. The key
  // is frozen at mount, both for reading the seed and for leaving one: a different text is
  // a remount (`BookReader` is keyed by fingerprint; an Omissions or encoding change remounts).
  const [seedKeyAtMount] = useState(seedKey);
  const [seed] = useState(() => rowSizeSeedFor(seedKeyAtMount));
  // The line height and paragraph spacing are the panel's Appearance settings, measured
  // from it. They only have to be right for *unmeasured* rows (every mounted row is
  // measured), but they are what a never-visited region's scrollbar is built from.
  const columnMetrics = useColumnMetrics(scrollRef, seed?.metrics);
  const { columnEm, lineHeightPx, rowPaddingPx } = columnMetrics;
  const columnMetricsRef = useRef(columnMetrics);
  columnMetricsRef.current = columnMetrics;

  // "Latest ref" pattern: `estimateSize` below is referentially stable, so a re-render
  // never makes the virtualizer treat its estimates as new. A resize reaches the estimate
  // through this ref, by way of the virtualizer's own resize handling.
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

  // A seed fits only the column it was measured on. The first measurement says whether
  // it still does: if not (a resized window, the Candidate finder taking room), the seeded
  // sizes are dropped and the rows fall back to estimates, as an unseeded mount.
  const seedCheckedRef = useRef(seed === undefined);
  useEffect(() => {
    if (seedCheckedRef.current || !seed || columnMetrics === seed.metrics) return;
    seedCheckedRef.current = true;
    if (!sameColumnMetrics(columnMetrics, seed.metrics)) virtualizer.measure();
  }, [columnMetrics, seed, virtualizer]);

  // Leave this mount's sizes for the next mount of the same book.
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
