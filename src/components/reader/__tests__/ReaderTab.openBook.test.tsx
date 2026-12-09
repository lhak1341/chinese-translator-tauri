import { describe, expect, it, vi, beforeEach } from 'vitest';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';
import ReaderTab from '../ReaderTab';
import type {
  EncodingChoiceTrigger,
  EncodingReport,
  LibraryBook,
  OpenBook,
} from '../../../types/ReaderTypes';

/**
 * Characterization suite for `ReaderTab`'s `openBook` — first-ever coverage of this
 * component (architecture review candidate #6 grilling, 2026-09-19). The split into two
 * named functions the review originally proposed was rejected (deletion test: the branch
 * has to live behind one caller-facing entry point regardless — see ADR-044); what these
 * tests pin down instead is the actual behavioral contract of that one function's two
 * branches: reopen (skips the decode round trip, re-reads the record) vs fresh-open
 * (decodes via `tauriAPI.openBook`, then records it) — plus the dedup guard and the two
 * failure paths (`needsEncoding`, a thrown error).
 */

const tauriAPI = vi.hoisted(() => ({
  scanLibrary: vi.fn(),
  openBook: vi.fn(),
  indexOpenBook: vi.fn(),
  readBookLines: vi.fn(),
}));
global.window.electronAPI = tauriAPI as unknown as typeof window.electronAPI;

const appConfig = vi.hoisted(() => ({
  loadAppConfig: vi.fn(),
  saveAppConfig: vi.fn(),
}));
vi.mock('../../../utils/appConfig', () => appConfig);
/** A store standing in for the app's config: `publish` plays a config write, re-rendering
 * every subscriber as the real cache does. */
const publisher = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  let config: object = {};
  return {
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getConfig: () => config,
    /** The config the first snapshot copies. */
    setConfig: (next: object) => {
      config = next;
    },
    publish: () => {
      config = { ...config };
      listeners.forEach((listener) => listener());
    },
  };
});
// The library folder setting, as `useLibrary` renders it: the default folder, in every case
// here. Each write hands out a new config object, as the real cache does.
vi.mock(import('../../../hooks/useAppConfig'), async () => {
  const { useSyncExternalStore } = await import('react');
  const { DEFAULT_APP_CONFIG } = await vi.importActual<typeof import('../../../utils/appConfig')>(
    '../../../utils/appConfig'
  );
  publisher.setConfig(DEFAULT_APP_CONFIG);
  return {
    useAppConfig: () => {
      const config = useSyncExternalStore(publisher.subscribe, publisher.getConfig);
      return { config: config as typeof DEFAULT_APP_CONFIG, isLoading: false };
    },
  };
});

const bookRecordsBackend = vi.hoisted(() => {
  // A real serial queue, not a pass-through: the reopen path's ordering against a write
  // already queued is part of what this suite pins down. `queueWrite` stands in for any
  // backend write; `readSettledRecords` waits behind it, as the real one does.
  let queue: Promise<unknown> = Promise.resolve();
  const queueWrite = <T,>(fn: () => Promise<T>): Promise<T> => {
    const result = queue.then(fn, fn);
    queue = result.then(
      () => undefined,
      () => undefined
    );
    return result;
  };
  const loadBookRecords = vi.fn();
  return {
    loadBookRecords,
    recordBookOpened: vi.fn(),
    setOmissions: vi.fn(),
    queueWrite,
    readSettledRecords: vi.fn(() => queueWrite(async () => (await loadBookRecords()).records)),
  };
});
vi.mock('../../../utils/reader/BookRecordsBackend', () => bookRecordsBackend);

const reconcile = vi.hoisted(() => ({
  reconcileLibraryScan: vi.fn(),
}));
// The real `scanShelf`, over the faked scan and reconcile.
vi.mock('../../../utils/reader/ReconcileLibrary', async () => {
  const actual = await vi.importActual<typeof import('../../../utils/reader/ReconcileLibrary')>(
    '../../../utils/reader/ReconcileLibrary'
  );
  return {
    ...actual,
    scanShelf: (path: string | null) =>
      actual.scanShelf(path, {
        scanLibrary: (p) => tauriAPI.scanLibrary(p),
        reconcile: (books, p) => reconcile.reconcileLibraryScan(books, p),
        pruneBookIndex: async () => 0,
      }),
  };
});

const { announceOpenBook, announceClosedBook, openDialog } = vi.hoisted(() => ({
  announceOpenBook: vi.fn(),
  announceClosedBook: vi.fn(),
  openDialog: vi.fn(),
}));
// Actions only: a binding publish re-renders no ReaderTab (#117).
vi.mock('../../BookBindingContext', () => ({
  useBookBindingActions: () => ({ announceOpenBook, announceClosedBook, openDialog }),
}));

// The real hook needs `EngineProvider`; the queue itself is `createReaderEngine`'s to test.
const readerEngine = vi.hoisted(() => ({
  translateChunk: vi.fn(),
  translateGloss: vi.fn(),
  translateOutlineBatch: vi.fn(),
}));
vi.mock('../../../hooks/useReaderEngine', () => ({ useReaderEngine: () => readerEngine }));
vi.mock(import('../../EngineContext'), () => ({
  useEngine: () => ({ enginePhase: 'ready', engineVersion: 5 }) as never,
}));

/** What the reopen did, in order: each page read, yield and warm-up, and each mount. */
const events = vi.hoisted(() => [] as string[]);
/** The reopen's warm-up and its yields, recorded rather than run: the warm-up itself is
 * `ReaderWarmUp.test.ts`'s. Each warm-up hands back a cache of its own. */
const warmUp = vi.hoisted(() => ({
  warmOpeningChunks: vi.fn(async (_options: unknown) => {
    events.push('warm');
    return { warmed: true } as unknown;
  }),
  yieldFrame: vi.fn(async () => {
    events.push('yield');
  }),
}));
vi.mock(import('../../../utils/reader/ReaderWarmUp'), () => warmUp as never);
vi.mock(import('../../../utils/frameYield'), () => ({
  yieldFrame: warmUp.yieldFrame,
  nextTask: vi.fn(async () => {}),
}));

