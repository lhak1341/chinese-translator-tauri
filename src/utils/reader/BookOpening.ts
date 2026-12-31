import { extractErrorMessage } from '../errorHelpers';
import { logger } from '../logger';
import { saveAppConfig } from '../appConfig';
import { yieldFrame } from '../frameYield';
import { readSettledRecords, recordBookOpened } from './records/BookRecordsBackend';
import { emptyBookRecord } from './records/BookRecord';
import { BookLinesStore, openingPages } from './BookLinesStore';
import type {
  BookBinding,
  BookDictionarySet,
  BookRecord,
  EncodingReport,
  LibraryBook,
  OpenBook,
  OpenBookResult,
} from '../../types/ReaderTypes';

export interface ReadingSession {
  book: OpenBook;
  encoding: EncodingReport;
  /** As of this opening. Not kept current while reading, since the position and the outline are
   * saved from elsewhere, so a reopen reads it again. */
  record: BookRecord;
  /** This opening's lines, the first pages already fetched. */
  lines: BookLinesStore;
}

export type OpeningOutcome =
  | { kind: 'opened'; session: ReadingSession }
  /** The file was not decoded: its encoding is the reader's to choose. */
  | { kind: 'needsEncoding'; book: LibraryBook; report: EncodingReport }
  | { kind: 'failed'; message: string }
  /** The reader did something else meanwhile, or this repeats the opening in progress. */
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
}

