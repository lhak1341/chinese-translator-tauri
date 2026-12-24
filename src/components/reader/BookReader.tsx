import React, { Profiler, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, ArrowLeft, ChevronLeft, ChevronRight, List, ScanSearch } from 'lucide-react';
import type { BookRecord, EncodingReport, OpenBook } from '../../types/ReaderTypes';
import HotkeyHandler from '../HotkeyHandler';
import { useBookLines } from '../../hooks/useBookLines';
import { useWindowedTranslation } from '../../hooks/useWindowedTranslation';
import { useEngineIndexVersion } from '../../hooks/useEngineIndexVersion';
import { useReaderHighlight } from '../../hooks/useReaderHighlight';
import { useEngine } from '../EngineContext';
import { useReadingAnchor } from '../../hooks/useReadingAnchor';
import { useChapters } from '../../hooks/useChapters';
import { useCandidateFinder } from '../../hooks/useCandidateFinder';
import { useCandidateReading } from '../../hooks/useCandidateReading';
import { OVERSCAN_ROWS } from '../../hooks/useReaderPanel';
import { useReaderPanels } from '../../hooks/useReaderPanels';
import { useReaderCommands } from '../../hooks/useReaderCommands';
import { useSelectionMapper } from '../../hooks/useSelectionMapper';
import {
  mapOriginalSelection,
  mapReaderSelection,
} from '../../utils/highlighting/SelectionMapping';
import { BindingButton, BindingNotices, BookBindingDialog } from './ReaderBinding';
import CandidateFinderPanel from './CandidateFinderPanel';
import ChapterPanel from './ChapterPanel';
import CommandPalette from './CommandPalette';
import OmissionsDialog from './OmissionsDialog';
import LineJumpField from './LineJumpField';
import type { ShelfNavigation } from '../../utils/reader/PaletteCommands';
import { reportReaderCommit } from '../../profiling/ProfilingHooks';
import {
  NO_SLIDE_OVER,
  nextSlideOver,
  type SlideOver,
  type SlideOverRequest,
} from '../../utils/reader/SlideOver';
import type { ReaderEngineCalls } from '../../utils/reader/ReaderEngine';
import type { BookLinesStore } from '../../utils/reader/BookLinesStore';
import type { TranslationChunkCache } from '../../utils/reader/TranslationChunkCache';
import { readerTextKey } from '../../utils/reader/panels/RowSizeSeeds';
import EngineIndexBanner from '../EngineIndexBanner';
import ReaderEngineErrorBanner from './ReaderEngineErrorBanner';
import ReaderPanel from './ReaderPanel';
import styles from '../../styles/Reader.module.css';

interface BookReaderProps {
  book: OpenBook;
  encoding: EncodingReport;
  /** This book's record as of this open. Read once, at mount: where it was left off
   * (`position`), and the outline to restore without re-running election
   * (`chapterOutline`, `manualChapterPattern`). Later writes go straight to disk and never
   * flow back in here. Each mount is one book: `ReaderTab` keys this component by
   * fingerprint, and Back unmounts it, so a switch or a reopen mounts afresh with a freshly
   * read record. */
  record: BookRecord;
  /** Whether the Reader is the visible tab — see `useReadingAnchor`. */
  isActive: boolean;
  /** Every engine call the Reader makes: today's engine's serialized onto one queue, the native
   * one's beside it — see `createReaderEngine`. Owned by `ReaderTab` so the queue outlives this component. */
  engine: ReaderEngineCalls;
  /** Every engine call goes to the native engine (`config.reader.nativeEngine`). */
  isNativeEngineOn: boolean;
  /** This open's lines, the first pages already fetched — `ReaderTab` makes one store per
   * open, with the record's Omissions, and waits for page 0 and the saved position's page
   * before mounting this (src/utils/reader/CLAUDE.md). */
  lines: BookLinesStore;
  /** The opening chunks a reopen translated before this mount, which the Window Filler takes
   * over as its starting cache; `null` when nothing was warmed. Read once, at mount. */
  warmCache: TranslationChunkCache | null;
  /** Reports the measured viewport height in lines, which the next reopen's warm-up plans
   * with. Stable. */
  rememberViewport: (viewportLines: number) => void;
  /** The shelf's navigation, for the palette's Books rows — not read here, handed to
   * `useReaderCommands` whole (`ShelfNavigation`). */
  shelf: ShelfNavigation;
  onBack: () => void;
  /** Save this book's Omissions and reload it with them — `ReaderTab` remounts this
   * component, so no line or translation made from the old text survives. Rejects when
   * the save failed. */
  onOmissionsChange: (omissions: string[]) => Promise<void>;
  /** Open the binding dialog — the palette's "Bind dictionaries". Stable. Passed in, not
   * read from the binding here, so a binding publish doesn't re-render the Reader. */
  openBindingDialog: () => void;
}

