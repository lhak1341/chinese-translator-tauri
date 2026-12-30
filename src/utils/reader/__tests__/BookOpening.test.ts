import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createBookOpening } from '../BookOpening';
import type { OpeningOutcome, ReadingSession } from '../BookOpening';
import { makeBookRecord } from '../records/__tests__/bookRecordFixture';
import type {
  BookRecord,
  EncodingReport,
  LibraryBook,
  OpenBookResult,
} from '../../../types/ReaderTypes';

/**
 * The ordering of a book opening, over a fake Rust that holds one decoded book as the real one
 * does: whichever decode finished last. Page reads go through the real `BookLinesStore`, so a
 * slot holding the wrong book shows up as missing or wrong lines, as in the app.
 */

/** Everything an opening did that others can see, in order. */
const events = vi.hoisted(() => [] as string[]);

const rust = vi.hoisted(() => ({
  openBook: vi.fn(),
  indexOpenBook: vi.fn(),
  readBookLines: vi.fn(),
}));
global.window.electronAPI = rust as unknown as typeof window.electronAPI;

const steps = vi.hoisted(() => ({
  yieldFrame: vi.fn(),
  saveAppConfig: vi.fn(),
}));
vi.mock(import('../../frameYield'), () => ({ yieldFrame: steps.yieldFrame }));
vi.mock(import('../../appConfig'), () => ({ saveAppConfig: steps.saveAppConfig }) as never);

const backend = vi.hoisted(() => ({ recordBookOpened: vi.fn(), readSettledRecords: vi.fn() }));
vi.mock(import('../records/BookRecordsBackend'), () => backend as never);

const LINE_COUNT = 10_000;
/** Page 13, so an opening fetches two pages. */
const SAVED = { line: 6_600, fraction: 0 };

const libraryBook = (name: string): LibraryBook => ({
  fileName: `${name}.txt`,
  title: name,
  sizeBytes: 100,
  modifiedMs: 7,
});
const A = libraryBook('a');
const B = libraryBook('b');
const C = libraryBook('c');

const report = (label: string, overridden = false): EncodingReport => ({
  label,
  detectedLabel: 'UTF-8',
  strictlyClean: true,
  overridden,
  reason: null,
  candidates: [],
});

/** The library folder setting. */
let folder: string;
/** The text of the files that differ from the default, by full path. The fingerprint stays the
 * default one: an edit past the first 64 KB that keeps the size does not change it. */
let disk: Map<string, string>;
/** The one decoded book. Its fingerprint is the file's, the same under every encoding. */
let slot: { fingerprint: string; text: string; encoding: string } | null;
let records: Record<string, BookRecord>;
/** Decodes held until the test lets them finish, by file name and requested encoding. */
let held: Map<string, () => void>;
let holdDecodes: boolean;
const decodeKey = (fileName: string, encoding: string | null) => `${fileName}:${encoding}`;

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

function setup() {
  const announceOpenBook = vi.fn(async (book: { fingerprint: string }) => {
    events.push(`announce:${book.fingerprint}`);
  });
  const announceClosedBook = vi.fn(() => {
    events.push('closed');
  });
  const opening = createBookOpening({
    announceOpenBook,
    announceClosedBook,
    getLibraryPath: () => folder,
  });
  return { opening, announceOpenBook, announceClosedBook };
}

function sessionOf(outcome: OpeningOutcome): ReadingSession {
  if (outcome.kind !== 'opened') throw new Error(`expected opened, got ${outcome.kind}`);
  return outcome.session;
}

/** The first line as the Reader would show it: which book, decoded how. */
const firstLine = (outcome: OpeningOutcome) => sessionOf(outcome).lines.getLine(0);

