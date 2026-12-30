import { useCallback, useState } from 'react';
import type { NativeEntry } from '../utils/reader/NativeLines';
import { isSameHighlight } from '../utils/reader/ReaderHighlight';

/**
 * One lit entry for all three panels: an entry is named by the Chinese it covers, so lighting the
 * Vietnamese lights the Chinese it came from. It is kept over a dictionary edit, and lights
 * whatever entry holds its characters then (`isSameHighlight`). `BookReader` is keyed by
 * fingerprint, so it never outlives its book.
 */
export function useReaderHighlight(): {
  highlight: NativeEntry | null;
  toggleHighlight: (next: NativeEntry) => void;
} {
  const [highlight, setHighlight] = useState<NativeEntry | null>(null);

  const toggleHighlight = useCallback((next: NativeEntry): void => {
    setHighlight((current) => (isSameHighlight(current, next) ? null : next));
  }, []);

  return { highlight, toggleHighlight };
}