/**
 * The three-panel reader: the Chinese source and its character-only gloss stacked on the
 * left, the full translation on the right.
 *
 * The full-translation panel is the scroll master and the other two follow, line by line
 * — see `useReaderPanels`.
 *
 * Variable-height virtualization is the whole point of each panel: lines wrap to different
 * heights and a fixed-height list gets the total wrong by a growing amount down a
 * 75,000-line book. The virtualizer measures each mounted row and keeps the measurement,
 * so scrolling back over ground already covered is as accurate as it was the first time.
 *
 * Memoized, and every prop is stable while a book is open: `ReaderTab` re-renders on each
 * config write and binding publish (a reopen makes several around its mount), and none of
 * them reaches this component (#108). It reads the binding only through `openBindingDialog` and
 * the `ReaderBinding` children, which subscribe for themselves.
 */
const BookReader: React.FC<BookReaderProps> = ({
  book,
  encoding,
  record,
  isActive,
  engine,
  isNativeEngineOn,
  lines,
  warmCache,
  rememberViewport,
  shelf,
  onBack,
  onOmissionsChange,
  openBindingDialog,
}) => {
  const { getLine, linesVersion, requestRange, error } = useBookLines(lines);
  /** The Omissions dialog's seed while it is open, else `null`. */
  const [omissionsSeed, setOmissionsSeed] = useState<string | null>(null);
  const closeOmissions = useCallback((): void => setOmissionsSeed(null), []);
  const finder = useCandidateFinder(book.fingerprint);
  const { cancel: cancelFinder } = finder;
  /** The outline or the Candidate finder, never both (`SlideOver.ts`). Leaving the finder
   * cancels a running run; a finished list stays for the session. */
  const [slideOver, setSlideOver] = useState<SlideOver>(NO_SLIDE_OVER);
  // Mirrors `slideOver` in the same breath as state, so two requests before the next render
  // each see the one before, and the finder's exit runs outside a state updater.
  const slideOverRef = useRef<SlideOver>(NO_SLIDE_OVER);
  const requestSlideOver = useCallback(
    (request: SlideOverRequest): void => {
      const { next, leftFinder } = nextSlideOver(slideOverRef.current, request);
      if (next === slideOverRef.current) return;
      slideOverRef.current = next;
      if (leftFinder) cancelFinder();
      setSlideOver(next);
    },
    [cancelFinder]
  );
  const litLine = slideOver.kind === 'finder' ? slideOver.litLine : null;
  const lightLine = useCallback(
    (line: number): void => requestSlideOver({ kind: 'lit', line }),
    [requestSlideOver]
  );
  const { enginePhase, engineVersion } = useEngine();
  const { highlight, toggleHighlight } = useReaderHighlight(engineVersion, isNativeEngineOn);
  const indexVersion = useEngineIndexVersion(isNativeEngineOn);
  // Each engine counts by itself, so the number alone could match across a change of engine.
  const translationVersion = isNativeEngineOn ? `native ${indexVersion}` : engineVersion;

  const { master, relayout, panels, pageBy } = useReaderPanels({
    lineCount: book.lineCount,
    getLine,
    requestRange,
    textKey: readerTextKey(book.fingerprint, encoding.label, record.omissions),
  });

  /** Whether the windowed refill is translating, read live by the reload re-anchor. A ref
   * because `useWindowedTranslation` runs below, and itself takes the anchor as input. */
  const isRefillingRef = useRef(false);
  const isRefilling = useCallback((): boolean => isRefillingRef.current, []);

  // The master is the panel the anchor is measured on and restored to; the followers are
  // pulled level by the panel sync, so the anchor only re-measures them on a relayout.
  const {
    anchorLine,
    viewportLines,
    readLine,
    onScroll: onAnchorScroll,
    onWheel: onAnchorWheel,
    scrollToLine,
  } = useReadingAnchor({
    fingerprint: book.fingerprint,
    initialPosition: record.position,
    isActive,
    translationVersion,
    master,
    relayout,
    lineCount: book.lineCount,
    isRefilling,
  });

  useEffect(() => {
    rememberViewport(viewportLines);
  }, [rememberViewport, viewportLines]);

  // The engine is only asked while the Reader is the visible tab and the engine is up.
  const canTranslate = isActive && (isNativeEngineOn ? indexVersion > 0 : enginePhase === 'ready');

  const { translateChunk, translateGloss, native } = engine;
  const { translateOutlineBatch, glossCandidate } = isNativeEngineOn ? native : engine;
  const nativePreview = useMemo(
    () => (isNativeEngineOn ? native.previewAt(indexVersion) : undefined),
    [isNativeEngineOn, native, indexVersion]
  );

  const { getRow, contentVersion, isTranslating, settle, isSettledNow } = useWindowedTranslation({
    lineCount: book.lineCount,
    anchorLine,
    viewportLines,
    overscanLines: OVERSCAN_ROWS,
    linesVersion,
    getLine,
    translateChunk,
    translateGloss,
    dictionaryVersion: engineVersion,
    isEnabled: canTranslate,
    native: {
      isOn: isNativeEngineOn,
      translateWindow: native.translateWindow,
      indexVersion,
      isVisible: isActive,
    },
    startingCache: warmCache,
  });
  isRefillingRef.current = isTranslating;

  // Cmd-1..7 over a Translation-panel selection add the Chinese it came from; over the Original
  // panel, the Chinese selected there. Both say where it is, for `whatWon`.
  useSelectionMapper((range) => {
    const mapping = mapReaderSelection(
      range,
      panels.translation.scrollRef.current,
      getRow.original
    );
    return mapping.kind === 'unmapped'
      ? mapOriginalSelection(range, panels.original.scrollRef.current, getRow.original)
      : mapping;
  });

  // Title translation runs in the background, not just while the panel is open — the
  // chapter-strip button shows the current title too, and waiting for the reader to open
  // the panel before starting would just move the wait rather than remove it.
  // Titles wait for the Window Filler to settle, and each batch checks again at its turn on
  // the engine queue, so a long book's title list never delays the text actually on screen.
  // `!isTranslating` was not enough: it flips false between plans 2–4 times as a book opens,
  // and each false edge let a batch out (#82).
  const titleGate = useMemo(
    () => ({ opening: canTranslate ? settle : null, isOpen: isSettledNow }),
    [canTranslate, settle, isSettledNow]
  );
  const chapters = useChapters({
    fingerprint: book.fingerprint,
    cachedOutline: record.chapterOutline,
    cachedManualPattern: record.manualChapterPattern,
    anchor: { anchorLine, readLine, scrollToLine },
    translateBatch: translateOutlineBatch,
    dictionaryVersion: translationVersion,
    titleGate,
  });

  // Clamped for the last line's rounding, not for anything the anchor itself can produce.
  const readingProgressPercent =
    book.lineCount > 0 ? Math.min(100, ((anchorLine + 1) / book.lineCount) * 100) : 0;

  const candidateReading = useCandidateReading({
    fingerprint: book.fingerprint,
    glossCandidate,
    canTranslate,
    dictionaryVersion: translationVersion,
    scrollToLine,
    onLit: lightLine,
  });

  const jumpToLine = useCallback(
    (line: number): void => {
      scrollToLine(line);
      requestSlideOver({ kind: 'close', panel: 'outline' });
    },
    [scrollToLine, requestSlideOver]
  );

  /** Open the outline ready to be typed into — what both the jump-to-chapter shortcut and
   * the palette's own row do. The chapter-strip button opens it without taking focus. */
  const openOutlineForSearch = useCallback((): void => {
    requestSlideOver({ kind: 'outline', focusSearch: true });
  }, [requestSlideOver]);

  const { actions, paletteCommands, hotkeyProps, palette, quickAddDialog } = useReaderCommands({
    shelf,
    currentFileName: book.fileName,
    goToChapter: chapters.step,
    openOutline: openOutlineForSearch,
    pageBy,
    openBindingDialog,
    openOmissions: setOmissionsSeed,
    nativePreview,
    whatWon: isNativeEngineOn ? native.whatWon : undefined,
  });

  const syncFollowers = panels.translation.onScroll;
  const handleScroll = useCallback((): void => {
    onAnchorScroll();
    syncFollowers();
  }, [onAnchorScroll, syncFollowers]);

  return (
    <div className={styles.reader}>
      <HotkeyHandler {...hotkeyProps} />

      <div className={styles.readerHeader}>
        <button onClick={onBack} className={styles.secondaryButton}>
          <ArrowLeft size={14} />
          Back
        </button>
        <span className={styles.readerTitle} title={book.fileName}>
          {book.title}
        </span>
        <BindingButton fileName={book.fileName} />
        <button
          onClick={() => requestSlideOver({ kind: 'finder' })}
          className={styles.secondaryButton}
          title="Find proper nouns missing from the dictionaries"
        >
          <ScanSearch size={14} />
          Candidates
        </button>
        <span className={styles.readerMeta}>
          {book.lineCount.toLocaleString()} lines · {encoding.label}
          {encoding.label === 'GBK' && !encoding.strictlyClean && (
            <span
              className={styles.encodingNote}
              title="Decoded with the GB18030 superset: this file uses code points outside GBK proper."
            >
              extended
            </span>
          )}
          {encoding.overridden && <span className={styles.encodingNote}>manual</span>}
        </span>
      </div>

      <div className={styles.chapterStrip}>
        <div className={styles.chapterStripReference}>
          <div className={styles.chapterStripNav}>
            <button
              onClick={() => void actions.previousChapter()}
              // `canStep` mirrors `stepChapter` itself: a step back from mid-chapter lands
              // on the *current* chapter's own start, so this stays enabled in the first
              // chapter too, as long as there's somewhere for it to go.
              disabled={!chapters.canStep(-1)}
              className={styles.iconButton}
              title="Previous chapter ([)"
              aria-label="Previous chapter"
            >
              <ChevronLeft size={14} />
            </button>
            <button
              onClick={() => void actions.nextChapter()}
              disabled={!chapters.canStep(1)}
              className={styles.iconButton}
              title="Next chapter (])"
              aria-label="Next chapter"
            >
              <ChevronRight size={14} />
            </button>
          </div>
        </div>
        <div className={styles.chapterStripTranslation}>
          <button
            className={styles.chapterStripCurrent}
            onClick={() => requestSlideOver({ kind: 'outline', focusSearch: false })}
            title="Open chapter list"
          >
            <List size={13} />
            <span className={styles.chapterStripTitle}>
              {chapters.current
                ? chapters.displayTitle(chapters.current)
                : chapters.headers.length > 0
                  ? 'Before the first chapter'
                  : 'No chapter structure detected'}
            </span>
          </button>
          <span className={styles.chapterStripLine}>
            {isTranslating && <span className={styles.translatingDot} aria-hidden="true" />}
            <span className={styles.readingProgressTrack} aria-hidden="true">
              <span
                className={styles.readingProgressFill}
                style={{ width: `${readingProgressPercent}%` }}
              />
            </span>
            <LineJumpField line={anchorLine} lineCount={book.lineCount} onJump={scrollToLine} />
          </span>
        </div>
      </div>

      <BindingNotices fileName={book.fileName} />

      {isNativeEngineOn ? <EngineIndexBanner /> : <ReaderEngineErrorBanner />}

      {error && (
        <div className={styles.error}>
          <AlertCircle size={15} />
          {error}
        </div>
      )}

      {/* A wheel over any panel ends a re-anchor; the followers' own forward bubbles here.
          A React prop, never a native listener on `window` (#90, `src/utils/reader/panels/CLAUDE.md`). */}
      <div className={styles.readerBody} onWheel={onAnchorWheel}>
        <div className={styles.readerReference}>
          <ReaderPanel
            title="Original"
            variant="original"
            {...panels.original}
            contentVersion={contentVersion}
            getRow={getRow.original}
            highlight={highlight}
            litLine={litLine}
            onSegmentClick={toggleHighlight}
          />
          <ReaderPanel
            title="Character only"
            variant="characterOnly"
            {...panels.characterOnly}
            contentVersion={contentVersion}
            getRow={getRow.characterOnly}
            highlight={highlight}
            litLine={litLine}
            onSegmentClick={toggleHighlight}
          />
        </div>
        <ReaderPanel
          title="Translation"
          variant="translation"
          {...panels.translation}
          contentVersion={contentVersion}
          getRow={getRow.translation}
          // The master's scroll moves the reading anchor as well as the followers.
          onScroll={handleScroll}
          highlight={highlight}
          litLine={litLine}
          onSegmentClick={toggleHighlight}
        />
      </div>

      {quickAddDialog}

      <BookBindingDialog
        bookTitle={book.title}
        fileName={book.fileName}
        chapterOverride={chapters.override}
      />

      {/* Its renders reported apart from the Reader's to `bun run profile:reader`. */}
      <Profiler id="chapterPanel" onRender={reportReaderCommit}>
        <ChapterPanel
          open={slideOver.kind === 'outline'}
          chapters={chapters}
          onJump={jumpToLine}
          autoFocusSearch={slideOver.kind === 'outline' && slideOver.focusSearch}
          onClose={() => requestSlideOver({ kind: 'close', panel: 'outline' })}
        />
      </Profiler>

      {slideOver.kind === 'finder' && (
        <CandidateFinderPanel
          snapshot={finder.snapshot}
          fingerprint={book.fingerprint}
          reading={candidateReading}
          onRun={finder.run}
          onCancel={finder.cancel}
          onClose={() => requestSlideOver({ kind: 'close', panel: 'finder' })}
        />
      )}

      {omissionsSeed !== null && (
        <OmissionsDialog
          bookTitle={book.title}
          omissions={record.omissions}
          seed={omissionsSeed}
          onSave={onOmissionsChange}
          onClose={closeOmissions}
        />
      )}

      {palette.isOpen && <CommandPalette commands={paletteCommands} onClose={palette.close} />}
    </div>
  );
};

export default React.memo(BookReader);
