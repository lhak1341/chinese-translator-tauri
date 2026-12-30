import { useEffect, useSyncExternalStore } from 'react';
import type { BookLinesStore } from '../utils/reader/BookLinesStore';

export interface BookLineWindow {
  /** The line's text, or `undefined` while its page is still in flight. */
  getLine: (index: number) => string | undefined;
  /** Bumped every time a page lands. `getLine` keeps its identity then, so anything that plans
   * work over line text depends on this instead. */
  linesVersion: number;
  requestRange: (start: number, end: number) => void;
  /** Set while a page inside the window is blank because it failed to load. */
  error: string | null;
}

/**
 * `BookLinesStore`, adapted to React. The store is `BookOpening`'s: it makes one per open and
 * fetches the first pages into it before the Reader mounts (src/utils/reader/CLAUDE.md).
 * StrictMode closes and reopens the same instance.
 */
export function useBookLines(store: BookLinesStore): BookLineWindow {
  const { linesVersion, error } = useSyncExternalStore(store.subscribe, store.getSnapshot);

  useEffect(() => {
    store.open();
    return () => store.close();
  }, [store]);

  return { getLine: store.getLine, linesVersion, requestRange: store.requestRange, error };
}
