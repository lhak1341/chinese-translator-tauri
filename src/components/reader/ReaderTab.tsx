import React, { Profiler, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { logger } from '../../utils/logger';
import { loadAppConfig } from '../../utils/appConfig';
import { findLastBook } from '../../utils/reader/LastBook';
import type { EncodingChoiceTrigger, EncodingReport, LibraryBook } from '../../types/ReaderTypes';
import { setOmissions } from '../../utils/reader/records/BookRecordsBackend';
import { createBookOpening } from '../../utils/reader/BookOpening';
import type { OpeningOutcome, ReadingSession } from '../../utils/reader/BookOpening';
import { OVERSCAN_ROWS } from '../../hooks/useReaderPanel';
import { useEngine } from '../EngineContext';
import { useBookBindingActions } from '../BookBindingContext';
import { useAppConfig } from '../../hooks/useAppConfig';
import { useReaderEngine } from '../../hooks/useReaderEngine';
import { useLibrary } from '../../hooks/useLibrary';
import Bookshelf from './Bookshelf';
import BookReader from './BookReader';
import type { ShelfNavigation } from '../../utils/reader/PaletteCommands';
import EncodingPrompt from './EncodingPrompt';
import { reportReaderCommit } from '../../profiling/ProfilingHooks';
import styles from '../../styles/Reader.module.css';

interface ReaderTabProps {
  /** Whether the Reader is the visible tab. Every tab stays mounted across a switch, so
   * this is what tells `BookReader` to flush a pending position write on switch-away. */
  isActive: boolean;
}

/** A book waiting on the reader's choice of encoding: its name plus the report to choose
 * from. */
interface EncodingChoiceState {
  fileName: string;
  title: string;
  report: EncodingReport;
  trigger: EncodingChoiceTrigger;
}

/**
 * The Reader tab.
 *
 * Bookshelf model: the library is a destination, opening a book replaces the shelf, and
 * Back returns to it. Back is pure navigation — the book stays decoded in the Rust-side
 * cache, so returning to it is instant. A book closes only when a different one opens.
 */
const NO_BOOKS: LibraryBook[] = [];

const ReaderTab: React.FC<ReaderTabProps> = ({ isActive }) => {
  const library = useLibrary();
  const { configuredPath } = library;
  const books: LibraryBook[] =
    library.outcome && library.outcome.kind !== 'scanFailed' ? library.outcome.books : NO_BOOKS;
  /** Opening a book failed — shown on the shelf, separate from the scan's own state. */
  const [openError, setOpenError] = useState<string | null>(null);
  /** The book last shown, still set behind the shelf: what the shelf marks as open. */
  const [open, setOpen] = useState<ReadingSession | null>(null);
  const [encodingChoice, setEncodingChoice] = useState<EncodingChoiceState | null>(null);
  const [isReading, setIsReading] = useState(false);
  /** The Omissions just saved, until the book is ready again with them: the reader is
   * unmounted meanwhile, so its final position write is queued before the record is read. */
  const [reloadOmissions, setReloadOmissions] = useState<string[] | null>(null);
  /** Fingerprint of the book opened most recently, this session or a past one — what the
   * shelf's "Continue reading" card offers. */
  const [lastBook, setLastBook] = useState<string | null>(null);
  const { announceOpenBook, announceClosedBook, openDialog } = useBookBindingActions();
  // The Reader's engine calls are built here, above every `BookReader` instance — see
  // `useReaderEngine`.
  const readerEngine = useReaderEngine();
  // The opening reads these when it needs them, not as of the click's render.
  const { engineVersion } = useEngine();
  const engineVersionRef = useRef(engineVersion);
  engineVersionRef.current = engineVersion;
  const isNativeEngineOn = useAppConfig().config.reader.nativeEngine;
  const isNativeEngineOnRef = useRef(isNativeEngineOn);
  isNativeEngineOnRef.current = isNativeEngineOn;
  const libraryPathRef = useRef(configuredPath);
  libraryPathRef.current = configuredPath;
  /** The last mount's viewport height in lines, which the reopen's warm-up plans with; 0
   * until a Reader has measured one. */
  const viewportLinesRef = useRef(0);
  const rememberViewport = useCallback((viewportLines: number): void => {
    if (viewportLines > 0) viewportLinesRef.current = viewportLines;
  }, []);

  const [opening] = useState(() =>
    createBookOpening({
      announceOpenBook,
      announceClosedBook,
      getLibraryPath: () => libraryPathRef.current,
      getEngineVersion: () => engineVersionRef.current,
      getViewport: () => ({
        // 0 warms nothing: the warm-up fills today's engine's cache, which the native one never reads.
        viewportLines: isNativeEngineOnRef.current ? 0 : viewportLinesRef.current,
        overscanLines: OVERSCAN_ROWS,
      }),
      engine: readerEngine,
    })
  );

  /** Put an opening's outcome on screen. A superseded one changes nothing: what replaced it
   * decides the screen. */
  const show = useCallback((outcome: OpeningOutcome): void => {
    if (outcome.kind === 'superseded') return;
    setReloadOmissions(null);
    if (outcome.kind === 'failed') {
      setOpenError(outcome.message);
      setIsReading(false);
      return;
    }
    if (outcome.kind === 'needsEncoding') {
      const { book, report } = outcome;
      setEncodingChoice({
        fileName: book.fileName,
        title: book.title,
        report,
        trigger: 'uncertain',
      });
    } else {
      setEncodingChoice(null);
      setOpen(outcome.session);
      setLastBook(outcome.session.book.fingerprint);
    }
    setIsReading(true);
  }, []);

  const openBook = useCallback(
    async (book: LibraryBook, encoding?: string): Promise<void> => {
      setOpenError(null);
      show(await opening.open(book, encoding));
    },
    [opening, show]
  );

  const chooseEncoding = useCallback(
    (label: string): void => {
      if (!encodingChoice) return;
      const book = books.find((candidate) => candidate.fileName === encodingChoice.fileName);
      if (!book) return;
      void openBook(book, label);
    },
    [books, encodingChoice, openBook]
  );

  /** For a book that opened on a confident but wrong guess — the low-confidence prompt is
   * the only other way to choose, and a confident guess never reaches it. Shows the same
   * choice over the open book's own report; choosing reopens it through `chooseEncoding`.
   * The prompt replaces the reader, so `BookReader` unmounts and flushes the position
   * before the new decode's record is read. */
  const reopenWithEncoding = useCallback((): void => {
    if (!open) return;
    opening.cancel();
    setEncodingChoice({
      fileName: open.book.fileName,
      title: open.book.title,
      report: open.encoding,
      trigger: 'chosen',
    });
  }, [open, opening]);

  /** Open another book by file name — what the Reader's command palette switches with.
   * Routed through the same `openBook` a shelf click uses, so the new book arrives with
   * its own binding announced and its position restored. The book on screen is not a switch:
   * opening it again would only remount it. */
  const switchBook = useCallback(
    (fileName: string): void => {
      if (fileName === open?.book.fileName) return;
      const book = books.find((candidate) => candidate.fileName === fileName);
      if (!book) return;
      void openBook(book);
    },
    [books, open, openBook]
  );

  const onScreen = isReading && !encodingChoice ? open : null;
  const onScreenRef = useRef(onScreen);
  onScreenRef.current = onScreen;

  /** Save the open book's Omissions, then reload it with them: unmount the reader (which
   * queues its position write), then let the opening read the record behind that write. A
   * failed save rejects and leaves the book as it was. So does leaving it before the save
   * lands: the next open reads the saved list. */
  const changeOmissions = useCallback(async (omissions: string[]): Promise<void> => {
    const session = onScreenRef.current;
    if (!session) return;
    await setOmissions(session.book.fingerprint, omissions);
    if (onScreenRef.current === session) setReloadOmissions(omissions);
  }, []);

  useEffect(() => {
    if (!reloadOmissions) return;
    void (async () => show(await opening.reload(reloadOmissions)))();
  }, [opening, reloadOmissions, show]);

  const backToShelf = useCallback((): void => {
    opening.leave();
    setReloadOmissions(null);
    setIsReading(false);
  }, [opening]);

  /**
   * Launch resume: once the first scan lands, reopen the book that was on screen when the
   * app last quit. Quitting runs no Back, so `resumeOnLaunch` is still true then; a reader
   * who went Back to the shelf first finds the shelf. Runs once — a rescan is not a launch.
   */
  const resumeCheckedRef = useRef(false);
  useEffect(() => {
    if (resumeCheckedRef.current || library.outcome === null) return;
    resumeCheckedRef.current = true;
    const outcome = library.outcome;
    void (async () => {
      try {
        const { reader } = await loadAppConfig();
        setLastBook(reader.lastBook);
        if (!reader.resumeOnLaunch) return;
        const book = findLastBook(outcome, reader.lastBook);
        if (book) show(await opening.resume(book));
      } catch (cause) {
        logger.warn('Could not reopen the last book:', cause);
      }
    })();
  }, [library.outcome, opening, show]);

  const continueBook = useMemo(
    () => findLastBook(library.outcome, lastBook),
    [library.outcome, lastBook]
  );

  /** What the open book's palette offers from the shelf — one record, so `BookReader`
   * carries it without reading it. */
  const shelf = useMemo<ShelfNavigation>(
    () => ({ books, switchBook, reopenWithEncoding }),
    [books, switchBook, reopenWithEncoding]
  );

  if (isReading && encodingChoice) {
    return (
      <div className={styles.container}>
        <EncodingPrompt
          title={encodingChoice.title}
          report={encodingChoice.report}
          trigger={encodingChoice.trigger}
          onChoose={chooseEncoding}
          onBack={backToShelf}
        />
      </div>
    );
  }

  if (onScreen && reloadOmissions) {
    return <div className={styles.container} />;
  }

  if (onScreen) {
    return (
      <div className={styles.container}>
        {/* One instance per book: a switch remounts it, so nothing a book left behind —
            the panels' measured row heights, the scroll offset, a cache keyed by line range
            — reaches the next one (ADR-050). A new encoding for the same file needs no key
            of its own: it goes through `EncodingPrompt`, which unmounts this first. */}
        {/* Reports commit times to `bun run profile:reader`; React times commits only in a
            profiling build, so elsewhere it reports nothing (src/profiling/ProfilingHooks.ts). */}
        <Profiler id="reader" onRender={reportReaderCommit}>
          <BookReader
            key={onScreen.book.fingerprint}
            book={onScreen.book}
            encoding={onScreen.encoding}
            record={onScreen.record}
            isActive={isActive}
            engine={readerEngine}
            isNativeEngineOn={isNativeEngineOn}
            lines={onScreen.lines}
            warmCache={onScreen.warmCache}
            rememberViewport={rememberViewport}
            shelf={shelf}
            onBack={backToShelf}
            onOmissionsChange={changeOmissions}
            openBindingDialog={openDialog}
          />
        </Profiler>
      </div>
    );
  }

  return (
    <div className={styles.container}>
      <Bookshelf
        outcome={library.outcome}
        libraryPath={library.libraryPath}
        isUsingDefaultPath={library.isUsingDefaultPath}
        isLoading={library.isScanning}
        notice={openError ?? library.folderError}
        openFileName={open?.book.fileName ?? null}
        continueBook={continueBook}
        onOpen={(book) => void openBook(book)}
        onChooseFolder={() => void library.changeFolder()}
        onUseDefaultFolder={() => void library.resetToDefaultFolder()}
        onRescan={() => void library.rescan()}
      />
    </div>
  );
};

// Memoized: every tab stays mounted, so without it each tab switch re-renders this tab too.
export default React.memo(ReaderTab);
