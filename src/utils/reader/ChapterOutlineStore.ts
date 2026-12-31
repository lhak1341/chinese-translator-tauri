import { extractErrorMessage } from '../errorHelpers';
import { logger } from '../logger';
import { setChapterOutline, setManualChapterPattern } from './records/BookRecordsBackend';
import { patternInEffect } from './ChapterNavigation';
import type {
  ChapterHeader,
  ChapterOutlineSummary,
  ChapterPatternCandidate,
  ChapterPatternId,
} from '../../types/ReaderTypes';

/**
 * One open book's chapter outline.
 *
 * Election is the expensive path (a regex pass per candidate pattern over the whole book), so it
 * runs only when the record holds no outline: on the first open, or after a reopen in another
 * encoding dropped it (`refreshBookRecord`). Every other open fetches one pattern's headers.
 *
 * Three orderings are the module's reason to exist:
 * - **Headers: the newest request wins.** The mount fetch and an override's fetch share a
 *   fingerprint, so only the one that *started* last may apply its result, whichever
 *   resolves last.
 * - **Election's outcome always lands.** `candidates` and the elected pattern are not an
 *   override's to discard, so they have no counter. The headers that follow are fetched
 *   against the override as it is when election resolves, not as the book opened.
 * - **The override is written at the moment it is chosen**, not after its headers arrive, which
 *   two quick picks can resolve in the other order.
 *
 * One book per instance (`BookReader` is keyed by fingerprint, ADR-050).
 */

export interface ChapterOutlineInputs {
  fingerprint: string;
  /** The book record's at open time; `null` when election has to run. */
  cachedOutline: ChapterOutlineSummary | null;
  /** The book record's at open time. */
  cachedManualPattern: ChapterPatternId | null;
}

export interface ChapterOutlineSnapshot {
  /** The active pattern's, in ascending line order. */
  headers: ChapterHeader[];
  /** Every pattern, elected or not, for the override control. */
  candidates: ChapterPatternCandidate[];
  /** `patternInEffect`. */
  activePattern: ChapterPatternId | null;
  isOverridden: boolean;
  isLoading: boolean;
  error: string | null;
}

export class ChapterOutlineStore {
  private readonly fingerprint: string;
  private readonly cachedOutline: ChapterOutlineSummary | null;
  private readonly listeners = new Set<() => void>();

  private headers: ChapterHeader[] = [];
  private candidates: ChapterPatternCandidate[];
  private elected: ChapterPatternId | null;
  private manual: ChapterPatternId | null;
  private isLoading = true;
  private error: string | null = null;
  private snapshot: ChapterOutlineSnapshot;

  /** The newest; `pattern` is `undefined` before any. */
  private request: { id: number; pattern: ChapterPatternId | null | undefined; settled: boolean } =
    { id: 0, pattern: undefined, settled: true };
  /** True until the first election has failed, or the write of its outcome has finished. */
  private electionPending: boolean;

  private opened = false;
  private closed = false;

  constructor({ fingerprint, cachedOutline, cachedManualPattern }: ChapterOutlineInputs) {
    this.fingerprint = fingerprint;
    this.cachedOutline = cachedOutline;
    this.candidates = cachedOutline?.candidates ?? [];
    this.elected = cachedOutline?.pattern ?? null;
    this.manual = cachedManualPattern;
    this.electionPending = cachedOutline === null;
    this.snapshot = this.buildSnapshot();
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = (): ChapterOutlineSnapshot => this.snapshot;

  /** Idempotent: a second call (a remount) only lifts a `close()`. */
  open(): void {
    this.closed = false;
    if (this.opened) return;
    this.opened = true;
    void this.resolveOnOpen();
  }

  /** Late results are dropped and nothing more is written. */
  close(): void {
    this.closed = true;
  }

  /** `null` goes back to election's pattern. */
  setOverride = (pattern: ChapterPatternId | null): void => {
    if (this.closed) return;
    this.manual = pattern;
    this.isLoading = true;
    this.error = null;
    this.publish();
    void setManualChapterPattern(this.fingerprint, pattern).catch((cause: unknown) => {
      logger.error('Failed to persist the chapter pattern override:', cause);
    });
    void this.resolveHeaders(patternInEffect(pattern, this.elected));
  };

  private buildSnapshot(): ChapterOutlineSnapshot {
    return {
      headers: this.headers,
      candidates: this.candidates,
      activePattern: patternInEffect(this.manual, this.elected),
      isOverridden: this.manual !== null,
      isLoading: this.isLoading,
      error: this.error,
    };
  }

  private publish(): void {
    this.snapshot = this.buildSnapshot();
    this.listeners.forEach((listener) => listener());
  }

  /** Loading ends with the newest request, once no election is still running. */
  private async resolveHeaders(
    pattern: ChapterPatternCandidate['pattern'] | null,
    known?: ChapterHeader[]
  ): Promise<void> {
    const request = this.request;
    const id = (request.id += 1);
    request.pattern = pattern;
    request.settled = false;
    const isNewest = () => request.id === id && !this.closed;
    try {
      const next =
        known ??
        (pattern
          ? await window.electronAPI.chapterHeadersForPattern(this.fingerprint, pattern)
          : []);
      if (!isNewest()) return;
      this.headers = next;
      this.publish();
    } catch (cause) {
      if (!isNewest()) return;
      logger.error('Failed to load chapter headers:', cause);
      this.error = extractErrorMessage(cause);
      this.publish();
    } finally {
      if (isNewest()) {
        request.settled = true;
        if (!this.electionPending) {
          this.isLoading = false;
          this.publish();
        }
      }
    }
  }

  private async resolveOnOpen(): Promise<void> {
    if (this.cachedOutline) {
      await this.resolveHeaders(patternInEffect(this.manual, this.cachedOutline.pattern));
      return;
    }
    try {
      const outline = await window.electronAPI.detectChapterOutline(this.fingerprint);
      if (this.closed) return;
      this.elected = outline.elected;
      this.candidates = outline.candidates;
      this.publish();
      try {
        await setChapterOutline(this.fingerprint, {
          pattern: outline.elected,
          candidates: outline.candidates,
        });
      } catch (cause) {
        logger.error('Failed to cache the chapter outline:', cause);
      }
      if (this.closed) return;
      this.electionPending = false;

      // Against the override as it is now, not as the book opened: one chosen while
      // election ran has already fetched its own pattern's headers, and going back to Auto
      // meanwhile fetched none (nothing was elected yet to fetch).
      const effective = patternInEffect(this.manual, outline.elected);
      if (this.request.pattern === effective) {
        if (this.request.settled) {
          this.isLoading = false;
          this.publish();
        }
      } else {
        // The election call already returned the winner's headers.
        await this.resolveHeaders(
          effective,
          effective === outline.elected ? outline.headers : undefined
        );
      }
    } catch (cause) {
      if (this.closed) return;
      this.electionPending = false;
      logger.error('Failed to load the chapter outline:', cause);
      this.error = extractErrorMessage(cause);
      if (this.request.settled) this.isLoading = false;
      this.publish();
    }
  }
}
