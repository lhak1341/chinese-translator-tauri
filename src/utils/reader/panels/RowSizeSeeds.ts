import type { VirtualItem } from '@tanstack/react-virtual';
import type { ColumnMetrics } from './ColumnMetrics';
import type { Panel } from '../PanelRows';

/**
 * Row sizes kept from a Reader panel's last mount, so the next mount of the same book starts from
 * them (#105, #116). Without a seed, every mount walks each panel's rows twice: on estimates, then
 * again once the first rows and the column are measured. On a reopen that second set of walks is
 * 10–15 ms of the mount frame.
 *
 * A seed is only right for the text and the column it was measured on. `textKey` covers the text.
 * A seed taken under other Appearance settings is not used. `useReaderPanel` drops the seeded
 * sizes if the column's first measurement differs (a resized window).
 *
 * In memory only, and for the last book only: a reopen is of the same book.
 */
export interface RowSizeSeed {
  /** The virtualizer's `takeSnapshot()` at unmount: the rows measured so far, not every line. */
  items: VirtualItem[];
  metrics: ColumnMetrics;
  /** `currentAppearance()` when the seed was taken. */
  appearance: string;
}

export interface RowSizeSeedKey {
  /** From `readerTextKey`. */
  textKey: string;
  panel: Panel;
}

let lastBook: { textKey: string; seeds: Map<Panel, RowSizeSeed> } | null = null;

/**
 * What decides the text a panel renders. The fingerprint covers only the file's size and first
 * 64 KB, so a file replaced on disk can keep its key.
 */
export function readerTextKey(
  fingerprint: string,
  encoding: string,
  omissions: readonly string[]
): string {
  return JSON.stringify([fingerprint, encoding, omissions]);
}

export function keepRowSizeSeed(key: RowSizeSeedKey, seed: RowSizeSeed): void {
  if (!lastBook || lastBook.textKey !== key.textKey) {
    lastBook = { textKey: key.textKey, seeds: new Map() };
  }
  lastBook.seeds.set(key.panel, seed);
}

export function rowSizeSeedFor(key: RowSizeSeedKey): RowSizeSeed | undefined {
  const seed = lastBook?.textKey === key.textKey ? lastBook.seeds.get(key.panel) : undefined;
  return seed?.appearance === currentAppearance() ? seed : undefined;
}

/**
 * The Appearance settings in force: every one is a custom property on the root element's
 * inline style (ADR-024), so its text changes whenever any of them does.
 */
export function currentAppearance(): string {
  return document.documentElement.getAttribute('style') ?? '';
}

/** Tests only. */
export function forgetRowSizeSeeds(): void {
  lastBook = null;
}
