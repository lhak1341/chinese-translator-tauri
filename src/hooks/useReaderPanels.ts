import { useCallback, useEffect } from 'react';
import type React from 'react';
import type { VirtualItem, Virtualizer } from '@tanstack/react-virtual';
import { useReaderPanel } from './useReaderPanel';
import { usePanelSync } from './usePanelSync';
import { isBlankLine } from '../utils/reader/TranslationWindow';
import { remeasureRows } from '../utils/reader/panels/RowRemeasure';
import { reportVirtualizer } from '../profiling/ProfilingHooks';

/**
 * Latin text runs at roughly half an em a character: a Chinese character becomes about three
 * Latin characters in Vietnamese prose, and about five in the character-only gloss, where every
 * character is spelled out and space-separated. Calibrated by eye against real chapters; being
 * wrong costs only scrollbar accuracy in unvisited regions.
 */
const EM_PER_CHAR_ORIGINAL = 1;
const EM_PER_CHAR_TRANSLATION = 1.5;
const EM_PER_CHAR_CHARACTER_ONLY = 2.5;

const PAGE_FRACTION = 0.9;

/**
 * Lines requested beyond the master's rendered range in each direction. A row that mounts before
 * its text arrives is one placeholder line tall and grows when the page lands, a visible shift, so
 * pages are fetched well ahead of ordinary scrolling.
 */
const PREFETCH_LINES = 600;

export interface UseReaderPanelsOptions {
  lineCount: number;
  /** The book's line, or `undefined` while its page is in flight. */
  getLine: (index: number) => string | undefined;
  /** Fetch the pages covering `[start, end)`. Must be stable, or every render asks again. */
  requestRange: (start: number, end: number) => void;
  /** From `readerTextKey`: which row-size seeds the panels start from. */
  textKey: string;
}

export interface PanelGeometryProps {
  scrollRef: React.RefObject<HTMLDivElement | null>;
  virtualizer: Virtualizer<HTMLDivElement, Element>;
  /** The rendered range, as a prop so the memoized panel re-renders on scroll. */
  rows: VirtualItem[];
  /** Likewise, for a row measured at a new height. */
  totalSize: number;
  onScroll: () => void;
}

export interface FollowerGeometryProps extends PanelGeometryProps {
  isFollower: true;
  onWheel: (event: React.WheelEvent<HTMLDivElement>) => void;
}

export interface ReaderPanels {
  master: {
    scrollRef: React.RefObject<HTMLDivElement | null>;
    virtualizer: Virtualizer<HTMLDivElement, Element>;
  };
  /** Every panel's rows measured afresh, for the reading anchor's relayout. */
  relayout: () => void;
  panels: {
    translation: PanelGeometryProps;
    original: FollowerGeometryProps;
    characterOnly: FollowerGeometryProps;
  };
  pageBy: (direction: 1 | -1) => void;
}

/** The Reader's three panels: the translation is the scroll master, and the other two follow it
 * (GLOSSARY.md, "Reader Panels"). */
