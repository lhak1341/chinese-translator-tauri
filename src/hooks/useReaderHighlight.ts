import { useCallback, useEffect, useState } from 'react';
import { isSameHighlight } from '../utils/reader/ReaderHighlight';
import type { ReaderHighlight } from '../utils/reader/ReaderHighlight';

/**
 * The lit semantic unit shared across the Reader's three panels, or `null`.
 *
 * One piece of state for every panel: a unit is the same unit on both sides of the
 * translation, so lighting the Vietnamese lights the Chinese it came from with no mapping
 * step in between — which is the whole reason the panels key off a chunk key plus an index
 * rather than off text positions. With the native engine the unit is an entry, named by the Chinese
 * it covers (`ReaderHighlight.ts`).
 *
 * One book per instance: `BookReader` is keyed by fingerprint, so a highlight never
 * outlives its book.
 */
export function useReaderHighlight(
  engineVersion: number,
  isNativeEngineOn: boolean
): {
  highlight: ReaderHighlight | null;
  toggleHighlight: (next: ReaderHighlight) => void;
} {
  const [highlight, setHighlight] = useState<ReaderHighlight | null>(null);

  // A chunk key is a line range, and the same range holds different Vietnamese after a
  // dictionary reload — a highlight kept across one would light an unrelated word. Neither engine
  // can find the other's. The native engine's names Chinese characters, so it is kept over an edit
  // and lights whatever entry holds them then (`isSameHighlight`); a new engine of today's is
  // nothing to it.
  const resetKey = isNativeEngineOn ? 'native' : engineVersion;
  useEffect(() => {
    setHighlight(null);
  }, [resetKey]);

  /** Click a run to light it, click it again to clear — same gesture in every panel. */
  const toggleHighlight = useCallback((next: ReaderHighlight): void => {
    setHighlight((current) => (isSameHighlight(current, next) ? null : next));
  }, []);

  return { highlight, toggleHighlight };
}