beforeEach(() => {
  vi.resetAllMocks();
  events.length = 0;
  folder = '/lib';
  disk = new Map();
  slot = null;
  records = {};
  held = new Map();
  holdDecodes = false;

  rust.openBook.mockImplementation(
    async (fileName: string, path: string | null, encoding: string | null) => {
      if (holdDecodes) {
        const gate = deferred<void>();
        held.set(decodeKey(fileName, encoding), () => gate.resolve());
        await gate.promise;
      }
      const label = encoding ?? 'UTF-8';
      const fingerprint = `fp-${fileName[0]}`;
      const text = disk.get(`${path}/${fileName}`) ?? fingerprint;
      slot = { fingerprint, text, encoding: label };
      const result: OpenBookResult = {
        status: 'opened',
        encoding: report(label, encoding !== null),
        book: { fingerprint, fileName, title: fileName, lineCount: LINE_COUNT, sizeBytes: 100 },
      };
      return result;
    }
  );
  rust.readBookLines.mockImplementation(async (fingerprint: string, start: number, end: number) => {
    events.push('fetch');
    if (slot?.fingerprint !== fingerprint) throw new Error('A different book is open');
    const line = `${slot.text}/${slot.encoding}`;
    return { start, lines: Array(end - start).fill(line), lineCount: LINE_COUNT };
  });
  rust.indexOpenBook.mockResolvedValue(undefined);
  steps.yieldFrame.mockImplementation(async () => {
    events.push('yield');
  });
  steps.saveAppConfig.mockResolvedValue(undefined);
  backend.recordBookOpened.mockImplementation(
    async (fingerprint: string, observed: Partial<BookRecord>) => {
      records[fingerprint] = makeBookRecord({
        ...(records[fingerprint] ?? { position: SAVED }),
        ...observed,
        fingerprint,
      });
      return records[fingerprint];
    }
  );
  backend.readSettledRecords.mockImplementation(async () => records);
});

describe('a full open', () => {
  it('decodes, records, announces before the fetch, then yields a frame', async () => {
    const { opening, announceOpenBook } = setup();

    const session = sessionOf(await opening.open(A));

    expect(rust.openBook).toHaveBeenCalledWith('a.txt', '/lib', null);
    expect(backend.recordBookOpened).toHaveBeenCalledWith(
      'fp-a',
      expect.objectContaining({ encodingLabel: 'UTF-8', lineCount: LINE_COUNT, modifiedMs: 7 })
    );
    expect(announceOpenBook).toHaveBeenCalledWith(
      { fingerprint: 'fp-a', fileName: 'a.txt', title: 'a.txt' },
      null,
      null
    );
    expect(events).toEqual(['announce:fp-a', 'fetch', 'fetch', 'yield']);
    // Page 0 and the saved position's page are in before the mount.
    expect(session.lines.getLine(0)).toBe('fp-a/UTF-8');
    expect(session.lines.getLine(SAVED.line)).toBe('fp-a/UTF-8');
    expect(steps.saveAppConfig).toHaveBeenLastCalledWith({
      reader: { lastBook: 'fp-a', resumeOnLaunch: true },
    });
  });

  it('waits for the binding apply, and for the pages when the apply settles first', async () => {
    const { opening, announceOpenBook } = setup();
    const apply = deferred<void>();
    announceOpenBook.mockReturnValueOnce(apply.promise);
    const outcome = opening.open(A);
    await tick();
    expect(events).toEqual(['fetch', 'fetch']);
    apply.resolve();
    await outcome;
    expect(events).toEqual(['fetch', 'fetch', 'yield']);

    const pages = deferred<void>();
    rust.readBookLines.mockImplementation(async (_fp: string, start: number) => {
      await pages.promise;
      return { start, lines: [], lineCount: LINE_COUNT };
    });
    events.length = 0;
    const second = opening.open(B);
    await tick();
    expect(events).toEqual(['announce:fp-b']);
    pages.resolve();
    await second;
    expect(events).toEqual(['announce:fp-b', 'yield']);
  });

  it('a failed record write still opens the book, announced as never answered', async () => {
    backend.recordBookOpened.mockRejectedValue(new Error('disk full'));
    const { opening, announceOpenBook } = setup();

    const session = sessionOf(await opening.open(A));

    expect(session.record.position).toBeNull();
    expect(announceOpenBook).toHaveBeenCalledWith(expect.anything(), null, null);
  });

  it('a failed page fetch, index or config write does not stop it', async () => {
    rust.readBookLines.mockRejectedValue(new Error('No book is open'));
    rust.indexOpenBook.mockRejectedValue(new Error('disk full'));
    steps.saveAppConfig.mockRejectedValue(new Error("Couldn't read config.json"));
    const { opening } = setup();

    expect((await opening.open(A)).kind).toBe('opened');
    expect(rust.indexOpenBook).toHaveBeenCalledWith('fp-a');
  });

  it('a failed decode lets go of the book shown before it', async () => {
    const { opening, announceClosedBook } = setup();
    await opening.open(A);
    rust.openBook.mockRejectedValueOnce(new Error('disk exploded'));

    expect(await opening.open(B)).toEqual({ kind: 'failed', message: 'disk exploded' });

    expect(announceClosedBook).toHaveBeenCalledTimes(1);
    expect(steps.saveAppConfig).toHaveBeenLastCalledWith({ reader: { resumeOnLaunch: false } });
  });

  it('an unsure encoding asks, recording nothing and letting go of the last book', async () => {
    const { opening, announceOpenBook, announceClosedBook } = setup();
    rust.openBook.mockResolvedValueOnce({ status: 'needsEncoding', encoding: report('GBK') });

    const outcome = await opening.open(A);

    expect(outcome).toEqual({ kind: 'needsEncoding', book: A, report: report('GBK') });
    expect(backend.recordBookOpened).not.toHaveBeenCalled();
    expect(announceOpenBook).not.toHaveBeenCalled();
    expect(announceClosedBook).toHaveBeenCalledTimes(1);
  });
});

