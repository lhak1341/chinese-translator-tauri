import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { setReadingPosition } from '../utils/reader/records/BookRecordsBackend';
import { registerPendingPositionFlush } from '../utils/reader/PendingPositionFlush';
import {
  ReadingAnchor,
  type ReadingAnchorInputs,
  type ReadingAnchorSnapshot,
} from '../utils/reader/panels/ReadingAnchor';
import type { ReadingPosition } from '../types/ReaderTypes';
import type { TranslationVersion } from '../utils/reader/ReaderEngine';
import { useAppearanceVersion } from './useAppearanceVersion';

export interface UseReadingAnchorOptions extends ReadingAnchorInputs {
  fingerprint: string;
  /** Where this book was left off; `null` means it was never opened before. */
  initialPosition: ReadingPosition | null;
  /** Whether the Reader is the visible tab. */
  isActive: boolean;
  /** Changes when every row is about to be translated again: a reload of today's engine, a new
   * index of the native one, or a change between the two. */
  translationVersion: TranslationVersion;
}

export interface UseReadingAnchorResult extends ReadingAnchorSnapshot {
  /** The anchor's line right now, not as of the last render. */
  readLine: () => number;
  /** The master panel's scroll handler. */
  onScroll: () => void;
  /** The reading surface's wheel handler: a wheel ends a running re-anchor. */
  onWheel: () => void;
  /** Every programmatic jump — see `ReadingAnchor.scrollToLine`. */
  scrollToLine: (line: number) => void;
}

/**
 * The Reader's `ReadingAnchor`, adapted to React: re-renders when the anchor line or the
 * viewport line count changes, and turns the book, tab, reload and Appearance signals —
 * plus the reader's own pointer and keys, heard on `window`, and the wheel, heard on the
 * reading surface only (`onWheel`) — into calls on it.
 */
export function useReadingAnchor({
  fingerprint,
  initialPosition,
  isActive,
  translationVersion,
  master,
  relayout,
  lineCount,
  isRefilling,
}: UseReadingAnchorOptions): UseReadingAnchorResult {
  const [anchor] = useState(() => new ReadingAnchor({ persist: setReadingPosition }));
  anchor.setInputs({ master, relayout, lineCount, isRefilling });

  const snapshot = useSyncExternalStore(anchor.subscribe, anchor.getSnapshot);

  // Read only on open: the position a book opened with is the one to restore. `fingerprint`
  // is fixed per instance (`BookReader` is keyed by it), so this runs once per book.
  const initialPositionRef = useRef(initialPosition);
  initialPositionRef.current = initialPosition;
  useEffect(() => {
    anchor.open(fingerprint, initialPositionRef.current);
    return () => anchor.close();
  }, [anchor, fingerprint]);

  useEffect(() => {
    anchor.setActive(isActive);
  }, [anchor, isActive]);

  const previousVersionRef = useRef(translationVersion);
  useEffect(() => {
    if (previousVersionRef.current === translationVersion) return;
    previousVersionRef.current = translationVersion;
    anchor.engineReloaded();
  }, [anchor, translationVersion]);

  const appearanceVersion = useAppearanceVersion();
  useEffect(() => {
    // Version 0 is the initial render, not a change: nothing has been measured yet.
    if (appearanceVersion !== 0) anchor.appearanceChanged();
  }, [anchor, appearanceVersion]);

  // Re-measure whenever the rendered range moves — the first paint, a window resize (rows
  // enter or leave), a row growing as its translation lands. The deps are the two indices,
  // not the row array: the virtualizer returns a fresh array every render.
  const rows = master.virtualizer.getVirtualItems();
  const firstIndex = rows.length > 0 ? rows[0].index : 0;
  const lastIndex = rows.length > 0 ? rows[rows.length - 1].index : 0;
  useEffect(() => {
    anchor.onRangeChange();
  }, [anchor, firstIndex, lastIndex]);

  // No `wheel` listener here: adding the first one to `window` restyles the whole document
  // in WebKit on every open (#90). The wheel arrives through `onWheel` instead.
  useEffect(() => {
    const handleInput = (event: Event): void => {
      anchor.userInput({ type: event.type, key: (event as KeyboardEvent).key });
    };
    window.addEventListener('keydown', handleInput);
    window.addEventListener('pointerdown', handleInput);
    return () => {
      window.removeEventListener('keydown', handleInput);
      window.removeEventListener('pointerdown', handleInput);
    };
  }, [anchor]);

  // Let App.jsx's window-close-requested handler reach this book's pending write.
  useEffect(() => {
    registerPendingPositionFlush(() => anchor.flush());
    return () => registerPendingPositionFlush(null);
  }, [anchor]);

  // Stable for the component's life: the panels they reach are memoized.
  const actions = useMemo(
    () => ({
      readLine: () => anchor.readLine(),
      onScroll: () => anchor.onScroll(),
      onWheel: () => anchor.userInput({ type: 'wheel' }),
      scrollToLine: (line: number) => anchor.scrollToLine(line),
    }),
    [anchor]
  );

  return { ...snapshot, ...actions };
}
