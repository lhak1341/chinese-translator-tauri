import { useEffect, useSyncExternalStore } from 'react';
import type { BookLinesStore } from '../utils/reader/BookLinesStore';

export interface BookLineWindow {
  /** The line's text, or `undefined` while its page is still in flight. */
  getLine: (index: number) => string | undefined;
  /**
   * Bumped every time a page lands.
   *
   * `getLine` is referentially stable and reads the live pages, so nothing downstream can
   * tell from its identity that new lines exist. Anything that plans work over line text —
   * the translation window, whose chunk plan stops at the first unfetched line — depends on
   * this instead.
   */
  linesVersion: number;
  /** Ask for every page covering `[start, end)`. Already-loaded pages are free. */
  requestRange: (start: number, end: number) => void;
  /** Set while a page inside the window failed to load; the reading view surfaces it rather than showing blanks. */
  error: string | null;
}

/**
 * Windowed access to an open book's lines, adapted to React from `BookLinesStore`, which
 * owns the pages, the in-flight set, eviction and the failed-page rule.
 *
 * The store is `BookOpening`'s: it makes one per open and fetches the first pages into it
 * before the Reader mounts (src/utils/reader/CLAUDE.md). This only follows it, opening it
 * on mount and closing it on unmount; StrictMode runs both twice on one instance.
 */
export function useBookLines(store: BookLinesStore): BookLineWindow {
  const { linesVersion, error } = useSyncExternalStore(store.subscribe, store.getSnapshot);

  useEffect(() => {
    store.open();
    return () => store.close();
  }, [store]);

  return { getLine: store.getLine, linesVersion, requestRange: store.requestRange, error };
}