describe('a reopen', () => {
  async function openedThenLeft() {
    const context = setup();
    const first = sessionOf(await context.opening.open(A));
    context.opening.leave();
    events.length = 0;
    return { ...context, first };
  }

  it('skips the decode: fetch into a new store, then yield twice', async () => {
    const { opening, first } = await openedThenLeft();

    const session = sessionOf(await opening.open(A));

    expect(rust.openBook).toHaveBeenCalledTimes(1);
    expect(events).toEqual(['announce:fp-a', 'fetch', 'fetch', 'yield', 'yield']);
    expect(session.lines).not.toBe(first.lines);
  });

  it('restores the position written since, read behind the writes already queued', async () => {
    const { opening } = await openedThenLeft();
    const write = deferred<void>();
    backend.readSettledRecords.mockImplementation(async () => {
      await write.promise;
      return records;
    });

    const outcome = opening.open(A);
    records = { 'fp-a': makeBookRecord({ position: { line: 900, fraction: 0.25 } }) };
    write.resolve();

    expect(sessionOf(await outcome).record.position).toEqual({ line: 900, fraction: 0.25 });
  });

  it.each([
    ['cannot be read', () => backend.readSettledRecords.mockRejectedValueOnce(new Error('io'))],
    ['is missing', () => backend.readSettledRecords.mockResolvedValueOnce({})],
  ])('a record that %s announces the answers of the last opening', async (_name, breakRecord) => {
    records['fp-a'] = makeBookRecord({ binding: { fictionDictionary: 'properNouns-f_A' } });
    const { opening, announceOpenBook } = await openedThenLeft();
    announceOpenBook.mockClear();
    breakRecord();

    expect((await opening.open(A)).kind).toBe('opened');

    expect(announceOpenBook).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ fingerprint: 'fp-a' }),
      { fictionDictionary: 'properNouns-f_A' },
      null
    );
  });

  it('does not wait for the binding apply', async () => {
    const { opening, announceOpenBook } = await openedThenLeft();
    announceOpenBook.mockReturnValueOnce(new Promise<void>(() => {}));

    expect((await opening.open(A)).kind).toBe('opened');
  });

  it('is still a reopen after another book failed or asked for its encoding', async () => {
    const { opening } = await openedThenLeft();
    rust.openBook.mockRejectedValueOnce(new Error('disk exploded'));
    await opening.open(B);
    rust.openBook.mockResolvedValueOnce({ status: 'needsEncoding', encoding: report('GBK') });
    await opening.open(C);
    rust.openBook.mockClear();

    // Neither replaced what Rust holds.
    expect(firstLine(await opening.open(A))).toBe('fp-a/UTF-8');
    expect(rust.openBook).not.toHaveBeenCalled();
  });
});

describe('a file that is no longer the one last shown', () => {
  it.each([
    ['a later modified time', { ...A, modifiedMs: 8 }, '/lib'],
    ['another size', { ...A, sizeBytes: 101 }, '/lib'],
    ['the same name in another folder', A, '/other'],
  ])('%s is decoded, not reopened', async (_name, listed, listedFolder) => {
    const { opening } = setup();
    expect(firstLine(await opening.open(A))).toBe('fp-a/UTF-8');
    opening.leave();
    folder = listedFolder;
    disk.set(`${folder}/a.txt`, 'new text');

    expect(firstLine(await opening.open(listed))).toBe('new text/UTF-8');
    expect(rust.openBook).toHaveBeenLastCalledWith('a.txt', listedFolder, null);

    // The new file is now the one last shown.
    opening.leave();
    expect(firstLine(await opening.open({ ...listed }))).toBe('new text/UTF-8');
    expect(rust.openBook).toHaveBeenCalledTimes(2);
  });

  it('has its encoding detected, whatever was chosen for the old one', async () => {
    const { opening } = setup();
    await opening.open(A, 'Big5');
    opening.leave();

    expect(firstLine(await opening.open({ ...A, modifiedMs: 8 }))).toBe('fp-a/UTF-8');
  });

  it('replaces the opening in progress, though it has the same name', async () => {
    const { opening } = setup();
    holdDecodes = true;
    const old = opening.open(A);
    await tick();
    const changed = opening.open({ ...A, modifiedMs: 8 });
    disk.set('/lib/a.txt', 'new text');
    holdDecodes = false;
    held.get('a.txt:null')!();

    expect((await old).kind).toBe('superseded');
    expect(firstLine(await changed)).toBe('new text/UTF-8');
    expect(rust.openBook).toHaveBeenCalledTimes(2);
  });
});