export interface BookOpening {
  /** Without an `encoding`, the book last shown skips the decode while Rust still holds it, and is
   * otherwise decoded with the encoding first asked for; any other file has its own detected
   * (`isSameFile`). */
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

/** `folder` is the library folder setting it was opened under. */
interface BookFile {
  folder: string | null;
  book: LibraryBook;
}

/** The name alone does not say: a file is replaced on disk, and another folder can hold the same
 * name. Nor does the fingerprint, which covers only the size and the first 64 KB. */
function isSameFile(a: BookFile, b: BookFile): boolean {
  return (
    a.folder === b.folder &&
    a.book.fileName === b.book.fileName &&
    a.book.sizeBytes === b.book.sizeBytes &&
    a.book.modifiedMs === b.book.modifiedMs
  );
}

interface ShownBook {
  file: BookFile;
  /** The encoding asked for, not the one detected: `undefined` when detection decided. */
  requestedEncoding: string | undefined;
  session: ReadingSession;
}

/** Best-effort: a failed write costs only the next launch's resume and its "Continue reading"
 * card. */
function rememberReading(reader: { lastBook?: string; resumeOnLaunch: boolean }): void {
  void (async () => {
    try {
      await saveAppConfig({ reader });
    } catch (cause) {
      logger.warn('Could not remember the open book for the next launch:', cause);
    }
  })();
}

/** For the Candidate finder's spread gate. The book's text is in memory, so this is the cheap
 * moment; after a failure, a finder run that needs the index builds it. */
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
 * - **The reader's latest action wins.** An opening checks its claim after each wait. One that
 *   lost it reports `superseded` and touches nothing more.
 * - **Rust holds one decoded book**, whichever decode finished last. So decodes run one at a
 *   time, and `rustHoldsShown` says whether the slot is still the shown book's: its
 *   fingerprint cannot, being the same under every encoding. This is exact only while
 *   this module is the one caller of `open_book` (ADR-118).
 * - **The steps before the mount are timed**, and their order is fixed
 *   (src/utils/reader/CLAUDE.md).
 *
 * `ReaderTab` owns what is on screen and sets it from each outcome (ADR-057).
 */
export function createBookOpening(deps: BookOpeningDeps): BookOpening {
  let claim = 0;
  /** So that a second click on the same book is ignored. */
  let inProgress: { file: BookFile; encoding: string | undefined } | null = null;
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
   * The wait warms the CPU, which brought a cold reopen's mount frame under 50 ms (#101), so it
   * runs on every opening and never reuses a store whose pages are held. A failed page does not
   * stop the opening (`fetchPages`).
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
  function decode(file: BookFile, encoding: string | undefined): Promise<OpenBookResult> {
    const result = (async () => {
      const decoded = await window.electronAPI.openBook(
        file.book.fileName,
        file.folder,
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

  async function reopen(last: ShownBook, isCurrent: () => boolean): Promise<OpeningOutcome> {
    const { book } = last.session;
    const fresh = await readShownRecord(last.session);
    if (!isCurrent()) return SUPERSEDED;
    const record = fresh ?? last.session.record;
    // Back gave up the binding. Announced without a readable record too, with the last opening's
    // answers: the book goes on screen either way, and unannounced it would read as no book open.
    // Not awaited (#128).
    void announce(book, record);
    const lines = await fetchOpeningLines(book, record);
    const stillWanted = (): boolean => {
      if (isCurrent()) return true;
      lines.close();
      return false;
    };
    if (!stillWanted()) return SUPERSEDED;
    // The reopen was timed with both yields (#118).
    await yieldFrame();
    if (!stillWanted()) return SUPERSEDED;
    await yieldFrame();
    if (!stillWanted()) return SUPERSEDED;
    const session: ReadingSession = { ...last.session, record, lines };
    shown = { ...last, session };
    rememberReading({ lastBook: book.fingerprint, resumeOnLaunch: true });
    return { kind: 'opened', session };
  }

  async function openInFull(
    file: BookFile,
    requestedEncoding: string | undefined,
    isCurrent: () => boolean
  ): Promise<OpeningOutcome> {
    const { book: libraryBook } = file;
    try {
      const { book, encoding } = await decode(file, requestedEncoding);
      // Before the record write: an encoding the reader backed out of must not replace the
      // record's, which drops its chapter outline.
      if (!isCurrent()) return SUPERSEDED;
      if (!book) {
        // The encoding prompt replaces the previous book on screen.
        letGo();
        return { kind: 'needsEncoding', book: libraryBook, report: encoding };
      }
      // Kept when the write fails, so that the book still opens.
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
      // After a failed record write too: the previous book's fiction dictionary would otherwise
      // stay active over this novel. Before the fetch, so that the binding's apply, which never
      // rejects, overlaps the wait.
      const applied = announce(book, record);
      const [lines] = await Promise.all([fetchOpeningLines(book, record), applied]);
      if (isCurrent()) await yieldFrame();
      if (!isCurrent()) {
        lines.close();
        return SUPERSEDED;
      }
      const session: ReadingSession = { book, encoding, record, lines };
      shown = { file, requestedEncoding, session };
      rustHoldsShown = true;
      rememberReading({ lastBook: book.fingerprint, resumeOnLaunch: true });
      indexForCandidateFinder(book.fingerprint);
      return { kind: 'opened', session };
    } catch (cause) {
      logger.error('Failed to open the book:', cause);
      if (!isCurrent()) return SUPERSEDED;
      // A failed switch lands on the shelf.
      letGo();
      return { kind: 'failed', message: extractErrorMessage(cause) };
    }
  }

  async function open(book: LibraryBook, encoding?: string): Promise<OpeningOutcome> {
    const file: BookFile = { folder: deps.getLibraryPath(), book };
    if (inProgress && isSameFile(inProgress.file, file) && inProgress.encoding === encoding) {
      return SUPERSEDED;
    }
    const isCurrent = takeClaim({ file, encoding });
    try {
      await decoding;
      if (!isCurrent()) return SUPERSEDED;
      const last = shown && isSameFile(shown.file, file) ? shown : null;
      if (last && rustHoldsShown && encoding === undefined) return await reopen(last, isCurrent);
      return await openInFull(file, encoding ?? last?.requestedEncoding, isCurrent);
    } finally {
      if (isCurrent()) inProgress = null;
    }
  }

  async function reload(omissions: string[]): Promise<OpeningOutcome> {
    const isCurrent = takeClaim(null);
    await decoding;
    if (!isCurrent() || !shown) return SUPERSEDED;
    const last = shown;
    if (!rustHoldsShown) return openInFull(last.file, last.requestedEncoding, isCurrent);
    // The decode and the binding are untouched, so nothing is decoded or announced again.
    const fresh = await readShownRecord(last.session);
    if (!isCurrent()) return SUPERSEDED;
    const record = fresh ?? { ...last.session.record, omissions };
    const lines = await fetchOpeningLines(last.session.book, record);
    if (!isCurrent()) {
      lines.close();
      return SUPERSEDED;
    }
    const session: ReadingSession = { ...last.session, record, lines };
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
