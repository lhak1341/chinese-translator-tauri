import { extractErrorMessage } from '../errorHelpers';
import { logger } from '../logger';
import { saveAppConfig } from '../appConfig';
import { yieldFrame } from '../frameYield';
import { readSettledRecords, recordBookOpened } from './records/BookRecordsBackend';
import { emptyBookRecord } from './records/BookRecord';
import { BookLinesStore, openingPages } from './BookLinesStore';
import { warmOpeningChunks } from './ReaderWarmUp';
import type { TranslationChunkCache } from './TranslationChunkCache';
import type { FillEngineCalls } from './WindowedTranslationFill';
import type {
  BookBinding,
  BookDictionarySet,
  BookRecord,
  EncodingReport,
  LibraryBook,
  OpenBook,
  OpenBookResult,
} from '../../types/ReaderTypes';

/** A book ready to be read: everything the Reader mounts with. */
export interface ReadingSession {
  book: OpenBook;
  encoding: EncodingReport;
  /** Its record as of this opening. Not kept current while reading — the position and outline
   * are written straight to disk from elsewhere — which is why a reopen re-reads it. */
  record: BookRecord;
  /** This opening's lines, the first pages already fetched. */
  lines: BookLinesStore;
  /** The opening chunks a reopen translated before the mount, for the Reader's Window Filler
   * to take over (`warmOpeningChunks`); `null` for a full open or an Omissions reload, which
   * do not warm. */
  warmCache: TranslationChunkCache | null;
}

export type OpeningOutcome =
  | { kind: 'opened'; session: ReadingSession }
  /** The file was not decoded: its encoding is the reader's to choose. */
  | { kind: 'needsEncoding'; book: LibraryBook; report: EncodingReport }
  | { kind: 'failed'; message: string }
  /** The reader did something else meanwhile, or this repeats the opening in progress: there
   * is nothing to show. */
  | { kind: 'superseded' };

export interface BookOpeningDeps {
  announceOpenBook: (
    book: Pick<OpenBook, 'fingerprint' | 'fileName' | 'title'>,
    binding: BookBinding | null,
    dictionarySet: BookDictionarySet | null
  ) => Promise<void>;
  announceClosedBook: () => void;
  /** The library folder setting; `null` is the default folder. */
  getLibraryPath: () => string | null;
  /** The engine version now, which the warm-up's cache is stamped with. */
  getEngineVersion: () => number;
  /** What the warm-up plans with: the last mount's viewport height in lines (0 until a Reader
   * has measured one) and the overscan. */
  getViewport: () => { viewportLines: number; overscanLines: number };
  engine: FillEngineCalls;
}

export interface BookOpening {
  /** Open a book. The book last shown skips the decode while Rust still holds it, and is
   * decoded with the encoding it was opened with otherwise. */
  open: (book: LibraryBook, encoding?: string) => Promise<OpeningOutcome>;
  /** The launch's open, which gives way to anything the reader has already done. */
  resume: (book: LibraryBook) => Promise<OpeningOutcome>;
  /** Make the shown book ready again with its saved Omissions. Call it once the Reader has
   * unmounted, so its final position write is queued ahead of the record read. */
  reload: (omissions: string[]) => Promise<OpeningOutcome>;
  /** Drop the opening in progress; the shown book keeps, or takes back, the binding. */
  cancel: () => void;
  /** Off the book, to the shelf: drop the opening in progress, let go of the binding and stop
   * the next launch resuming. The decode stays in Rust, so coming back is fast. */
  leave: () => void;
}

const SUPERSEDED: OpeningOutcome = { kind: 'superseded' };

/** The book the Reader last showed, and what it was opened with. */
interface ShownBook {
  libraryBook: LibraryBook;
  /** The encoding asked for, not the one detected: `undefined` when detection decided. */
  requestedEncoding: string | undefined;
  session: ReadingSession;
}