describe("the reader's latest action wins", () => {
  it('leaving during the decode: nothing is shown, recorded or announced', async () => {
    const { opening, announceOpenBook } = setup();
    holdDecodes = true;
    const outcome = opening.open(A);
    await tick();

    opening.leave();
    held.get('a.txt:null')!();

    expect((await outcome).kind).toBe('superseded');
    expect(backend.recordBookOpened).not.toHaveBeenCalled();
    expect(announceOpenBook).not.toHaveBeenCalled();
    expect(steps.saveAppConfig).toHaveBeenLastCalledWith({ reader: { resumeOnLaunch: false } });
  });

  it('a failure after leaving is not reported, and does not let go twice', async () => {
    const { opening, announceClosedBook } = setup();
    const decode = deferred<void>();
    rust.openBook.mockImplementationOnce(async () => {
      await decode.promise;
      throw new Error('disk exploded');
    });
    const outcome = opening.open(A);
    await tick();
    opening.leave();
    decode.resolve();

    expect((await outcome).kind).toBe('superseded');
    expect(announceClosedBook).toHaveBeenCalledTimes(1);
  });

  it.each(['the record write', 'the fetch', 'the yield'])(
    'a full open is dropped when left during %s',
    async (step) => {
      const { opening } = setup();
      const gate = deferred<void>();
      const entered = deferred<void>();
      const hold = async () => {
        entered.resolve();
        await gate.promise;
      };
      if (step === 'the record write') {
        backend.recordBookOpened.mockImplementationOnce(async () => {
          await hold();
          return makeBookRecord();
        });
      } else if (step === 'the fetch') {
        rust.readBookLines.mockImplementationOnce(async (_fp: string, start: number) => {
          await hold();
          return { start, lines: [], lineCount: LINE_COUNT };
        });
      } else {
        steps.yieldFrame.mockImplementationOnce(hold);
      }

      const outcome = opening.open(A);
      await entered.promise;
      opening.leave();
      const closedAt = events.length;
      gate.resolve();

      expect((await outcome).kind).toBe('superseded');
      // Leaving is the last word: no announce, yield or index follows it.
      expect(events.slice(closedAt)).toEqual([]);
      expect(rust.indexOpenBook).not.toHaveBeenCalled();
    }
  );

  it.each(['the record read', 'the fetch', 'the first yield', 'the second yield'])(
    'a reopen is dropped when left during %s',
    async (step) => {
      const { opening } = setup();
      await opening.open(A);
      opening.leave();
      const gate = deferred<void>();
      const entered = deferred<void>();
      const hold = async () => {
        entered.resolve();
        await gate.promise;
      };
      if (step === 'the record read') {
        backend.readSettledRecords.mockImplementationOnce(async () => {
          await hold();
          return records;
        });
      } else if (step === 'the fetch') {
        rust.readBookLines.mockImplementationOnce(async (_fp: string, start: number) => {
          await hold();
          return { start, lines: [], lineCount: LINE_COUNT };
        });
      } else {
        if (step === 'the second yield') steps.yieldFrame.mockImplementationOnce(async () => {});
        steps.yieldFrame.mockImplementationOnce(hold);
      }

      const outcome = opening.open(A);
      await entered.promise;
      opening.leave();
      const closedAt = events.length;
      gate.resolve();

      expect((await outcome).kind).toBe('superseded');
      expect(events.slice(closedAt)).toEqual([]);
      expect(steps.saveAppConfig).toHaveBeenLastCalledWith({ reader: { resumeOnLaunch: false } });
    }
  );

  it('a second click on the opening in progress is ignored; another encoding replaces it', async () => {
    const { opening } = setup();
    holdDecodes = true;
    const big5 = opening.open(A, 'Big5');
    await tick();

    expect((await opening.open(A, 'Big5')).kind).toBe('superseded');
    const gbk = opening.open(A, 'GBK');
    held.get('a.txt:Big5')!();
    expect((await big5).kind).toBe('superseded');
    await tick();
    held.get('a.txt:GBK')!();

    expect(firstLine(await gbk)).toBe('fp-a/GBK');
    expect(rust.openBook).toHaveBeenCalledTimes(2);
  });

  it('the book just left can be clicked again while its first decode still runs', async () => {
    const { opening } = setup();
    holdDecodes = true;
    const first = opening.open(A);
    await tick();
    opening.leave();

    const second = opening.open(A);
    holdDecodes = false;
    held.get('a.txt:null')!();

    expect((await first).kind).toBe('superseded');
    expect(firstLine(await second)).toBe('fp-a/UTF-8');
  });

  it('the launch resume opens a book, but gives way to anything already done', async () => {
    const untouched = setup();
    expect((await untouched.opening.resume(A)).kind).toBe('opened');

    const { opening } = setup();
    holdDecodes = true;
    const clicked = opening.open(B);
    await tick();
    expect((await opening.resume(A)).kind).toBe('superseded');
    held.get('b.txt:null')!();
    expect((await clicked).kind).toBe('opened');
  });
});

