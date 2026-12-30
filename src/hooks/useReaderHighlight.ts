import { useCallback, useState } from 'react';
import type { NativeEntry } from '../utils/reader/NativeLines';
import { isSameHighlight } from '../utils/reader/ReaderHighlight';

/**
 * The lit entry shared across the Reader's three panels, or `null`.
 *
 * One piece of state for every panel: an entry is named by the Chinese it covers, so lighting the
 * Vietnamese lights the Chinese it came from with no mapping step in between. It is kept over a
 * dictionary edit, and lights whatever entry holds its characters then (`isSameHighlight`).
 *
 * One book per instance: `BookReader` is keyed by fingerprint, so a highlight never
 * outlives its book.
 */
export function useReaderHighlight(): {
  highlight: NativeEntry | null;
  toggleHighlight: (next: NativeEntry) => void;
} {
  const [highlight, setHighlight] = useState<NativeEntry | null>(null);

  /** Click a run to light it, click it again to clear — same gesture in every panel. */
  const toggleHighlight = useCallback((next: NativeEntry): void => {
    setHighlight((current) => (isSameHighlight(current, next) ? null : next));
  }, []);

  return { highlight, toggleHighlight };
}