// Stubs stand in for the three heavy children: real Bookshelf/BookReader/EncodingPrompt
// pull in virtualizers and engine context this suite has no reason to set up. Each exposes
// just enough to drive `openBook`'s branches and observe what state it produced.
vi.mock('../Bookshelf', () => ({
  default: ({
    outcome,
    notice,
    continueBook,
    onOpen,
  }: {
    outcome: { kind: string; books?: LibraryBook[] } | null;
    notice: string | null;
    continueBook: LibraryBook | null;
    onOpen: (b: LibraryBook) => void;
  }) => (
    <div>
      <span>notice:{notice ?? 'none'}</span>
      <span>continue:{continueBook?.fileName ?? 'none'}</span>
      {(outcome?.books ?? []).map((b) => (
        <button key={b.fileName} onClick={() => onOpen(b)}>
          open:{b.fileName}
        </button>
      ))}
    </div>
  ),
}));
/** Every `BookReader` mount, in order: the book it mounted for, the engine and the lines
 * store it got. */
const readerMounts = vi.hoisted(
  () => [] as { fingerprint: string; engine: unknown; lines: unknown; warmCache: unknown }[]
);
/** The shelf navigation the mounted stub was handed, so a test can switch books from it. */
const readerShelf = vi.hoisted(() => ({
  current: null as { switchBook: (fileName: string) => void } | null,
}));
/** Every prop each `BookReader` render got, in order. */
const readerRenders = vi.hoisted(() => [] as Record<string, unknown>[]);
/** What the stub does as it unmounts — the real reader queues its final position write. */
const readerUnmount = vi.hoisted(() => ({ run: () => {} }));
vi.mock('../BookReader', async () => {
  const { useEffect } = await import('react');
  return {
    default: function BookReader(props: {
      book: OpenBook;
      record: { position: unknown; omissions?: string[] };
      engine: unknown;
      lines: unknown;
      onBack: () => void;
      onOmissionsChange: (omissions: string[]) => Promise<void>;
      shelf: { switchBook: (fileName: string) => void; reopenWithEncoding: () => void };
      warmCache: unknown;
      rememberViewport: (viewportLines: number) => void;
    }) {
      const { book, record, engine, lines, onBack, shelf, onOmissionsChange } = props;
      const { warmCache, rememberViewport } = props;
      readerRenders.push({ ...props });
      readerShelf.current = shelf;
      // Mount-only on purpose: a re-render with a new book must not look like a mount.
      useEffect(() => {
        readerMounts.push({ fingerprint: book.fingerprint, engine, lines, warmCache });
        events.push('mount');
        // The real reader reports its measured viewport as it lays out.
        rememberViewport(30);
        return () => readerUnmount.run();
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, []);
      return (
        <div>
          <span>reading:{book.fileName}</span>
          <span>position:{JSON.stringify(record.position)}</span>
          <button onClick={onBack}>back</button>
          <button onClick={() => shelf.switchBook('other.txt')}>switch:other.txt</button>
          <button onClick={shelf.reopenWithEncoding}>reopen-encoding</button>
          <span>omissions:{JSON.stringify(record.omissions ?? [])}</span>
          <button onClick={() => void onOmissionsChange(['@x'])}>omit</button>
        </div>
      );
    },
  };
});
vi.mock('../EncodingPrompt', () => ({
  default: ({
    trigger,
    report,
    onChoose,
    onBack,
  }: {
    trigger: EncodingChoiceTrigger;
    report: EncodingReport;
    onChoose: (label: string) => void;
    onBack: () => void;
  }) => (
    <div>
      <span>{trigger === 'chosen' ? 'choose-encoding' : 'needs-encoding'}</span>
      <span>current:{report.label}</span>
      <button onClick={() => onChoose('Big5')}>choose:Big5</button>
      <button onClick={onBack}>prompt-back</button>
    </div>
  ),
}));

const libraryBook: LibraryBook = {
  fileName: 'novel.txt',
  title: 'novel',
  sizeBytes: 100,
  modifiedMs: 0,
};

const encoding: EncodingReport = {
  label: 'UTF-8',
  detectedLabel: 'UTF-8',
  confidence: 'high',
  strictlyClean: true,
  overridden: false,
  reason: null,
  candidates: [],
};

const openedBook: OpenBook = {
  fingerprint: 'fp-1',
  fileName: 'novel.txt',
  title: 'novel',
  lineCount: 100,
  sizeBytes: 100,
};

beforeEach(() => {
  vi.clearAllMocks();
  readerMounts.length = 0;
  readerRenders.length = 0;
  readerUnmount.run = () => {};
  events.length = 0;
  appConfig.loadAppConfig.mockResolvedValue({ reader: { libraryPath: null } });
  tauriAPI.scanLibrary.mockResolvedValue({ libraryPath: '/lib', books: [libraryBook] });
  tauriAPI.indexOpenBook.mockResolvedValue(undefined);
  tauriAPI.readBookLines.mockImplementation(async (_fp: string, start: number, end: number) => ({
    start,
    lines: Array.from({ length: end - start }, () => ''),
    lineCount: end,
  }));
  reconcile.reconcileLibraryScan.mockResolvedValue({
    shelfBooks: [{ ...libraryBook, fingerprint: 'fp-1' }],
    unavailableBooks: [],
  });
});

/** A dictionary set a record carries, so a test can see it reach `announceOpenBook`. */
const SAVED_SET = {
  activeProperNouns: ['properNouns', 'properNouns-_Cultivation'],
  defaultQuickAddDictionary: null,
};

describe('ReaderTab openBook', () => {
  it('fresh-open: decodes via tauriAPI, records it, announces the new identity, and starts reading', async () => {
    tauriAPI.openBook.mockResolvedValue({ status: 'opened', encoding, book: openedBook });
    bookRecordsBackend.recordBookOpened.mockResolvedValue({
      position: { line: 5, fraction: 0 },
      chapterOutline: null,
      manualChapterPattern: null,
      binding: { fictionDictionary: 'properNouns-f_Novel' },
      dictionarySet: SAVED_SET,
    });

    render(<ReaderTab isActive={true} />);
    fireEvent.click(await screen.findByText('open:novel.txt'));

    await screen.findByText('reading:novel.txt');
    expect(tauriAPI.openBook).toHaveBeenCalledWith('novel.txt', null, null);
    expect(bookRecordsBackend.recordBookOpened).toHaveBeenCalledWith(
      'fp-1',
      expect.objectContaining({ title: 'novel', lineCount: 100 })
    );
    expect(announceOpenBook).toHaveBeenCalledWith(
      { fingerprint: 'fp-1', fileName: 'novel.txt', title: 'novel' },
      { fictionDictionary: 'properNouns-f_Novel' },
      SAVED_SET
    );
    expect(screen.getByText('position:{"line":5,"fraction":0}')).toBeInTheDocument();
  });

  it('fresh-open: indexes the book for the Candidate finder, and a failed index does not block reading', async () => {
    tauriAPI.openBook.mockResolvedValue({ status: 'opened', encoding, book: openedBook });
    tauriAPI.indexOpenBook.mockRejectedValue(new Error('disk full'));
    bookRecordsBackend.recordBookOpened.mockResolvedValue({
      position: null,
      chapterOutline: null,
      manualChapterPattern: null,
      binding: null,
      dictionarySet: null,
    });

    render(<ReaderTab isActive={true} />);
    fireEvent.click(await screen.findByText('open:novel.txt'));

    await screen.findByText('reading:novel.txt');
    expect(tauriAPI.indexOpenBook).toHaveBeenCalledWith('fp-1');
  });

  it('reopen: skips the decode round trip and re-reads the record instead', async () => {
    tauriAPI.openBook.mockResolvedValue({ status: 'opened', encoding, book: openedBook });
    bookRecordsBackend.recordBookOpened.mockResolvedValue({
      position: null,
      chapterOutline: null,
      manualChapterPattern: null,
      binding: null,
      dictionarySet: null,
    });

    render(<ReaderTab isActive={true} />);
    fireEvent.click(await screen.findByText('open:novel.txt'));
    await screen.findByText('reading:novel.txt');
    fireEvent.click(screen.getByText('back'));
    // Back gives up the book's authority over the fiction dictionaries; the reopen below
    // takes it back.
    expect(announceClosedBook).toHaveBeenCalledTimes(1);

    bookRecordsBackend.loadBookRecords.mockResolvedValue({
      records: {
        'fp-1': {
          position: { line: 42, fraction: 0.5 },
          chapterOutline: null,
          manualChapterPattern: null,
          binding: { fictionDictionary: 'properNouns-f_Novel' },
          dictionarySet: SAVED_SET,
        },
      },
      droppedCount: 0,
    });
    fireEvent.click(await screen.findByText('open:novel.txt'));

    await waitFor(() =>
      expect(screen.getByText('position:{"line":42,"fraction":0.5}')).toBeInTheDocument()
    );
    // The decode round trip never runs a second time — the whole point of the reopen path.
    expect(tauriAPI.openBook).toHaveBeenCalledTimes(1);
    expect(bookRecordsBackend.loadBookRecords).toHaveBeenCalledTimes(1);
    expect(announceOpenBook).toHaveBeenCalledTimes(2);
    expect(announceOpenBook).toHaveBeenLastCalledWith(
      { fingerprint: 'fp-1', fileName: 'novel.txt', title: 'novel' },
      { fictionDictionary: 'properNouns-f_Novel' },
      SAVED_SET
    );
  });

  it('reopen waits for a position write queued before it (Back flushes as the reader unmounts)', async () => {
    tauriAPI.openBook.mockResolvedValue({ status: 'opened', encoding, book: openedBook });
    bookRecordsBackend.recordBookOpened.mockResolvedValue({
      position: null,
      chapterOutline: null,
      manualChapterPattern: null,
      binding: null,
      dictionarySet: null,
    });
    let records: Record<string, { position: unknown; binding: null }> = {
      'fp-1': { position: { line: 1, fraction: 0 }, binding: null },
    };
    bookRecordsBackend.loadBookRecords.mockImplementation(async () => ({
      records,
      droppedCount: 0,
    }));

    render(<ReaderTab isActive={true} />);
    fireEvent.click(await screen.findByText('open:novel.txt'));
    await screen.findByText('reading:novel.txt');
    fireEvent.click(screen.getByText('back'));

    // The final position write, still in flight when the reader clicks the book again.
    let landWrite: () => void = () => {};
    void bookRecordsBackend.queueWrite(
      () =>
        new Promise<void>((resolve) => {
          landWrite = () => {
            records = { 'fp-1': { position: { line: 900, fraction: 0.25 }, binding: null } };
            resolve();
          };
        })
    );
    fireEvent.click(await screen.findByText('open:novel.txt'));
    landWrite();

    await waitFor(() =>
      expect(screen.getByText('position:{"line":900,"fraction":0.25}')).toBeInTheDocument()
    );
  });

  it('a failed record write still opens the book, knowing nothing about it', async () => {
    tauriAPI.openBook.mockResolvedValue({ status: 'opened', encoding, book: openedBook });
    bookRecordsBackend.recordBookOpened.mockRejectedValue(new Error('disk full'));

    render(<ReaderTab isActive={true} />);
    fireEvent.click(await screen.findByText('open:novel.txt'));

    await screen.findByText('reading:novel.txt');
    expect(screen.getByText('position:null')).toBeInTheDocument();
    // "Never answered", so the new book takes authority over the previous one's binding.
    expect(announceOpenBook).toHaveBeenCalledWith(
      { fingerprint: 'fp-1', fileName: 'novel.txt', title: 'novel' },
      null,
      null
    );
  });

  it('a double click on a not-yet-open book only opens it once', async () => {
    let resolveOpen: (r: {
      status: string;
      encoding: EncodingReport;
      book: OpenBook;
    }) => void = () => {};
    tauriAPI.openBook.mockReturnValue(
      new Promise((resolve) => {
        resolveOpen = resolve;
      })
    );
    bookRecordsBackend.recordBookOpened.mockResolvedValue({
      position: null,
      chapterOutline: null,
      manualChapterPattern: null,
      binding: null,
      dictionarySet: null,
    });

    render(<ReaderTab isActive={true} />);
    const button = await screen.findByText('open:novel.txt');
    fireEvent.click(button);
    fireEvent.click(button);

    resolveOpen({ status: 'opened', encoding, book: openedBook });
    await screen.findByText('reading:novel.txt');

    expect(tauriAPI.openBook).toHaveBeenCalledTimes(1);
  });

  it('needsEncoding shows the encoding prompt instead of the reader', async () => {
    tauriAPI.openBook.mockResolvedValue({ status: 'needsEncoding', encoding });

    render(<ReaderTab isActive={true} />);
    fireEvent.click(await screen.findByText('open:novel.txt'));

    await screen.findByText('needs-encoding');
    expect(bookRecordsBackend.recordBookOpened).not.toHaveBeenCalled();
    expect(announceOpenBook).not.toHaveBeenCalled();
    // No book is on screen while the encoding is chosen, so the previous one lets go.
    expect(announceClosedBook).toHaveBeenCalledTimes(1);
  });

  it('a palette switch mounts a new reader for the new book, sharing one engine queue', async () => {
    const otherLibraryBook: LibraryBook = { ...libraryBook, fileName: 'other.txt', title: 'other' };
    const otherBook: OpenBook = { ...openedBook, fingerprint: 'fp-2', fileName: 'other.txt' };
    tauriAPI.scanLibrary.mockResolvedValue({
      libraryPath: '/lib',
      books: [libraryBook, otherLibraryBook],
    });
    reconcile.reconcileLibraryScan.mockResolvedValue({
      shelfBooks: [
        { ...libraryBook, fingerprint: 'fp-1' },
        { ...otherLibraryBook, fingerprint: 'fp-2' },
      ],
      unavailableBooks: [],
    });
    tauriAPI.openBook.mockImplementation(async (fileName: string) => ({
      status: 'opened',
      encoding,
      book: fileName === 'other.txt' ? otherBook : openedBook,
    }));
    bookRecordsBackend.recordBookOpened.mockResolvedValue({
      position: null,
      chapterOutline: null,
      manualChapterPattern: null,
      binding: null,
      dictionarySet: null,
    });

    render(<ReaderTab isActive={true} />);
    fireEvent.click(await screen.findByText('open:novel.txt'));
    fireEvent.click(await screen.findByText('switch:other.txt'));
    await screen.findByText('reading:other.txt');

    // Two mounts, not one mount re-rendered: the second book starts with nothing the
    // first left behind.
    expect(readerMounts.map((mount) => mount.fingerprint)).toEqual(['fp-1', 'fp-2']);
    // The queue outlives the reader, so a call still in flight from the first book is
    // ahead of the second book's calls on the same queue.
    expect(readerMounts[1].engine).toBe(readerMounts[0].engine);
  });

  it('reopening with another encoding asks, then decodes the same file with the choice', async () => {
    tauriAPI.openBook.mockResolvedValue({ status: 'opened', encoding, book: openedBook });
    const record = {
      position: { line: 70, fraction: 0 },
      chapterOutline: null,
      manualChapterPattern: null,
      binding: { fictionDictionary: 'properNouns-f_Novel' },
    };
    bookRecordsBackend.recordBookOpened.mockResolvedValue(record);

    render(<ReaderTab isActive={true} />);
    fireEvent.click(await screen.findByText('open:novel.txt'));
    fireEvent.click(await screen.findByText('reopen-encoding'));

    // The choice replaces the reader, as the low-confidence prompt does, and says what
    // the book is decoded with now.
    expect(await screen.findByText('choose-encoding')).toBeInTheDocument();
    expect(screen.getByText('current:UTF-8')).toBeInTheDocument();
    expect(screen.queryByText('reading:novel.txt')).not.toBeInTheDocument();

    tauriAPI.openBook.mockResolvedValue({
      status: 'opened',
      encoding: { ...encoding, label: 'Big5', overridden: true },
      book: openedBook,
    });
    fireEvent.click(screen.getByText('choose:Big5'));

    await screen.findByText('reading:novel.txt');
    expect(tauriAPI.openBook).toHaveBeenLastCalledWith('novel.txt', null, 'Big5');
    // Same bytes, same fingerprint: the record the reader comes back to is this book's own,
    // position and binding included.
    expect(bookRecordsBackend.recordBookOpened).toHaveBeenLastCalledWith(
      'fp-1',
      expect.objectContaining({ encodingLabel: 'Big5' })
    );
    expect(screen.getByText('position:{"line":70,"fraction":0}')).toBeInTheDocument();
    expect(readerMounts.map((mount) => mount.fingerprint)).toEqual(['fp-1', 'fp-1']);
  });

  it('Back from the encoding choice goes to the shelf, leaving the book as it was', async () => {
    tauriAPI.openBook.mockResolvedValue({ status: 'opened', encoding, book: openedBook });
    bookRecordsBackend.recordBookOpened.mockResolvedValue({
      position: null,
      chapterOutline: null,
      manualChapterPattern: null,
      binding: null,
      dictionarySet: null,
    });

    render(<ReaderTab isActive={true} />);
    fireEvent.click(await screen.findByText('open:novel.txt'));
    fireEvent.click(await screen.findByText('reopen-encoding'));
    fireEvent.click(await screen.findByText('prompt-back'));

    expect(await screen.findByText('open:novel.txt')).toBeInTheDocument();
    expect(tauriAPI.openBook).toHaveBeenCalledTimes(1);
  });

  it('a thrown open error surfaces on the shelf rather than switching to reading', async () => {
    tauriAPI.openBook.mockRejectedValue(new Error('disk exploded'));

    render(<ReaderTab isActive={true} />);
    fireEvent.click(await screen.findByText('open:novel.txt'));

    await waitFor(() => expect(screen.queryByText('reading:novel.txt')).not.toBeInTheDocument());
    expect(announceOpenBook).not.toHaveBeenCalled();
    // The open error shows on the shelf, and the scan's shelf stays beside it.
    await waitFor(() => expect(screen.getByText('notice:disk exploded')).toBeTruthy());
    expect(screen.getByText('open:novel.txt')).toBeTruthy();
  });

  describe('with two books on the shelf', () => {
    const otherLibraryBook: LibraryBook = { ...libraryBook, fileName: 'other.txt', title: 'other' };
    const otherBook: OpenBook = { ...openedBook, fingerprint: 'fp-2', fileName: 'other.txt' };

    beforeEach(() => {
      tauriAPI.scanLibrary.mockResolvedValue({
        libraryPath: '/lib',
        books: [libraryBook, otherLibraryBook],
      });
      reconcile.reconcileLibraryScan.mockResolvedValue({
        shelfBooks: [
          { ...libraryBook, fingerprint: 'fp-1' },
          { ...otherLibraryBook, fingerprint: 'fp-2' },
        ],
        unavailableBooks: [],
      });
      bookRecordsBackend.recordBookOpened.mockResolvedValue({
        position: null,
        chapterOutline: null,
        manualChapterPattern: null,
        binding: null,
        dictionarySet: null,
      });
    });

    it('a failed palette switch leaves reading the way Back does', async () => {
      tauriAPI.openBook.mockImplementation(async (fileName: string) => {
        if (fileName === 'other.txt') throw new Error('disk exploded');
        return { status: 'opened', encoding, book: openedBook };
      });

      render(<ReaderTab isActive={true} />);
      fireEvent.click(await screen.findByText('open:novel.txt'));
      fireEvent.click(await screen.findByText('switch:other.txt'));

      await waitFor(() => expect(screen.getByText('notice:disk exploded')).toBeTruthy());
      // The shelf is on screen, so the first book no longer holds the fiction slice, and
      // the next launch does not resume it.
      expect(announceClosedBook).toHaveBeenCalledTimes(1);
      expect(appConfig.saveAppConfig).toHaveBeenLastCalledWith({
        reader: { resumeOnLaunch: false },
      });
    });

    it('of two opens in flight, the one started last lands, whichever decodes first', async () => {
      const resolvers: Record<string, (book: OpenBook) => void> = {};
      tauriAPI.openBook.mockImplementation(
        (fileName: string) =>
          new Promise((resolve) => {
            resolvers[fileName] = (book) => resolve({ status: 'opened', encoding, book });
          })
      );

      render(<ReaderTab isActive={true} />);
      fireEvent.click(await screen.findByText('open:novel.txt'));
      fireEvent.click(await screen.findByText('open:other.txt'));
      await waitFor(() => expect(tauriAPI.openBook).toHaveBeenCalledTimes(2));

      resolvers['other.txt'](otherBook);
      await screen.findByText('reading:other.txt');
      resolvers['novel.txt'](openedBook);
      await waitFor(() =>
        expect(bookRecordsBackend.recordBookOpened).toHaveBeenCalledWith('fp-1', expect.anything())
      );
      await new Promise((r) => setTimeout(r, 0));

      expect(screen.getByText('reading:other.txt')).toBeInTheDocument();
      expect(announceOpenBook).toHaveBeenCalledTimes(1);
      expect(announceOpenBook).toHaveBeenLastCalledWith(
        { fingerprint: 'fp-2', fileName: 'other.txt', title: 'novel' },
        null,
        null
      );
    });
  });
});

describe('ReaderTab remembers the last book across launches', () => {
  beforeEach(() => {
    tauriAPI.openBook.mockResolvedValue({ status: 'opened', encoding, book: openedBook });
    bookRecordsBackend.recordBookOpened.mockResolvedValue({
      position: null,
      chapterOutline: null,
      manualChapterPattern: null,
      binding: null,
      dictionarySet: null,
    });
    appConfig.saveAppConfig.mockResolvedValue(undefined);
  });

  it('opening a book remembers it; Back keeps it as last but stops resuming', async () => {
    render(<ReaderTab isActive={true} />);
    fireEvent.click(await screen.findByText('open:novel.txt'));
    await screen.findByText('reading:novel.txt');
    expect(appConfig.saveAppConfig).toHaveBeenLastCalledWith({
      reader: { lastBook: 'fp-1', resumeOnLaunch: true },
    });

    fireEvent.click(screen.getByText('back'));
    expect(appConfig.saveAppConfig).toHaveBeenLastCalledWith({
      reader: { resumeOnLaunch: false },
    });
    // The shelf offers it back.
    expect(await screen.findByText('continue:novel.txt')).toBeInTheDocument();
  });

  it('a launch after quitting mid-book reopens it with no click', async () => {
    appConfig.loadAppConfig.mockResolvedValue({
      reader: { libraryPath: null, lastBook: 'fp-1', resumeOnLaunch: true },
    });

    render(<ReaderTab isActive={true} />);

    await screen.findByText('reading:novel.txt');
    expect(tauriAPI.openBook).toHaveBeenCalledTimes(1);
    expect(announceOpenBook).toHaveBeenCalledWith(
      { fingerprint: 'fp-1', fileName: 'novel.txt', title: 'novel' },
      null,
      null
    );
  });

  it('a launch after going Back to the shelf stays on the shelf, offering the book', async () => {
    appConfig.loadAppConfig.mockResolvedValue({
      reader: { libraryPath: null, lastBook: 'fp-1', resumeOnLaunch: false },
    });

    render(<ReaderTab isActive={true} />);

    expect(await screen.findByText('continue:novel.txt')).toBeInTheDocument();
    expect(tauriAPI.openBook).not.toHaveBeenCalled();
  });

  it('a last book no longer on the shelf is neither reopened nor offered', async () => {
    appConfig.loadAppConfig.mockResolvedValue({
      reader: { libraryPath: null, lastBook: 'fp-gone', resumeOnLaunch: true },
    });

    render(<ReaderTab isActive={true} />);

    await screen.findByText('open:novel.txt');
    // The resume check's read (the library's folder setting comes from `useAppConfig`).
    await waitFor(() => expect(appConfig.loadAppConfig).toHaveBeenCalledTimes(1));
    expect(screen.getByText('continue:none')).toBeInTheDocument();
    expect(tauriAPI.openBook).not.toHaveBeenCalled();
  });

  it('a failed remember write does not stop the book opening', async () => {
    appConfig.saveAppConfig.mockRejectedValue(new Error("Couldn't read config.json"));

    render(<ReaderTab isActive={true} />);
    fireEvent.click(await screen.findByText('open:novel.txt'));

    expect(await screen.findByText('reading:novel.txt')).toBeInTheDocument();
  });
});

describe('ReaderTab omissions', () => {
  it('a saved change remounts the reader with the new list, at the position its unmount wrote', async () => {
    tauriAPI.openBook.mockResolvedValue({ status: 'opened', encoding, book: openedBook });
    bookRecordsBackend.recordBookOpened.mockResolvedValue({
      fingerprint: 'fp-1',
      position: { line: 1, fraction: 0 },
      binding: null,
      omissions: [],
    });
    let records: Record<string, { fingerprint: string; position: unknown; omissions: string[] }> = {
      'fp-1': { fingerprint: 'fp-1', position: { line: 1, fraction: 0 }, omissions: [] },
    };
    bookRecordsBackend.loadBookRecords.mockImplementation(async () => ({
      records,
      droppedCount: 0,
    }));
    bookRecordsBackend.setOmissions.mockImplementation((fingerprint: string, omissions: string[]) =>
      bookRecordsBackend.queueWrite(async () => {
        records = { ...records, [fingerprint]: { ...records[fingerprint], omissions } };
      })
    );

    render(<ReaderTab isActive={true} />);
    fireEvent.click(await screen.findByText('open:novel.txt'));
    await screen.findByText('reading:novel.txt');
    // Where the reader scrolled to since the open: written only as it unmounts.
    readerUnmount.run = () =>
      void bookRecordsBackend.queueWrite(async () => {
        records = {
          ...records,
          'fp-1': { ...records['fp-1'], position: { line: 300, fraction: 0.5 } },
        };
      });

    fireEvent.click(screen.getByText('omit'));

    await waitFor(() =>
      expect(screen.getByText('position:{"line":300,"fraction":0.5}')).toBeInTheDocument()
    );
    expect(screen.getByText('omissions:["@x"]')).toBeInTheDocument();
    expect(bookRecordsBackend.setOmissions).toHaveBeenCalledWith('fp-1', ['@x']);
    expect(readerMounts.map((mount) => mount.fingerprint)).toEqual(['fp-1', 'fp-1']);
    // The new Omissions are read at the store's construction, so the remount gets a new one.
    expect(readerMounts[1].lines).not.toBe(readerMounts[0].lines);
    // The text stays decoded and the binding stays applied: no decode, no re-announce.
    expect(tauriAPI.openBook).toHaveBeenCalledTimes(1);
    expect(announceOpenBook).toHaveBeenCalledTimes(1);
  });
});

describe('ReaderTab fetches the first pages before the Reader mounts', () => {
  // Long enough that the saved position's page (13, as for 大唐双龙传) is in the book.
  const longBook: OpenBook = { ...openedBook, lineCount: 10_000 };
  const SAVED = { line: 6_600, fraction: 0 };

  /** Reads the test settles by hand, keyed by start line. */
  function deferLineReads() {
    const pending = new Map<number, { resolve: () => void; reject: (e: Error) => void }>();
    tauriAPI.readBookLines.mockImplementation(
      (_fp: string, start: number, end: number) =>
        new Promise((resolve, reject) => {
          pending.set(start, {
            resolve: () =>
              resolve({ start, lines: Array(end - start).fill(''), lineCount: 10_000 }),
            reject,
          });
        })
    );
    return pending;
  }

  /** Waits for both opening reads to be asked for. */
  async function bothRequested(pending: Map<number, unknown>) {
    await waitFor(() => {
      expect(pending.has(0)).toBe(true);
      expect(pending.has(6_500)).toBe(true);
    });
  }

  beforeEach(() => {
    tauriAPI.openBook.mockResolvedValue({ status: 'opened', encoding, book: longBook });
    bookRecordsBackend.recordBookOpened.mockResolvedValue({
      position: SAVED,
      chapterOutline: null,
      manualChapterPattern: null,
      binding: null,
      dictionarySet: null,
    });
    bookRecordsBackend.loadBookRecords.mockResolvedValue({
      records: { 'fp-1': { position: SAVED, binding: null } },
      droppedCount: 0,
    });
  });

  it('open: mounts the Reader only once page 0 and the saved page have landed', async () => {
    const pending = deferLineReads();

    render(<ReaderTab isActive={true} />);
    fireEvent.click(await screen.findByText('open:novel.txt'));
    await bothRequested(pending);

    pending.get(0)?.resolve();
    await new Promise((r) => setTimeout(r, 0));
    expect(screen.queryByText('reading:novel.txt')).not.toBeInTheDocument();

    pending.get(6_500)?.resolve();
    await screen.findByText('reading:novel.txt');
    expect(tauriAPI.readBookLines).toHaveBeenCalledWith('fp-1', 0, 500);
    expect(tauriAPI.readBookLines).toHaveBeenCalledWith('fp-1', 6_500, 7_000);
  });

  it('reopen: fetches both pages again into a new store, and mounts once they land', async () => {
    render(<ReaderTab isActive={true} />);
    fireEvent.click(await screen.findByText('open:novel.txt'));
    await screen.findByText('reading:novel.txt');
    fireEvent.click(screen.getByText('back'));

    const pending = deferLineReads();
    fireEvent.click(await screen.findByText('open:novel.txt'));
    await bothRequested(pending);
    pending.get(0)?.resolve();
    await new Promise((r) => setTimeout(r, 0));
    expect(screen.queryByText('reading:novel.txt')).not.toBeInTheDocument();

    pending.get(6_500)?.resolve();
    await screen.findByText('reading:novel.txt');
    expect(readerMounts).toHaveLength(2);
    expect(readerMounts[1].lines).not.toBe(readerMounts[0].lines);
    // The new store holds the pages it fetched: the mount finds the saved page loaded.
    const lines = readerMounts[1].lines as { getLine: (i: number) => string | undefined };
    expect(lines.getLine(6_600)).toBe('');
  });

  it('a palette switch to the book on screen fetches nothing and mounts nothing', async () => {
    render(<ReaderTab isActive={true} />);
    fireEvent.click(await screen.findByText('open:novel.txt'));
    await screen.findByText('reading:novel.txt');
    tauriAPI.readBookLines.mockClear();
    bookRecordsBackend.readSettledRecords.mockClear();

    // The stub's switch button names other.txt, so switch through the shelf it was handed.
    act(() => {
      readerShelf.current?.switchBook('novel.txt');
    });
    await waitFor(() => expect(bookRecordsBackend.readSettledRecords).toHaveBeenCalledTimes(1));
    await new Promise((r) => setTimeout(r, 0));

    expect(tauriAPI.readBookLines).not.toHaveBeenCalled();
    expect(readerMounts).toHaveLength(1);
  });

  it('a failed fetch still mounts the Reader', async () => {
    tauriAPI.readBookLines.mockRejectedValue(new Error('No book is open'));

    render(<ReaderTab isActive={true} />);
    fireEvent.click(await screen.findByText('open:novel.txt'));

    expect(await screen.findByText('reading:novel.txt')).toBeInTheDocument();
  });

  it('an open superseded while its pages are in flight does not mount', async () => {
    const otherLibraryBook: LibraryBook = { ...libraryBook, fileName: 'other.txt', title: 'other' };
    const otherBook: OpenBook = { ...longBook, fingerprint: 'fp-2', fileName: 'other.txt' };
    tauriAPI.scanLibrary.mockResolvedValue({
      libraryPath: '/lib',
      books: [libraryBook, otherLibraryBook],
    });
    reconcile.reconcileLibraryScan.mockResolvedValue({
      shelfBooks: [
        { ...libraryBook, fingerprint: 'fp-1' },
        { ...otherLibraryBook, fingerprint: 'fp-2' },
      ],
      unavailableBooks: [],
    });
    tauriAPI.openBook.mockImplementation(async (fileName: string) => ({
      status: 'opened',
      encoding,
      book: fileName === 'other.txt' ? otherBook : longBook,
    }));
    const pending = deferLineReads();

    render(<ReaderTab isActive={true} />);
    fireEvent.click(await screen.findByText('open:novel.txt'));
    await bothRequested(pending);
    // The first book's reads are still in flight when the second open starts.
    tauriAPI.readBookLines.mockImplementation(async (_fp: string, start: number, end: number) => ({
      start,
      lines: Array(end - start).fill(''),
      lineCount: 10_000,
    }));
    fireEvent.click(await screen.findByText('open:other.txt'));
    await screen.findByText('reading:other.txt');
    pending.get(0)?.resolve();
    pending.get(6_500)?.resolve();
    await new Promise((r) => setTimeout(r, 0));

    expect(screen.getByText('reading:other.txt')).toBeInTheDocument();
    expect(readerMounts.map((mount) => mount.fingerprint)).toEqual(['fp-2']);
  });
});

describe('ReaderTab keeps BookReader memoizable', () => {
  // `BookReader` is memoized (#108, #116); that only helps if a config write, which
  // re-renders `ReaderTab`, hands it every prop with the identity it had.
  it('a config write re-renders ReaderTab, and every prop BookReader gets keeps its identity', async () => {
    tauriAPI.openBook.mockResolvedValue({ status: 'opened', encoding, book: openedBook });
    bookRecordsBackend.recordBookOpened.mockResolvedValue({
      position: null,
      chapterOutline: null,
      manualChapterPattern: null,
      binding: null,
      dictionarySet: null,
    });
    appConfig.saveAppConfig.mockResolvedValue(undefined);
    render(<ReaderTab isActive={true} />);
    fireEvent.click(await screen.findByText('open:novel.txt'));
    await screen.findByText('reading:novel.txt');
    const settled = readerRenders[readerRenders.length - 1]!;
    expect(settled.openBindingDialog).toBe(openDialog);
    const rendersBefore = readerRenders.length;

    act(() => publisher.publish());

    // The stub isn't memoized, so it renders whenever ReaderTab does.
    expect(readerRenders.length).toBeGreaterThan(rendersBefore);
    const after = readerRenders[readerRenders.length - 1]!;
    for (const name of Object.keys(settled)) {
      expect({ name, same: after[name] === settled[name] }).toEqual({ name, same: true });
    }
  });
});

describe('ReaderTab warms the reopen before the Reader mounts', () => {
  const longBook: OpenBook = { ...openedBook, lineCount: 10_000 };
  const SAVED = { line: 6_600, fraction: 0 };

  beforeEach(() => {
    tauriAPI.openBook.mockResolvedValue({ status: 'opened', encoding, book: longBook });
    bookRecordsBackend.recordBookOpened.mockResolvedValue({
      position: SAVED,
      chapterOutline: null,
      manualChapterPattern: null,
      binding: null,
      omissions: [],
      dictionarySet: null,
    });
    bookRecordsBackend.loadBookRecords.mockResolvedValue({
      records: { 'fp-1': { fingerprint: 'fp-1', position: SAVED, binding: null, omissions: [] } },
      droppedCount: 0,
    });
    tauriAPI.readBookLines.mockImplementation(async (_fp: string, start: number, end: number) => {
      events.push('fetch');
      return { start, lines: Array(end - start).fill(''), lineCount: 10_000 };
    });
  });

  /** Opens the book, then goes Back to the shelf, with the events so far cleared. */
  async function openThenBack(): Promise<void> {
    render(<ReaderTab isActive={true} />);
    fireEvent.click(await screen.findByText('open:novel.txt'));
    await screen.findByText('reading:novel.txt');
    fireEvent.click(screen.getByText('back'));
    await screen.findByText('open:novel.txt');
    events.length = 0;
    warmUp.warmOpeningChunks.mockClear();
  }

  it('reopen: fetch, yield, warm, yield again, then mount, with the warm cache handed to the Reader', async () => {
    await openThenBack();

    fireEvent.click(screen.getByText('open:novel.txt'));
    // The stub records its mount in an effect, which can run after the text is on screen.
    await waitFor(() =>
      expect(events).toEqual(['fetch', 'fetch', 'yield', 'warm', 'yield', 'mount'])
    );
    // Planned at the saved line, in the last mount's viewport, through the Reader's own calls.
    expect(warmUp.warmOpeningChunks).toHaveBeenCalledWith(
      expect.objectContaining({
        geometry: { lineCount: 10_000, anchorLine: 6_600, viewportLines: 30, overscanLines: 24 },
        dictionaryVersion: 5,
        engine: readerEngine,
      })
    );
    const warmed = await warmUp.warmOpeningChunks.mock.results[0]!.value;
    expect(readerMounts[1]!.warmCache).toBe(warmed);
    expect(readerMounts[1]!.lines).not.toBe(readerMounts[0]!.lines);
  });

  it('the open does not warm', async () => {
    render(<ReaderTab isActive={true} />);
    fireEvent.click(await screen.findByText('open:novel.txt'));
    await screen.findByText('reading:novel.txt');

    expect(warmUp.warmOpeningChunks).not.toHaveBeenCalled();
    // Only the yield before the mount (#128).
    await waitFor(() => expect(events).toEqual(['fetch', 'fetch', 'yield', 'mount']));
    expect(readerMounts[0]!.warmCache).toBeNull();
  });

  it('open: the mount waits for the binding apply, then yields a frame', async () => {
    let finishApply!: () => void;
    announceOpenBook.mockReturnValueOnce(new Promise<void>((resolve) => (finishApply = resolve)));

    render(<ReaderTab isActive={true} />);
    fireEvent.click(await screen.findByText('open:novel.txt'));
    await waitFor(() => expect(events).toEqual(['fetch', 'fetch']));
    await new Promise((r) => setTimeout(r, 10));
    // The pages are in; the apply, engine rebuild included, is not.
    expect(events).toEqual(['fetch', 'fetch']);

    finishApply();
    await waitFor(() => expect(events).toEqual(['fetch', 'fetch', 'yield', 'mount']));
  });

  it('open: the mount waits for the pages when the apply settles first', async () => {
    let releasePages!: () => void;
    const pages = new Promise<void>((resolve) => (releasePages = resolve));
    tauriAPI.readBookLines.mockImplementation(async (_fp: string, start: number, end: number) => {
      await pages;
      events.push('fetch');
      return { start, lines: Array(end - start).fill(''), lineCount: 10_000 };
    });
    announceOpenBook.mockImplementationOnce(async () => {
      events.push('applied');
    });

    render(<ReaderTab isActive={true} />);
    fireEvent.click(await screen.findByText('open:novel.txt'));
    await waitFor(() => expect(events).toEqual(['applied']));
    await new Promise((r) => setTimeout(r, 10));
    expect(events).toEqual(['applied']);

    releasePages();
    await waitFor(() => expect(events).toEqual(['applied', 'fetch', 'fetch', 'yield', 'mount']));
  });

  it('a newer open during the yield before the mount wins, and the older one never mounts', async () => {
    const otherLibraryBook: LibraryBook = { ...libraryBook, fileName: 'other.txt', title: 'other' };
    const otherBook: OpenBook = { ...longBook, fingerprint: 'fp-2', fileName: 'other.txt' };
    tauriAPI.scanLibrary.mockResolvedValue({
      libraryPath: '/lib',
      books: [libraryBook, otherLibraryBook],
    });
    reconcile.reconcileLibraryScan.mockResolvedValue({
      shelfBooks: [
        { ...libraryBook, fingerprint: 'fp-1' },
        { ...otherLibraryBook, fingerprint: 'fp-2' },
      ],
      unavailableBooks: [],
    });
    tauriAPI.openBook.mockImplementation(async (fileName: string) => ({
      status: 'opened',
      encoding,
      book: fileName === 'other.txt' ? otherBook : longBook,
    }));
    let finishYield!: () => void;
    warmUp.yieldFrame.mockImplementationOnce(
      () => new Promise<void>((resolve) => (finishYield = resolve))
    );

    render(<ReaderTab isActive={true} />);
    fireEvent.click(await screen.findByText('open:novel.txt'));
    await waitFor(() => expect(warmUp.yieldFrame).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByText('open:other.txt'));
    await screen.findByText('reading:other.txt');
    finishYield();
    await new Promise((r) => setTimeout(r, 0));

    expect(screen.getByText('reading:other.txt')).toBeInTheDocument();
    expect(readerMounts.map((mount) => mount.fingerprint)).toEqual(['fp-2']);
  });

  it('reopen: does not wait for the binding apply', async () => {
    await openThenBack();
    announceOpenBook.mockReturnValueOnce(new Promise<void>(() => {}));

    fireEvent.click(screen.getByText('open:novel.txt'));
    await screen.findByText('reading:novel.txt');

    expect(announceOpenBook).toHaveBeenCalledTimes(2);
    await waitFor(() =>
      expect(events).toEqual(['fetch', 'fetch', 'yield', 'warm', 'yield', 'mount'])
    );
  });

  it('a newer open during the warm-up wins, and the reopen never mounts', async () => {
    const otherLibraryBook: LibraryBook = { ...libraryBook, fileName: 'other.txt', title: 'other' };
    const otherBook: OpenBook = { ...longBook, fingerprint: 'fp-2', fileName: 'other.txt' };
    tauriAPI.scanLibrary.mockResolvedValue({
      libraryPath: '/lib',
      books: [libraryBook, otherLibraryBook],
    });
    reconcile.reconcileLibraryScan.mockResolvedValue({
      shelfBooks: [
        { ...libraryBook, fingerprint: 'fp-1' },
        { ...otherLibraryBook, fingerprint: 'fp-2' },
      ],
      unavailableBooks: [],
    });
    tauriAPI.openBook.mockImplementation(async (fileName: string) => ({
      status: 'opened',
      encoding,
      book: fileName === 'other.txt' ? otherBook : longBook,
    }));
    await openThenBack();
    let finishWarm!: (cache: unknown) => void;
    warmUp.warmOpeningChunks.mockImplementationOnce(
      () => new Promise((resolve) => (finishWarm = resolve))
    );

    fireEvent.click(screen.getByText('open:novel.txt'));
    await waitFor(() => expect(warmUp.warmOpeningChunks).toHaveBeenCalled());
    fireEvent.click(screen.getByText('open:other.txt'));
    await screen.findByText('reading:other.txt');
    finishWarm({ warmed: 'late' });
    await new Promise((r) => setTimeout(r, 0));

    expect(screen.getByText('reading:other.txt')).toBeInTheDocument();
    expect(readerMounts.map((mount) => mount.fingerprint)).toEqual(['fp-1', 'fp-2']);
    // The late reopen wrote nothing over the newer book: its Reader keeps its own store.
    expect(readerRenders[readerRenders.length - 1]!.lines).toBe(readerMounts[1]!.lines);
  });

  it('an Omissions reload mounts without the warm cache: its text is not the one warmed', async () => {
    bookRecordsBackend.setOmissions.mockResolvedValue(undefined);
    await openThenBack();
    fireEvent.click(screen.getByText('open:novel.txt'));
    await screen.findByText('reading:novel.txt');
    expect(readerMounts[1]!.warmCache).not.toBeNull();

    fireEvent.click(screen.getByText('omit'));
    await waitFor(() => expect(readerMounts).toHaveLength(3));

    expect(readerMounts[2]!.warmCache).toBeNull();
  });
});