describe('what Rust holds', () => {
  /** A is shown, then B's decode is dropped partway and finishes anyway. */
  async function abandonSwitch(drop: 'leave' | 'cancel', book = B, encoding?: string) {
    const context = setup();
    await context.opening.open(A);
    holdDecodes = true;
    const dropped = context.opening.open(book, encoding);
    await tick();
    context.opening[drop]();
    holdDecodes = false;
    held.get(decodeKey(book.fileName, encoding ?? null))!();
    return { ...context, dropped };
  }

  it('after a switch was dropped, the book shown before is decoded again', async () => {
    const { opening } = await abandonSwitch('leave');

    expect(firstLine(await opening.open(A))).toBe('fp-a/UTF-8');
    expect(rust.openBook.mock.calls.map(([fileName]) => fileName)).toEqual([
      'a.txt',
      'b.txt',
      'a.txt',
    ]);
  });

  it('an encoding backed out of is neither shown nor recorded', async () => {
    const { opening } = await abandonSwitch('leave', A, 'Big5');

    // The same fingerprint, so only the encoding tells the two texts apart.
    expect(firstLine(await opening.open(A))).toBe('fp-a/UTF-8');
    expect(rust.openBook).toHaveBeenLastCalledWith('a.txt', '/lib', null);
    expect(
      backend.recordBookOpened.mock.calls.map(([, observed]) => observed.encodingLabel)
    ).toEqual(['UTF-8', 'UTF-8']);
  });

  it('a book opened by a chosen encoding is decoded again with that encoding', async () => {
    const { opening } = setup();
    await opening.open(A, 'Big5');
    holdDecodes = true;
    void opening.open(B);
    await tick();
    opening.leave();
    holdDecodes = false;
    held.get('b.txt:null')!();

    expect(firstLine(await opening.open(A))).toBe('fp-a/Big5');
  });

  it('decodes run one at a time, so the last book clicked is the one held', async () => {
    const { opening } = setup();
    holdDecodes = true;
    const first = opening.open(A);
    await tick();
    const skipped = opening.open(B);
    const last = opening.open(C);
    await tick();
    expect(rust.openBook).toHaveBeenCalledTimes(1);

    held.get('a.txt:null')!();
    await tick();
    held.get('c.txt:null')!();

    expect((await first).kind).toBe('superseded');
    expect((await skipped).kind).toBe('superseded');
    expect(firstLine(await last)).toBe('fp-c/UTF-8');
    // B was replaced while it waited its turn, so it was never decoded.
    expect(rust.openBook.mock.calls.map(([fileName]) => fileName)).toEqual(['a.txt', 'c.txt']);
  });

  it('a failed decode does not block the next', async () => {
    const { opening } = setup();
    const decode = deferred<void>();
    rust.openBook.mockImplementationOnce(async () => {
      await decode.promise;
      throw new Error('disk exploded');
    });
    void opening.open(A);
    await tick();
    const next = opening.open(B);
    decode.resolve();

    expect(firstLine(await next)).toBe('fp-b/UTF-8');
  });

  it('an Omissions reload decodes again only when a dropped switch replaced the book', async () => {
    const plain = setup();
    await plain.opening.open(A);
    events.length = 0;
    records['fp-a'] = { ...records['fp-a']!, omissions: ['@x'] };
    const reloaded = sessionOf(await plain.opening.reload(['@x']));
    expect(reloaded.record.omissions).toEqual(['@x']);
    // Nothing decoded or announced.
    expect(events).toEqual(['fetch', 'fetch']);
    expect(rust.openBook).toHaveBeenCalledTimes(1);

    const { opening } = setup();
    await opening.open(A);
    holdDecodes = true;
    const dropped = opening.open(B);
    await tick();
    const reload = opening.reload(['@x']);
    holdDecodes = false;
    held.get('b.txt:null')!();
    expect(firstLine(await reload)).toBe('fp-a/UTF-8');
    expect((await dropped).kind).toBe('superseded');
  });

  it('an Omissions reload whose record cannot be read keeps the saved list', async () => {
    const { opening } = setup();
    await opening.open(A);
    backend.readSettledRecords.mockRejectedValue(new Error('unreadable'));

    expect(sessionOf(await opening.reload(['@x'])).record.omissions).toEqual(['@x']);
  });

  it('an Omissions reload left while it waits its turn decodes nothing', async () => {
    const { opening } = setup();
    await opening.open(A);
    holdDecodes = true;
    void opening.open(B);
    await tick();
    const reload = opening.reload(['@x']);
    opening.leave();
    held.get('b.txt:null')!();

    expect((await reload).kind).toBe('superseded');
    expect(rust.openBook.mock.calls.map(([fileName]) => fileName)).toEqual(['a.txt', 'b.txt']);
  });

  it('an Omissions reload left during its record read fetches nothing', async () => {
    const { opening } = setup();
    await opening.open(A);
    const read = deferred<void>();
    backend.readSettledRecords.mockImplementationOnce(async () => {
      await read.promise;
      return records;
    });
    const reload = opening.reload(['@x']);
    await tick();
    opening.leave();
    events.length = 0;
    read.resolve();

    expect((await reload).kind).toBe('superseded');
    expect(events).toEqual([]);
  });

  it('an Omissions reload is dropped when left during its fetch', async () => {
    const { opening } = setup();
    await opening.open(A);
    const pages = deferred<void>();
    rust.readBookLines.mockImplementation(async (_fp: string, start: number) => {
      await pages.promise;
      return { start, lines: [], lineCount: LINE_COUNT };
    });
    const reload = opening.reload(['@x']);
    await tick();
    opening.leave();
    pages.resolve();

    expect((await reload).kind).toBe('superseded');
  });
});