/** Remember what is on screen for the next launch — `lastBook` and `resumeOnLaunch` in
 * `ReaderConfig`. Best-effort: a failed write costs only the next launch's resume. */
function rememberReading(reader: { lastBook?: string; resumeOnLaunch: boolean }): void {
  void (async () => {
    try {
      await saveAppConfig({ reader });
    } catch (cause) {
      logger.warn('Could not remember the open book for the next launch:', cause);
    }
  })();
}

/** The Candidate finder's spread gate counts this book from now on. Its text is in memory, so
 * this is the cheap moment; a failure only defers it to the first run. */
function indexForCandidateFinder(fingerprint: string): void {
  void (async () => {
    try {
      await window.electronAPI.indexOpenBook(fingerprint);
    } catch (cause) {
      logger.warn('Failed to index the opened book:', cause);
    }
  })();
}

/**
 * The way from choosing a book to its text being ready to mount (GLOSSARY.md "Book opening").
 *
 * Its correctness is ordering across async work, so it is a plain module, as
 * `BookBindingStore` is. Three rules, each in one place:
 *
 * - **The reader's latest action wins.** Every method takes the claim, and an opening checks
 *   it after each wait. One that lost it reports `superseded` and touches nothing more.
 * - **Rust holds one decoded book**, whichever decode finished last. So decodes run one at a
 *   time, and `rustHoldsShown` says whether the slot is still the shown book's: its
 *   fingerprint cannot, being the same under every encoding. This is exact only while
 *   this module is the one caller of `open_book` (ADR-118).
 * - **The steps before the mount are timed** (src/utils/reader/CLAUDE.md): announce before the
 *   fetch, fetch on every opening, yield before the mount.
 *
 * `ReaderTab` owns what is on screen and sets it from each outcome (ADR-057).
 */
