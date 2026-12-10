import { extractErrorMessage } from '../errorHelpers';
import { logger } from '../logger';
import type { ReadingPosition } from '../../types/ReaderTypes';
import { compileOmissions } from './Omissions';

/**
 * Lines fetched per IPC round trip. Large enough that a fast scroll does not issue a
 * request per row, small enough that a page is cheap to decode and hold.
 */
export const LINES_PER_PAGE = 500;

/**
 * Pages kept on each side of the requested range. Everything further out is dropped.
 *
 * Without this the frontend accumulates every page it ever touched, so reading a
 * 75,000-line novel straight through ends with the whole document resident — the exact
 * thing windowing exists to avoid. Eight pages either side is 4,000 lines of slack, far
 * more than any viewport plus overscan, so ordinary scrolling never re-fetches.
 */
export const PAGE_KEEP_RADIUS = 8;

/**
 * The pages a Reader opens on: page 0, where the panels mount (#88), and the saved
 * position's page, where the restore lands. `BookOpening` fetches them before the mount
 * (`BookLinesStore.fetchPages`, src/utils/reader/CLAUDE.md).
 */
export function openingPages(position: ReadingPosition | null): number[] {
  const saved = position ? Math.floor(position.line / LINES_PER_PAGE) : 0;
  return saved > 0 ? [0, saved] : [0];
}

export interface BookLinesInputs {
  fingerprint: string;
  lineCount: number;
  /** The book's Omissions, hidden from every line as its page lands (`Omissions.ts`).
   * Read once: a changed list remounts the reader, so no cached line or translation made
   * from the old text survives. */
  omissions?: readonly string[];
}

export interface BookLinesSnapshot {
  /**
   * Bumped every time a page lands in the window.
   *
   * `getLine` is referentially stable and reads the live pages, so nothing downstream can
   * tell from its identity that new lines exist. Anything that plans work over line text —
   * the translation window, whose chunk plan stops at the first unfetched line — depends on
   * this instead. Eviction does not bump it: it only runs inside `requestRange`, whose
   * caller is reading lines near the same viewport.
   */
  linesVersion: number;
  /**
   * The message of the oldest failed page still inside the window, else `null`. Another
   * page landing does not clear it — the failed page is still blank — only that page
   * landing on a retry, or the reader scrolling out of its reach, does.
   */
  error: string | null;
}

/**
 * Windowed access to one open book's lines.
 *
 * The whole document never enters the frontend: pages are fetched around the viewport,
 * held in a plain `Map`, and dropped once the reader is far enough away. Line numbers are
 * the file's own, blank lines included — the backend deliberately does not compact them,
 * so index N here is line N there. A book's Omissions are already gone from every line
 * this hands out; a line they emptied is `''`, a blank line.
 *
 * One book per instance: `BookReader` is keyed by fingerprint (ADR-050), so the inputs are
 * read once, at construction. The store starts open; `close()` drops every result still in
 * flight, and `open()` lifts a `close()` so a remount can reuse the instance. `subscribe`
 * and `getSnapshot` follow `useSyncExternalStore`.
 */
export class BookLinesStore {
  private readonly fingerprint: string;
  private readonly lineCount: number;
  private readonly omit: (line: string) => string;

  private readonly pages = new Map<number, string[]>();
  /** Each page's read still in flight, so a second asker waits on the same one. */
  private readonly inFlight = new Map<number, Promise<void>>();
  /**
   * Pages `fetchPages` fetched, kept whatever the window until a `requestRange` covers
   * them. The panels' first range is at line 0, so without the pin the saved position's
   * page would be evicted, or dropped as it lands, before the restore reaches it.
   */
  private readonly pinned = new Set<number>();
  /** Page → message, in failure order. Only pages inside the window are kept. */
  private readonly failed = new Map<number, string>();
  /** The pages covered by the latest `requestRange`; the keep window is this ± the radius. */
  private firstPage = 0;
  private lastPage = -1;

  private closed = false;
  private snapshot: BookLinesSnapshot = { linesVersion: 0, error: null };
  private readonly listeners = new Set<() => void>();

