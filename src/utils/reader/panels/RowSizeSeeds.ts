import type { VirtualItem } from '@tanstack/react-virtual';
import type { ColumnMetrics } from './ColumnMetrics';
import type { Panel } from '../PanelRows';

/**
 * Row sizes kept from a Reader panel's last mount, so the next mount of the same book
 * starts from them (#105, #116).
 *
 * Without a seed, every mount walks each panel's rows twice: once on estimates, then again
 * when the first rows are measured and the measured column metrics come in. On a reopen
 * that second walk set is 10–15 ms of the mount frame. Seeded, the rows mount at the size
 * they had and start no walk, and the estimates use the column as it was measured.
 *
 * A seed is only right for the text and the column it was measured on. The text is the
 * key: the book, its encoding and its omissions (`textKey`). Appearance is checked before
 * the mount: a seed taken under other Appearance settings (any font, size or spacing
 * change while the shelf showed) is not used at all. The column's width is checked when the
 * panel first measures it: `useReaderPanel` drops the seeded sizes if the metrics differ (a
 * resized window, or the Candidate finder taking room).
 *
 * In memory only, and for the last book only: one panel's seed is a `VirtualItem` per line
 * (about 78,000 for a long book), and the reopen is the same book.
 */
export interface RowSizeSeed {
  /** The virtualizer's `takeSnapshot()` at unmount. */
  items: VirtualItem[];
  /** The column metrics measured when the seed was taken. */
  metrics: ColumnMetrics;
  /** The Appearance settings it was measured under: `currentAppearance()` then. */
  appearance: string;
}

/** Which seed: the text it was measured on, and the panel. */
export interface RowSizeSeedKey {
  /** The book's text as the panels render it: see `readerTextKey`. */
  textKey: string;
  panel: Panel;
}

let lastBook: { textKey: string; seeds: Map<Panel, RowSizeSeed> } | null = null;

/** The text a seed is good for: the same bytes, decoded the same way, with the same
 * omissions hidden. */
export function readerTextKey(
  fingerprint: string,
  encoding: string,
  omissions: readonly string[]
): string {
  return JSON.stringify([fingerprint, encoding, omissions]);
}

/** Keep a panel's seed, replacing any other book's. */
export function keepRowSizeSeed(key: RowSizeSeedKey, seed: RowSizeSeed): void {
  if (!lastBook || lastBook.textKey !== key.textKey) {
    lastBook = { textKey: key.textKey, seeds: new Map() };
  }
  lastBook.seeds.set(key.panel, seed);
}

/** The panel's seed for this text, if its last mount left one under the Appearance
 * settings in force now. */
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

/** Tests only: start with no seed. */
export function forgetRowSizeSeeds(): void {
  lastBook = null;
}