export function useReaderPanels({
  lineCount,
  getLine,
  requestRange,
  textKey,
}: UseReaderPanelsOptions): ReaderPanels {
  const charCountAt = useCallback(
    (index: number): number => getLine(index)?.length ?? 0,
    [getLine]
  );

  const isBlankAt = useCallback((index: number): boolean => isBlankLine(getLine(index)), [getLine]);

  const translation = useReaderPanel({
    lineCount,
    emPerChar: EM_PER_CHAR_TRANSLATION,
    charCountAt,
    isBlankAt,
    seedKey: { textKey, panel: 'translation' },
  });
  const original = useReaderPanel({
    lineCount,
    emPerChar: EM_PER_CHAR_ORIGINAL,
    charCountAt,
    isBlankAt,
    seedKey: { textKey, panel: 'original' },
  });
  const characterOnly = useReaderPanel({
    lineCount,
    emPerChar: EM_PER_CHAR_CHARACTER_ONLY,
    charCountAt,
    isBlankAt,
    seedKey: { textKey, panel: 'characterOnly' },
  });

  // A no-op outside `bun run profile:reader` (src/profiling/ProfilingHooks.ts). Called in
  // render, before `getVirtualItems` below builds the row positions for the first time.
  reportVirtualizer('translation', translation.virtualizer);
  reportVirtualizer('original', original.virtualizer);
  reportVirtualizer('characterOnly', characterOnly.virtualizer);

  const masterScrollRef = translation.scrollRef;

  // The followers render the same lines, so the master's range is everyone's. The deps are the two
  // indices, not the row array, which also changes whenever a row is measured.
  const masterRows = translation.virtualizer.getVirtualItems();
  const firstIndex = masterRows.length > 0 ? masterRows[0].index : 0;
  const lastIndex = masterRows.length > 0 ? masterRows[masterRows.length - 1].index : 0;
  useEffect(() => {
    requestRange(firstIndex - PREFETCH_LINES, lastIndex + 1 + PREFETCH_LINES);
  }, [firstIndex, lastIndex, requestRange]);

  const { onMasterScroll, onFollowerScroll, resync } = usePanelSync({
    master: translation,
    followers: [original, characterOnly],
    lineCount,
  });

  // A row measured at a new height moves the rows below it in its own panel only, with no scroll
  // event to notice it. The panel's total size changes with it, so that is the signal.
  const translationTotalSize = translation.virtualizer.getTotalSize();
  const originalTotalSize = original.virtualizer.getTotalSize();
  const characterOnlyTotalSize = characterOnly.virtualizer.getTotalSize();
  useEffect(() => {
    resync();
  }, [translationTotalSize, originalTotalSize, characterOnlyTotalSize, resync]);

  // The followers are `overflow: hidden`, so a wheel does not scroll one by itself.
  const forwardWheelToMaster = useCallback(
    (event: React.WheelEvent<HTMLDivElement>): void => {
      const scrollEl = masterScrollRef.current;
      if (!scrollEl) return;
      scrollEl.scrollTop += event.deltaY;
    },
    [masterScrollRef]
  );

  const pageBy = useCallback(
    (direction: 1 | -1): void => {
      const scrollEl = masterScrollRef.current;
      if (!scrollEl) return;
      scrollEl.scrollTop += direction * scrollEl.clientHeight * PAGE_FRACTION;
    },
    [masterScrollRef]
  );

  // Stable, not inline arrows: the panels are memoized.
  const onOriginalScroll = useCallback((): void => onFollowerScroll(0), [onFollowerScroll]);
  const onCharacterOnlyScroll = useCallback((): void => onFollowerScroll(1), [onFollowerScroll]);

  const translationVirtualizer = translation.virtualizer;
  const originalVirtualizer = original.virtualizer;
  const characterOnlyVirtualizer = characterOnly.virtualizer;
  const relayout = useCallback((): void => {
    remeasureRows(translationVirtualizer);
    remeasureRows(originalVirtualizer);
    remeasureRows(characterOnlyVirtualizer);
  }, [translationVirtualizer, originalVirtualizer, characterOnlyVirtualizer]);

  return {
    master: { scrollRef: masterScrollRef, virtualizer: translation.virtualizer },
    relayout,
    panels: {
      translation: {
        scrollRef: masterScrollRef,
        virtualizer: translation.virtualizer,
        rows: masterRows,
        totalSize: translationTotalSize,
        onScroll: onMasterScroll,
      },
      original: {
        scrollRef: original.scrollRef,
        virtualizer: original.virtualizer,
        rows: original.virtualizer.getVirtualItems(),
        totalSize: originalTotalSize,
        onScroll: onOriginalScroll,
        isFollower: true,
        onWheel: forwardWheelToMaster,
      },
      characterOnly: {
        scrollRef: characterOnly.scrollRef,
        virtualizer: characterOnly.virtualizer,
        rows: characterOnly.virtualizer.getVirtualItems(),
        totalSize: characterOnlyTotalSize,
        onScroll: onCharacterOnlyScroll,
        isFollower: true,
        onWheel: forwardWheelToMaster,
      },
    },
    pageBy,
  };
}