describe('the binding, when a switch is cancelled', () => {
  /** A is shown and B's opening has announced B, but not finished. */
  async function cancelAfterAnnounce() {
    const context = setup();
    await context.opening.open(A);
    const frame = deferred<void>();
    steps.yieldFrame.mockImplementationOnce(() => frame.promise);
    const dropped = context.opening.open(B);
    await vi.waitFor(() => expect(events).toContain('announce:fp-b'));
    await tick();
    events.length = 0;
    return { ...context, finish: frame.resolve, dropped };
  }

  it('the shown book takes the binding back, with its answers as they are now', async () => {
    const { opening, announceOpenBook, finish, dropped } = await cancelAfterAnnounce();
    records['fp-a'] = { ...records['fp-a']!, binding: { fictionDictionary: 'properNouns-f_A' } };

    opening.cancel();
    finish();
    await tick();

    expect((await dropped).kind).toBe('superseded');
    expect(events).toEqual(['announce:fp-a']);
    expect(announceOpenBook).toHaveBeenLastCalledWith(
      expect.objectContaining({ fingerprint: 'fp-a' }),
      { fictionDictionary: 'properNouns-f_A' },
      null
    );
  });

  it('not once the reader has left too', async () => {
    const { opening, finish } = await cancelAfterAnnounce();

    opening.cancel();
    opening.leave();
    finish();
    await tick();

    expect(events).toEqual(['closed']);
  });

  it('a reload takes it back as well', async () => {
    const { opening, finish } = await cancelAfterAnnounce();

    const reload = opening.reload(['@x']);
    finish();
    await reload;

    expect(events).toContain('announce:fp-a');
  });

  it('a switch that had not announced leaves the binding alone', async () => {
    const { opening, announceOpenBook } = setup();
    await opening.open(A);
    holdDecodes = true;
    void opening.open(B);
    await tick();
    opening.cancel();
    held.get('b.txt:null')!();
    await tick();

    expect(announceOpenBook).toHaveBeenCalledTimes(1);
  });
});