export function createBookOpening(deps: BookOpeningDeps): BookOpening {
  let claim = 0;
  /** What the current claim is opening, so a second click on it is ignored. */
  let inProgress: { fileName: string; encoding: string | undefined } | null = null;
  /** Settles, never rejects, when the latest decode does. */
  let decoding: Promise<void> = Promise.resolve();
  let shown: ShownBook | null = null;
  let rustHoldsShown = false;
  /** Fingerprint of the book announced to the binding, until it is announced closed. */
  let announced: string | null = null;

  /** Retires every earlier claim. The result says whether this one still stands. */
  function takeClaim(request: typeof inProgress): () => boolean {
    claim += 1;
    const own = claim;
    inProgress = request;
    return () => claim === own;
  }

  function announce(book: OpenBook, record: BookRecord): Promise<void> {
    announced = book.fingerprint;
    const { fingerprint, fileName, title } = book;
    return deps.announceOpenBook(
      { fingerprint, fileName, title },
      record.binding,
      record.dictionarySet
    );
  }

  function letGo(): void {
    announced = null;
    deps.announceClosedBook();
    rememberReading({ resumeOnLaunch: false });
  }

  /** The shown book's record, read behind every write already queued: the position its Reader
   * wrote as it unmounted, above all. `undefined` when it is missing or cannot be read. */
  async function readShownRecord(session: ReadingSession): Promise<BookRecord | undefined> {
    try {
      return (await readSettledRecords())[session.book.fingerprint];
    } catch (cause) {
      logger.error('Failed to refresh the record of the book last shown:', cause);
      return undefined;
    }
  }

  /**
   * A new lines store with page 0 and the saved position's page already fetched. The wait
   * warms the CPU, which brought a cold reopen's mount frame under 50 ms (#101), so it runs on
   * every opening and never reuses a store whose pages are held. A failed page does not stop
   * the opening: the mount's first range fetches it again.
   */
  async function fetchOpeningLines(book: OpenBook, record: BookRecord): Promise<BookLinesStore> {
    const lines = new BookLinesStore({
      fingerprint: book.fingerprint,
      lineCount: book.lineCount,
      omissions: record.omissions,
    });
    await lines.fetchPages(openingPages(record.position));
    return lines;
  }

  /** One decode at a time: the caller has already waited for `decoding`. */
  function decode(book: LibraryBook, encoding: string | undefined): Promise<OpenBookResult> {
    const result = (async () => {
      const decoded = await window.electronAPI.openBook(
        book.fileName,
        deps.getLibraryPath(),
        encoding ?? null
      );
      // Rust stores only a decoded book: a failure or an unsure encoding leaves the slot be.
      if (decoded.book) rustHoldsShown = false;
      return decoded;
    })();
    const settled = (): void => {};
    decoding = result.then(settled, settled);
    return result;
  }

  /** The shown book again, its decode still in Rust. */
  async function reopen(last: ShownBook, isCurrent: () => boolean): Promise<OpeningOutcome> {
    const { book } = last.session;
    const fresh = await readShownRecord(last.session);
    if (!isCurrent()) return SUPERSEDED;
    const record = fresh ?? last.session.record;
    // Announcing again puts this book's dictionaries back after Back; the apply is a no-op when
    // they are still active. Without a readable record too, with the last opening's answers: the
    // book goes on screen either way, and unannounced it would read as no book open. The reopen
    // does not wait for the apply: its warm-up heats the CPU.
    void announce(book, record);
    const lines = await fetchOpeningLines(book, record);
    const stillWanted = (): boolean => {
      if (isCurrent()) return true;
      lines.close();
      return false;
    };
    if (!stillWanted()) return SUPERSEDED;
    // Yield, warm, yield, then mount (#118, src/utils/reader/CLAUDE.md). The second yield is
    // what keeps the warm-up's last chunks out of the mount frame.
    await yieldFrame();
    if (!stillWanted()) return SUPERSEDED;
    // An engine that is not ready refuses the first call, which ends the warm-up.
    const warmCache = await warmOpeningChunks({
      geometry: {
        lineCount: book.lineCount,
        anchorLine: record.position?.line ?? 0,
        ...deps.getViewport(),
      },
      getLine: (index) => lines.getLine(index),
      dictionaryVersion: deps.getEngineVersion(),
      engine: deps.engine,
    });
    if (!stillWanted()) return SUPERSEDED;
    await yieldFrame();
    if (!stillWanted()) return SUPERSEDED;
    const session: ReadingSession = { ...last.session, record, lines, warmCache };
    shown = { ...last, session };
    rememberReading({ lastBook: book.fingerprint, resumeOnLaunch: true });
    return { kind: 'opened', session };
  }

  /** Decode the book, record it, and make it ready. */
  async function openInFull(
    libraryBook: LibraryBook,
    requestedEncoding: string | undefined,
    isCurrent: () => boolean
  ): Promise<OpeningOutcome> {
    try {
      const { book, encoding } = await decode(libraryBook, requestedEncoding);
      // Before the record write: an encoding the reader backed out of must not replace the
      // record's, which drops its chapter outline.
      if (!isCurrent()) return SUPERSEDED;
      if (!book) {
        // No book on screen while the encoding is chosen, so the previous one stops holding
        // the fiction slice; picking an encoding announces the new book.
        letGo();
        return { kind: 'needsEncoding', book: libraryBook, report: encoding };
      }
      // Refresh (or create) this book's observations now that its true line count and encoding
      // are known — preserves any existing reading position and chapter outline. A failed write
      // leaves the record at "nothing known" rather than blocking the open.
      let record: BookRecord = emptyBookRecord(book.fingerprint);
      try {
        record = await recordBookOpened(book.fingerprint, {
          title: book.title,
          lastKnownPath: book.fileName,
          lineCount: book.lineCount,
          encodingLabel: encoding.label,
          sizeBytes: book.sizeBytes,
          modifiedMs: libraryBook.modifiedMs,
        });
      } catch (cause) {
        logger.error('Failed to record the book as opened:', cause);
      }
      if (!isCurrent()) return SUPERSEDED;
      // Outside that try on purpose. If the record write failed, the new book must still take
      // authority: `record` is then `emptyBookRecord`, whose `binding` is `null` ("never
      // answered") and `dictionarySet` is `null` ("none saved"), which applies `properNouns`
      // alone and shows the offer, unless the store can still read an earlier record. Leaving
      // the *previous* book authoritative instead would keep its `properNouns-f_*` active over
      // this novel — the silent wrong-dictionary failure the binding exists to prevent.
      // Announced before the first pages' fetch, so the binding's apply overlaps the wait. The
      // mount waits for both, the apply's engine rebuild included, whatever its outcome (it
      // never rejects), then yields a frame: the rebuild then never shares a frame with the
      // mount (#128, src/utils/reader/CLAUDE.md).
      const applied = announce(book, record);
      const [lines] = await Promise.all([fetchOpeningLines(book, record), applied]);
      if (isCurrent()) await yieldFrame();
      if (!isCurrent()) {
        lines.close();
        return SUPERSEDED;
      }
      const session: ReadingSession = { book, encoding, record, lines, warmCache: null };
      shown = { libraryBook, requestedEncoding, session };
      rustHoldsShown = true;
      rememberReading({ lastBook: book.fingerprint, resumeOnLaunch: true });
      indexForCandidateFinder(book.fingerprint);
      return { kind: 'opened', session };
    } catch (cause) {
      logger.error('Failed to open the book:', cause);
      if (!isCurrent()) return SUPERSEDED;
      // A failed switch lands on the shelf, so the book shown before it lets go too.
      letGo();
      return { kind: 'failed', message: extractErrorMessage(cause) };
    }
  }

  async function open(book: LibraryBook, encoding?: string): Promise<OpeningOutcome> {
    const { fileName } = book;
    if (inProgress?.fileName === fileName && inProgress.encoding === encoding) return SUPERSEDED;
    const isCurrent = takeClaim({ fileName, encoding });
    try {
      await decoding;
      if (!isCurrent()) return SUPERSEDED;
      const last = shown?.libraryBook.fileName === fileName ? shown : null;
      if (last && rustHoldsShown && encoding === undefined) return await reopen(last, isCurrent);
      return await openInFull(book, encoding ?? last?.requestedEncoding, isCurrent);
    } finally {
      if (isCurrent()) inProgress = null;
    }
  }

  async function reload(omissions: string[]): Promise<OpeningOutcome> {
    const isCurrent = takeClaim(null);
    await decoding;
    if (!isCurrent() || !shown) return SUPERSEDED;
    const last = shown;
    if (!rustHoldsShown) return openInFull(last.libraryBook, last.requestedEncoding, isCurrent);
    // The decode and the binding are untouched, so nothing is decoded or announced again.
    const fresh = await readShownRecord(last.session);
    if (!isCurrent()) return SUPERSEDED;
    const record = fresh ?? { ...last.session.record, omissions };
    const lines = await fetchOpeningLines(last.session.book, record);
    if (!isCurrent()) {
      lines.close();
      return SUPERSEDED;
    }
    const session: ReadingSession = { ...last.session, record, lines, warmCache: null };
    shown = { ...last, session };
    return { kind: 'opened', session };
  }

  function cancel(): void {
    const isCurrent = takeClaim(null);
    const session = shown?.session;
    if (!session || announced === null || announced === session.book.fingerprint) return;
    // The dropped opening had already announced its book.
    void (async () => {
      const record = (await readShownRecord(session)) ?? session.record;
      if (isCurrent()) void announce(session.book, record);
    })();
  }

  return {
    open,
    resume: async (book) => (claim === 0 ? open(book) : SUPERSEDED),
    reload,
    cancel,
    leave: () => {
      takeClaim(null);
      letGo();
    },
  };
}