  constructor({ fingerprint, lineCount, omissions = [] }: BookLinesInputs) {
    this.fingerprint = fingerprint;
    this.lineCount = lineCount;
    this.omit = compileOmissions(omissions);
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = (): BookLinesSnapshot => this.snapshot;

  /** Idempotent. Lifts a `close()`; a store that was never closed is already open. */
  open(): void {
    this.closed = false;
  }

  /** Results still in flight are dropped when they land. */
  close(): void {
    this.closed = true;
  }

  /** The line's text, or `undefined` while its page is not loaded. A real blank line is `''`. */
  getLine = (index: number): string | undefined => {
    const page = this.pages.get(Math.floor(index / LINES_PER_PAGE));
    return page?.[index % LINES_PER_PAGE];
  };

  /**
   * Fetch these pages and keep them until a `requestRange` covers them; resolves once each
   * has landed or failed, never rejects. A failed page is not kept: the range that next
   * covers it fetches it again, under the failed-page rule.
   */
  async fetchPages(pages: readonly number[]): Promise<void> {
    if (this.closed || this.lineCount === 0) return;
    const lastPageOfBook = Math.floor((this.lineCount - 1) / LINES_PER_PAGE);
    const wanted = [...new Set(pages)].filter((page) => page >= 0 && page <= lastPageOfBook);
    for (const page of wanted) this.pinned.add(page);
    await Promise.all(wanted.map((page) => this.fetchPage(page)));
  }

  /** Ask for every page covering `[start, end)`. Already-loaded pages are free. */
  requestRange = (start: number, end: number): void => {
    if (this.closed || this.lineCount === 0) return;
    this.firstPage = Math.max(0, Math.floor(start / LINES_PER_PAGE));
    this.lastPage = Math.floor(Math.max(0, Math.min(end, this.lineCount) - 1) / LINES_PER_PAGE);

    for (let page = this.firstPage; page <= this.lastPage; page += 1) {
      this.pinned.delete(page);
      void this.fetchPage(page);
    }

    // Drop what the reader has scrolled away from, so memory tracks the window rather
    // than the distance read.
    let failureCleared = false;
    for (const page of this.pages.keys()) {
      if (!this.keeps(page)) this.pages.delete(page);
    }
    for (const page of this.failed.keys()) {
      if (!this.inWindow(page)) failureCleared = this.failed.delete(page) || failureCleared;
    }
    if (failureCleared) this.publish(false);
  };

  private inWindow(page: number): boolean {
    return page >= this.firstPage - PAGE_KEEP_RADIUS && page <= this.lastPage + PAGE_KEEP_RADIUS;
  }

  /** A page is kept while it is in the window or pinned. */
  private keeps(page: number): boolean {
    return this.inWindow(page) || this.pinned.has(page);
  }

  private fetchPage(page: number): Promise<void> {
    if (this.pages.has(page)) return Promise.resolve();
    const inFlight = this.inFlight.get(page);
    if (inFlight) return inFlight;
    const read = this.readPage(page).finally(() => this.inFlight.delete(page));
    this.inFlight.set(page, read);
    return read;
  }

  private async readPage(page: number): Promise<void> {
    const start = page * LINES_PER_PAGE;
    const end = Math.min(start + LINES_PER_PAGE, this.lineCount);
    try {
      const result = await window.electronAPI.readBookLines(this.fingerprint, start, end);
      if (this.closed || !this.keeps(page)) return;
      this.pages.set(page, result.lines.map(this.omit));
      this.failed.delete(page);
      this.publish(true);
    } catch (cause) {
      if (this.closed) return;
      logger.error('Failed to read book lines:', cause);
      this.pinned.delete(page);
      if (!this.inWindow(page)) return;
      this.failed.set(page, extractErrorMessage(cause));
      this.publish(false);
    }
  }

  /** Replace the snapshot when something a subscriber can see changed, then notify. */
  private publish(pageLanded: boolean): void {
    const error = this.failed.values().next().value ?? null;
    if (!pageLanded && error === this.snapshot.error) return;
    this.snapshot = {
      linesVersion: this.snapshot.linesVersion + (pageLanded ? 1 : 0),
      error,
    };
    for (const listener of this.listeners) listener();
  }
}
