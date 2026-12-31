/**
 * Tests for the sequencing `BookBindingStore` owns.
 *
 * `BindingActivation.ts` decides *what* the active dictionary list should be; this file
 * covers *when* that list is written — the part with no pure function to point at. It runs the store directly, with no React: each rule below
 * fails silently rather than loudly when it breaks, and none of it is DOM behavior.
 * `BookBindingContext.test.tsx` covers only the provider's wiring.
 */

import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  createBookBindingStore,
  type BookBindingSnapshot,
  type BookBindingStore,
} from '../BookBindingStore';
import { createDictionary } from '../../utils/dictionary/DictionaryPairs';
import { dictionaryInUse, type BookAnswers } from '../../utils/reader/records/BindingActivation';
import { quickAddTarget } from '../../utils/dictionary/QuickAddTarget';
import {
  callRustConfigWrite,
  invalidateAppConfig,
  loadAppConfig,
  saveAppConfig,
} from '../../utils/appConfig';
import { installFakeConfigDisk } from '../../test/fakeConfigDisk';
import { renamesOf } from '../../utils/dictionary/DictionaryIdClassifier';
import type { DictionaryRename } from '../../utils/dictionary/DictionaryIdClassifier';
import type { CarryResult } from '../../utils/dictionary/DictionaryIdCarry';

const waitFor = vi.waitFor;

/** Lets everything the store has queued run to completion, as React's `act` does for the
 * provider: the fakes resolve in microtasks, so one macrotask turn drains them. */
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

// The real `appConfig` over a fake `config.json`: its lock, its diff and its no-op saves are
// what these tests are about. `config` is a view of the fake disk, and setting a field plays a
// Rust-side write — the cache is dropped, as `callRustConfigWrite` does for the real ones.
let disk: ReturnType<typeof installFakeConfigDisk>;
function diskField<T>(key: string) {
  return {
    get: () => disk.disk.raw[key] as T,
    set: (value: T) => {
      disk.disk.raw[key] = value;
      invalidateAppConfig();
    },
  };
}
const config = {
  engine: Object.defineProperty({} as { activeProperNouns: string[] }, 'activeProperNouns', {
    ...diskField<string[]>('activeProperNouns'),
    enumerable: true,
  }),
  ui: Object.defineProperty(
    {} as { defaultQuickAddDictionary: string | null },
    'defaultQuickAddDictionary',
    { ...diskField<string | null>('defaultQuickAddDictionary'), enumerable: true }
  ),
};

const {
  readBookAnswers,
  setBookBinding,
  setBookDictionarySet,
  carryDictionaryId,
  addToDictionarySets,
} = vi.hoisted(() => ({
  // `null`, no record: an open applies the answers it was announced with.
  readBookAnswers: vi.fn(),
  setBookBinding: vi.fn().mockResolvedValue(undefined),
  setBookDictionarySet: vi.fn().mockResolvedValue(undefined),
  // What each saved holder does with the new id is `DictionaryIdCarry.test.ts`'s.
  carryDictionaryId: vi.fn(),
  addToDictionarySets: vi.fn().mockResolvedValue(undefined),
}));
const CARRIED = { bookRecords: null, marks: null, presets: null };
const listProperNounsDictionaryIds = vi.fn();

const loadDictionary = vi.fn();
/** What the Dictionary Store does in a rename's turn once the files have moved. */
const publishRename = vi.fn();
/** The Dictionary Store's `rename`, faked down to its order: the files move, then memory. */
async function renameDictionaryFiles(oldId: string, newId: string) {
  const moved = await callRustConfigWrite<{ success: boolean; error?: string }>(() =>
    renameProperNounsDictionary(oldId, newId)
  );
  if (!moved.success) return { success: false, error: moved.error };
  await publishRename(renamesOf(oldId, newId));
  return { success: true };
}
/** The Dictionary Store's `onRename` listeners. The fake `publishRename` calls them as the real
 * store does, in the turn that drops the old ids. */
const renameListeners = new Set<(renames: readonly DictionaryRename[]) => void>();
function emitRenames(renames: readonly DictionaryRename[]): void {
  for (const listener of renameListeners) listener(renames);
}

const createFictionDictionaryPair = vi.fn();
const createProperNounsDictionary = vi.fn();
const renameProperNounsDictionary = vi.fn();

const BOOK = { fingerprint: 'fp1', fileName: 'Tạp đồ 卡徒.txt', title: 'Tạp đồ 卡徒' };
/** A saved dictionary set holding the generic dictionary config starts with, so a test about
 * something else reads with the list it would have read with before sets existed. */
const AICAP_SET = {
  activeProperNouns: ['properNouns', 'properNouns-_AiCap'],
  defaultQuickAddDictionary: null,
};

let current: BookBindingStore;
function setup(): BookBindingStore {
  const pairOps = { loadDictionary };
  current = createBookBindingStore({
    listDictionaryIds: listProperNounsDictionaryIds,
    readBookAnswers,
    setBookBinding,
    setBookDictionarySet,
    carryDictionaryId,
    addToDictionarySets,
    createDictionaryFiles: (dictionaryId) => createDictionary(dictionaryId, pairOps),
    renameDictionary: renameDictionaryFiles,
    // A wrapper per call, so a second subscription counts as one even with the same listener.
    onRename: (listener) => {
      const subscription = (renames: readonly DictionaryRename[]) => listener(renames);
      renameListeners.add(subscription);
      return () => renameListeners.delete(subscription);
    },
  });
  current.attach();
  return current;
}
const snap = () => current.getSnapshot();
const inUse = () => dictionaryInUse(snap().binding, snap().missingFictionDictionary);

/** The `activeProperNouns` of the most recent save of `config.json`. */
function lastSavedActive(): string[] | undefined {
  const calls = disk.saveConfiguration.mock.calls;
  return calls.length === 0
    ? undefined
    : (calls[calls.length - 1][0] as { activeProperNouns?: string[] }).activeProperNouns;
}

/** Holds the next save of `config.json` until `release()`. */
function deferredSave() {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const original = disk.saveConfiguration.getMockImplementation()!;
  disk.saveConfiguration.mockImplementationOnce(async (raw) => {
    await gate;
    return original(raw);
  });
  return { release };
}

// Each test's store gives up its book, so it stops saving into it on the next test's writes.
afterEach(() => {
  current?.announceClosedBook();
  current?.detach();
});

beforeEach(() => {
  vi.clearAllMocks();
  loadDictionary.mockResolvedValue(undefined);
  renameListeners.clear();
  publishRename.mockImplementation(async (renames: readonly DictionaryRename[]) =>
    emitRenames(renames)
  );
  readBookAnswers.mockResolvedValue(null);
  setBookBinding.mockResolvedValue(undefined);
  setBookDictionarySet.mockResolvedValue(undefined);
  carryDictionaryId.mockResolvedValue(CARRIED);
  addToDictionarySets.mockResolvedValue(undefined);
  listProperNounsDictionaryIds.mockResolvedValue([
    'properNouns',
    'properNouns-_AiCap',
    'properNouns-f_TapDo',
    'properNouns-f_TruTien',
  ]);
  createFictionDictionaryPair.mockResolvedValue({ success: true });
  createProperNounsDictionary.mockResolvedValue({ success: true });
  renameProperNounsDictionary.mockResolvedValue({ success: true });
  (window as unknown as { electronAPI: unknown }).electronAPI = {
    createFictionDictionaryPair,
    createProperNounsDictionary,
    renameProperNounsDictionary,
  };
  disk = installFakeConfigDisk({
    activeProperNouns: ['properNouns', 'properNouns-_AiCap'],
    defaultQuickAddDictionary: null,
  });
});

describe('opening a book', () => {
  test('an unanswered book reads with the general dictionaries only, and persists nothing', async () => {
    config.engine.activeProperNouns = ['properNouns', 'properNouns-f_TruTien'];
    const store = setup();

    store.announceOpenBook(BOOK, null, null);
    await settle();

    // The previous book's fiction dictionary is dropped — leaving it active is the silent
    // wrong-dictionary failure — but no answer is written, so the offer still stands.
    await waitFor(() => expect(lastSavedActive()).toEqual(['properNouns']));
    expect(setBookBinding).not.toHaveBeenCalled();
    expect(snap().binding).toBeNull();
  });

  test('a bound book applies its own dictionary', async () => {
    config.engine.activeProperNouns = ['properNouns', 'properNouns-f_TruTien'];
    const store = setup();

    store.announceOpenBook(BOOK, { fictionDictionary: 'properNouns-f_TapDo' }, null);
    await settle();

    await waitFor(() => expect(lastSavedActive()).toEqual(['properNouns', 'properNouns-f_TapDo']));
    expect(inUse()).toBe('properNouns-f_TapDo');
  });

  test('reopening the book already applied writes nothing', async () => {
    config.engine.activeProperNouns = ['properNouns', 'properNouns-f_TapDo'];
    config.ui.defaultQuickAddDictionary = 'properNouns-f_TapDo';
    const store = setup();

    store.announceOpenBook(BOOK, { fictionDictionary: 'properNouns-f_TapDo' }, null);
    await settle();

    // A write here would rebuild the engine's index for a dictionary set that did not change.
    expect(disk.saveConfiguration).not.toHaveBeenCalled();
  });

  test('the binding becomes the default quick-add target', async () => {
    const store = setup();

    store.announceOpenBook(BOOK, { fictionDictionary: 'properNouns-f_TapDo' }, null);
    await settle();

    await waitFor(() =>
      expect(disk.saveConfiguration).toHaveBeenCalledWith(
        expect.objectContaining({ defaultQuickAddDictionary: 'properNouns-f_TapDo' })
      )
    );
  });
});

describe('a config write that lands while a book is being applied', () => {
  test('is kept: the answer is computed from the freshest config, not from an earlier read', async () => {
    await loadAppConfig(); // warm cache: the apply reads it at once, then queues its save
    const held = deferredSave();
    // A Configuration write, saving while the apply has already read. Its active list is the
    // book's set's to replace; the rest of what it saved stands.
    const toggle = saveAppConfig({
      engine: { activeProperNouns: ['properNouns', 'properNouns-_AiCap', 'properNouns-_New'] },
      session: { lastSelectedDictionary: 'phrases' },
    });
    await vi.waitFor(() => expect(disk.saveConfiguration).toHaveBeenCalledTimes(1));

    const store = setup();
    store.announceOpenBook(BOOK, { fictionDictionary: 'properNouns-f_TapDo' }, AICAP_SET);
    await settle(); // the apply has read config and is queued behind the held save
    held.release();
    await toggle;
    await settle();

    expect(disk.disk.raw.activeProperNouns).toEqual([
      'properNouns',
      'properNouns-_AiCap',
      'properNouns-f_TapDo',
    ]);
    expect(disk.disk.raw.lastSelectedDictionary).toBe('phrases');
  });
});

describe('closing a book', () => {
  test('gives up the book, unlocking Configuration, and writes nothing', async () => {
    const store = setup();
    store.announceOpenBook(BOOK, { fictionDictionary: 'properNouns-f_TapDo' }, null);
    await settle();
    await waitFor(() => expect(snap().isApplying).toBe(false));
    disk.saveConfiguration.mockClear();

    store.announceClosedBook();
    await settle();

    expect(snap().openBook).toBeNull();
    expect(snap().openBook).toBeNull();
    expect(snap().binding).toBeNull();
    expect(inUse()).toBeNull();
    expect(disk.saveConfiguration).not.toHaveBeenCalled();
    // The last book's dictionary stays active: closing is not an answer.
    expect(config.engine.activeProperNouns).toContain('properNouns-f_TapDo');
  });

  test('clears a missing dictionary and a failed apply once the queued apply has finished', async () => {
    listProperNounsDictionaryIds.mockResolvedValue(['properNouns']);
    const store = setup();
    store.announceOpenBook(BOOK, { fictionDictionary: 'properNouns-f_Gone' }, null);
    store.announceClosedBook();
    await settle();

    await waitFor(() => expect(snap().isApplying).toBe(false));
    expect(snap().missingFictionDictionary).toBeNull();
    expect(snap().applyError).toBeNull();
    expect(snap().openBook).toBeNull();
  });

  test('clears what the open book showed in the close itself', async () => {
    listProperNounsDictionaryIds.mockResolvedValue(['properNouns']);
    const store = setup();
    await store.announceOpenBook(BOOK, { fictionDictionary: 'properNouns-f_Gone' }, null);
    expect(snap().missingFictionDictionary).toBe('properNouns-f_Gone');

    store.announceClosedBook();

    expect(snap().missingFictionDictionary).toBeNull();
  });

  test('a book announced right after a close keeps its own state', async () => {
    listProperNounsDictionaryIds.mockResolvedValue(['properNouns']);
    const store = setup();
    store.announceClosedBook();
    store.announceOpenBook(BOOK, { fictionDictionary: 'properNouns-f_Gone' }, null);
    await settle();

    await waitFor(() => expect(snap().missingFictionDictionary).toBe('properNouns-f_Gone'));
    expect(snap().openBook).not.toBeNull();
  });
});

describe('a result that lands after its book was left', () => {
  const OTHER = { fingerprint: 'fp2', fileName: 'Tru Tiên 诛仙.txt', title: 'Tru Tiên 诛仙' };
  const TRU_TIEN = { fictionDictionary: 'properNouns-f_TruTien' };
  const NEW = { fictionDictionary: 'properNouns-f_Moi' };

  /** Holds the next call of `mock` until `release()`, then answers `value`. */
  function held<T>(mock: ReturnType<typeof vi.fn>, value: T) {
    let release!: () => void;
    mock.mockImplementationOnce(
      () =>
        new Promise<T>((resolve) => {
          release = () => resolve(value);
        })
    );
    return { release: () => release() };
  }

  /** Every snapshot published from now on, as `pick` reads it. */
  function published<T>(store: BookBindingStore, pick: (snapshot: BookBindingSnapshot) => T): T[] {
    const seen: T[] = [];
    store.subscribe(() => seen.push(pick(store.getSnapshot())));
    return seen;
  }

  /** BOOK open and unanswered, its "create and bind" held while Rust makes the files. */
  async function creating(files: { success: boolean; error?: string } = { success: true }) {
    const store = setup();
    await store.announceOpenBook(BOOK, null, null);
    const pair = held(createFictionDictionaryPair, files);
    const answered = store.createAndBind('Moi');
    await settle();
    disk.saveConfiguration.mockClear();
    return { store, answered, release: pair.release };
  }

  test('another book open: the answer is saved into its own book and changes nothing else', async () => {
    const { store, answered, release } = await creating();
    const opened = store.announceOpenBook(OTHER, TRU_TIEN, null);
    const bindings = published(store, (snapshot) => snapshot.binding);
    release();

    expect(await answered).toBe(false); // or the provider closes the other book's dialog
    await opened;

    expect(setBookBinding.mock.calls).toEqual([['fp1', NEW]]);
    expect(bindings.every((binding) => binding === TRU_TIEN)).toBe(true);
    expect(inUse()).toBe('properNouns-f_TruTien');
    // One write, the open book's: the left book's answer is not applied on the way.
    expect(disk.saveConfiguration).toHaveBeenCalledTimes(1);
    expect(lastSavedActive()).toEqual(['properNouns', 'properNouns-f_TruTien']);
  });

  test('the shelf: the answer is saved, and closing still writes no config', async () => {
    const { store, answered, release } = await creating();
    store.announceClosedBook();
    expect(snap().isApplying).toBe(false);
    release();

    expect(await answered).toBe(false);

    expect(setBookBinding.mock.calls).toEqual([['fp1', NEW]]);
    expect(snap().binding).toBeNull();
    expect(disk.saveConfiguration).not.toHaveBeenCalled();
  });

  test('the same book reopened: the answer replaces the older record it was announced with', async () => {
    const { store, answered, release } = await creating();
    setBookBinding.mockImplementationOnce(async (_fingerprint, binding) => {
      readBookAnswers.mockResolvedValue({ binding, dictionarySet: null });
    });
    listProperNounsDictionaryIds.mockResolvedValue(['properNouns', 'properNouns-f_Moi']);
    store.announceClosedBook();
    const reopened = store.announceOpenBook(BOOK, null, null);
    release();
    expect(await answered).toBe(false);
    await reopened;

    expect(inUse()).toBe('properNouns-f_Moi');
    expect(config.engine.activeProperNouns).toEqual(['properNouns', 'properNouns-f_Moi']);
  });

  test('a failure shows nothing on a later opening of the same book', async () => {
    const { store, answered, release } = await creating({ success: false, error: 'exists' });
    store.announceClosedBook();
    const reopened = store.announceOpenBook(BOOK, null, null);
    const errors = published(store, (snapshot) => snapshot.error);
    release();

    expect(await answered).toBe(false);
    await reopened;

    expect(errors.filter((error) => error !== null)).toEqual([]);
  });

  test('a failure shows nothing on the book open now', async () => {
    const { store, answered, release } = await creating({ success: false, error: 'exists' });
    const opened = store.announceOpenBook(OTHER, TRU_TIEN, null);
    const errors = published(store, (snapshot) => snapshot.error);
    release();

    expect(await answered).toBe(false);
    await opened;

    expect(setBookBinding).not.toHaveBeenCalled();
    expect(errors.filter((error) => error !== null)).toEqual([]);
  });

  test.each([
    ['bind', (store: BookBindingStore) => store.bind('properNouns-f_TapDo'), 'properNouns-f_TapDo'],
    ['createAndBind', (store: BookBindingStore) => store.createAndBind('Moi'), 'properNouns-f_Moi'],
  ])(
    'a queued %s goes to the book it was given for, not the one open at its turn',
    async (_name, answer, dictionaryId) => {
      const store = setup();
      const listing = held(listProperNounsDictionaryIds, ['properNouns']);
      void store.announceOpenBook(BOOK, null, null);
      const answered = answer(store);
      await settle();
      const opened = store.announceOpenBook(OTHER, TRU_TIEN, null);
      listing.release();
      await answered;
      await opened;

      expect(setBookBinding.mock.calls).toEqual([['fp1', { fictionDictionary: dictionaryId }]]);
      expect(snap().binding).toEqual(TRU_TIEN);
    }
  );

  test('an open left during its existence check applies nothing and names nothing missing', async () => {
    const store = setup();
    const listing = held(listProperNounsDictionaryIds, ['properNouns']);
    const left = store.announceOpenBook(
      BOOK,
      { fictionDictionary: 'properNouns-f_Gone' },
      AICAP_SET
    );
    await settle();
    const opened = store.announceOpenBook(OTHER, TRU_TIEN, null);
    const missing = published(store, (snapshot) => snapshot.missingFictionDictionary);
    listing.release();
    await left;
    await opened;

    expect(missing.filter((dictionaryId) => dictionaryId !== null)).toEqual([]);
    expect(config.engine.activeProperNouns).toEqual(['properNouns', 'properNouns-f_TruTien']);
  });

  test('an open left before its turn applies nothing', async () => {
    const { store, answered, release } = await creating();
    const left = store.announceOpenBook(OTHER, TRU_TIEN, null);
    store.announceClosedBook();
    listProperNounsDictionaryIds.mockClear();
    release();
    await answered;
    await left;

    expect(listProperNounsDictionaryIds).not.toHaveBeenCalled();
    expect(disk.saveConfiguration).not.toHaveBeenCalled();
  });

  test("a failed apply's message does not follow the reader to the next book", async () => {
    const store = setup();
    disk.saveConfiguration.mockRejectedValueOnce(new Error('boom'));
    await store.announceOpenBook(BOOK, { fictionDictionary: 'properNouns-f_TapDo' }, null);
    expect(snap().applyError).toBe('boom');

    const opened = store.announceOpenBook(OTHER, TRU_TIEN, null);

    expect(snap()).toMatchObject({ error: null, applyError: null });
    await opened;
  });
});

describe('a record rewritten between the announce and its apply', () => {
  const GENERIC = 'properNouns-_AiCap';
  const FICTION = 'properNouns-f_TapDo';
  const LATER = 'properNouns-_Later';

  /** The operation's record write, held until the book is announced with the older answers;
   * from then on the record reads `answers`. */
  function heldWrite(mock: ReturnType<typeof vi.fn>, answers: BookAnswers, result?: unknown) {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    mock.mockImplementationOnce(async () => {
      await gate;
      readBookAnswers.mockResolvedValue(answers);
      return result;
    });
    return { release };
  }

  /** A change the reader makes once the book is open, and the set it saves into the record. */
  async function setSavedByNextChange(): Promise<string[]> {
    await saveAppConfig({
      engine: { activeProperNouns: [...config.engine.activeProperNouns, LATER] },
    });
    await settle();
    return setBookDictionarySet.mock.lastCall![1].activeProperNouns;
  }

  test.each([
    {
      name: 'a rename of a generic dictionary',
      run: (store: BookBindingStore) => store.renameDictionary(GENERIC, 'properNouns-_New'),
      writer: carryDictionaryId,
      result: CARRIED,
      binding: null,
      after: { binding: null, set: ['properNouns', 'properNouns-_New'] },
      applied: ['properNouns', 'properNouns-_New'],
    },
    {
      name: "a rename of the book's fiction dictionary",
      run: (store: BookBindingStore) => store.renameDictionary(FICTION, 'properNouns-f_Moi'),
      writer: carryDictionaryId,
      result: CARRIED,
      binding: { fictionDictionary: FICTION },
      after: {
        binding: { fictionDictionary: 'properNouns-f_Moi' },
        set: ['properNouns', GENERIC],
      },
      applied: ['properNouns', GENERIC, 'properNouns-f_Moi'],
    },
    {
      name: "a promotion of the book's fiction dictionary",
      run: (store: BookBindingStore) => store.moveDictionaryTier(FICTION),
      writer: carryDictionaryId,
      result: CARRIED,
      binding: { fictionDictionary: FICTION },
      after: {
        binding: { fictionDictionary: null },
        set: ['properNouns', GENERIC, 'properNouns-_TapDo'],
      },
      applied: ['properNouns', GENERIC, 'properNouns-_TapDo'],
    },
    {
      name: 'a move\'s "keep them"',
      run: (store: BookBindingStore) => store.keepReading('properNouns-_Topic', ['fp1']),
      writer: addToDictionarySets,
      result: undefined,
      binding: null,
      after: { binding: null, set: ['properNouns', GENERIC, 'properNouns-_Topic'] },
      applied: ['properNouns', GENERIC, 'properNouns-_Topic'],
    },
  ])(
    '$name is what the open applies, and the next change does not save it away',
    async ({ run, writer, result, binding, after, applied }) => {
      listProperNounsDictionaryIds.mockResolvedValue([
        ...after.set,
        'properNouns-f_Moi',
        'properNouns-_Later',
      ]);
      const store = setup();
      const write = heldWrite(
        writer,
        {
          binding: after.binding,
          dictionarySet: { activeProperNouns: after.set, defaultQuickAddDictionary: null },
        },
        result
      );
      const ran = run(store);
      await settle();
      const opened = store.announceOpenBook(BOOK, binding, AICAP_SET);
      write.release();
      await ran;
      await opened;

      expect(config.engine.activeProperNouns).toEqual(applied);
      expect(snap().binding).toEqual(after.binding);
      expect(snap().missingFictionDictionary).toBeNull();
      expect(await setSavedByNextChange()).toEqual([...after.set, LATER]);
    }
  );

  test('a record that cannot be read leaves the answers the book opened with', async () => {
    readBookAnswers.mockRejectedValueOnce(new Error('unreadable'));
    const store = setup();

    await store.announceOpenBook(BOOK, { fictionDictionary: FICTION }, AICAP_SET);

    expect(config.engine.activeProperNouns).toEqual(['properNouns', GENERIC, FICTION]);
    expect(snap()).toMatchObject({ error: null, applyError: null });
  });
});

describe('a bound dictionary that no longer exists', () => {
  test('reads with no fiction dictionary, names the missing one, and keeps the answer', async () => {
    config.engine.activeProperNouns = ['properNouns', 'properNouns-f_TruTien'];
    const store = setup();

    store.announceOpenBook(BOOK, { fictionDictionary: 'properNouns-f_Gone' }, null);
    await settle();

    // Writing the missing name into activeProperNouns would load the book with no fiction
    // dictionary and no word of why; so would keeping the previous book's.
    await waitFor(() => expect(lastSavedActive()).toEqual(['properNouns']));
    expect(snap().missingFictionDictionary).toBe('properNouns-f_Gone');
    expect(inUse()).toBeNull();
    // The record is the reader's answer; nothing but the reader rewrites it.
    expect(snap().binding).toEqual({ fictionDictionary: 'properNouns-f_Gone' });
    expect(setBookBinding).not.toHaveBeenCalled();
  });

  test('is checked against disk, not a fiction list that has not loaded yet', async () => {
    const store = setup();

    store.announceOpenBook(BOOK, { fictionDictionary: 'properNouns-f_TapDo' }, null);
    await settle();

    await waitFor(() => expect(lastSavedActive()).toContain('properNouns-f_TapDo'));
    expect(snap().missingFictionDictionary).toBeNull();
  });

  test('a failed listing applies the binding as recorded rather than blocking the open', async () => {
    const store = setup();
    listProperNounsDictionaryIds.mockRejectedValueOnce(new Error('io'));

    store.announceOpenBook(BOOK, { fictionDictionary: 'properNouns-f_TapDo' }, null);
    await settle();

    await waitFor(() => expect(lastSavedActive()).toContain('properNouns-f_TapDo'));
    expect(snap().missingFictionDictionary).toBeNull();
  });

  test('binding another dictionary clears it', async () => {
    const store = setup();
    store.announceOpenBook(BOOK, { fictionDictionary: 'properNouns-f_Gone' }, null);
    await settle();
    await waitFor(() => expect(snap().missingFictionDictionary).toBe('properNouns-f_Gone'));

    await store.bind('properNouns-f_TruTien');

    expect(snap().missingFictionDictionary).toBeNull();
    expect(inUse()).toBe('properNouns-f_TruTien');
  });
});

/** Holds the next carry into the saved files until `release()`, then resolves to `result`. */
function heldCarry(result: CarryResult = CARRIED) {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  carryDictionaryId.mockImplementationOnce(async () => {
    await gate;
    return result;
  });
  return { release };
}

/** The open book's binding as the Dictionary Store's subscribers see it when the next rename
 * publishes: `seen` fills as it does. */
function bindingAtPublish(): { seen: unknown[] } {
  const seen: unknown[] = [];
  publishRename.mockImplementationOnce(async (renames: readonly DictionaryRename[]) => {
    emitRenames(renames);
    seen.push(snap().binding);
  });
  return { seen };
}

describe('following renames', () => {
  test('attach subscribes once however often it is called, and detach stops it', async () => {
    const store = setup();
    store.attach();
    expect(renameListeners.size).toBe(1);
    store.announceOpenBook(BOOK, { fictionDictionary: 'properNouns-f_TapDo' }, null);
    await settle();
    await waitFor(() => expect(inUse()).toBe('properNouns-f_TapDo'));

    store.detach();
    expect(renameListeners.size).toBe(0);
    emitRenames([['properNouns-f_TapDo', 'properNouns-f_TapDoMoi']]);
    expect(inUse()).toBe('properNouns-f_TapDo');

    store.attach();
    emitRenames([['properNouns-f_TapDo', 'properNouns-f_TapDoMoi']]);
    expect(inUse()).toBe('properNouns-f_TapDoMoi');
  });

  test('a rename of another dictionary, or of the patterns half alone, leaves the binding as it is', async () => {
    const store = setup();
    store.announceOpenBook(BOOK, { fictionDictionary: 'properNouns-f_TapDo' }, null);
    await settle();
    await waitFor(() => expect(inUse()).toBe('properNouns-f_TapDo'));
    const binding = snap().binding;
    const published = vi.fn();
    const unsubscribe = store.subscribe(published);

    emitRenames([
      ['properNouns-f_TruTien', 'properNouns-f_TruTienMoi'],
      ['patterns-f_TapDo', 'patterns-f_TapDoMoi'],
    ]);
    unsubscribe();

    expect(snap().binding).toBe(binding);
    expect(published).not.toHaveBeenCalled();
  });
});

describe('renaming a dictionary', () => {
  test('the open book follows the rename in the turn that drops the old id, before the saved files are written', async () => {
    const store = setup();
    store.announceOpenBook(BOOK, { fictionDictionary: 'properNouns-f_TapDo' }, null);
    await settle();
    await waitFor(() => expect(inUse()).toBe('properNouns-f_TapDo'));
    const carry = heldCarry();
    const atPublish = bindingAtPublish();

    const renamed = store.renameDictionary('properNouns-f_TapDo', 'properNouns-f_TapDoMoi');
    await waitFor(() => expect(carryDictionaryId).toHaveBeenCalled());

    expect(atPublish.seen).toEqual([{ fictionDictionary: 'properNouns-f_TapDoMoi' }]);
    expect(inUse()).toBe('properNouns-f_TapDoMoi');
    carry.release();
    expect((await renamed).success).toBe(true);
    expect(inUse()).toBe('properNouns-f_TapDoMoi');
  });

  test('a failed records rewrite for a dictionary the open book is not bound to leaves it alone', async () => {
    carryDictionaryId.mockResolvedValueOnce({ ...CARRIED, bookRecords: 'books.json locked' });
    const store = setup();
    store.announceOpenBook(BOOK, { fictionDictionary: 'properNouns-f_TapDo' }, null);
    await settle();
    await waitFor(() => expect(inUse()).toBe('properNouns-f_TapDo'));

    await store.renameDictionary('properNouns-f_TruTien', 'properNouns-f_TruTienMoi');

    expect(snap().binding).toEqual({ fictionDictionary: 'properNouns-f_TapDo' });
    expect(snap().missingFictionDictionary).toBeNull();
  });

  test('a book left while its records rewrite fails is not shown missing', async () => {
    const carry = heldCarry({ ...CARRIED, bookRecords: 'books.json locked' });
    const store = setup();
    store.announceOpenBook(BOOK, { fictionDictionary: 'properNouns-f_TapDo' }, null);
    await settle();
    await waitFor(() => expect(inUse()).toBe('properNouns-f_TapDo'));

    const renamed = store.renameDictionary('properNouns-f_TapDo', 'properNouns-f_TapDoMoi');
    await waitFor(() => expect(carryDictionaryId).toHaveBeenCalled());
    store.announceClosedBook();
    carry.release();
    await renamed;

    expect(snap().binding).toBeNull();
    expect(snap().missingFictionDictionary).toBeNull();
  });

  test('carries the new name into the saved files and the open book, and writes no config itself', async () => {
    const store = setup();
    store.announceOpenBook(BOOK, { fictionDictionary: 'properNouns-f_TapDo' }, null);
    await settle();
    await waitFor(() => expect(inUse()).toBe('properNouns-f_TapDo'));

    disk.saveConfiguration.mockClear();

    let response: { success: boolean } | undefined;
    response = await store.renameDictionary('properNouns-f_TapDo', 'properNouns-f_TapDoMoi');

    expect(response?.success).toBe(true);
    expect(renameProperNounsDictionary).toHaveBeenCalledWith(
      'properNouns-f_TapDo',
      'properNouns-f_TapDoMoi'
    );
    expect(carryDictionaryId).toHaveBeenCalledWith('properNouns-f_TapDo', 'properNouns-f_TapDoMoi');
    expect(publishRename).toHaveBeenCalledWith([
      ['properNouns-f_TapDo', 'properNouns-f_TapDoMoi'],
      ['patterns-f_TapDo', 'patterns-f_TapDoMoi'],
    ]);
    expect(snap().binding).toEqual({ fictionDictionary: 'properNouns-f_TapDoMoi' });
    expect(inUse()).toBe('properNouns-f_TapDoMoi');
    // Rust already renamed the config's entry.
    expect(disk.saveConfiguration).not.toHaveBeenCalled();
  });

  test('a failed backend rename touches no records', async () => {
    renameProperNounsDictionary.mockResolvedValue({ success: false, error: 'already exists' });
    const store = setup();

    let response: { success: boolean; error?: string } | undefined;
    response = await store.renameDictionary('properNouns-f_TapDo', 'properNouns-f_TruTien');

    expect(response).toEqual({ success: false, error: 'already exists', filesMoved: false });
    expect(carryDictionaryId).not.toHaveBeenCalled();
    expect(publishRename).not.toHaveBeenCalled();
  });

  test('a failed marks rewrite is reported, and leaves the open book bound to the new name', async () => {
    carryDictionaryId.mockResolvedValueOnce({ ...CARRIED, marks: 'marks not carried' });
    const store = setup();
    store.announceOpenBook(BOOK, { fictionDictionary: 'properNouns-f_TapDo' }, null);
    await settle();

    const response = await store.renameDictionary('properNouns-f_TapDo', 'properNouns-f_TapDoMoi');

    expect(response).toEqual({
      success: false,
      filesMoved: true,
      error: 'Renamed, but marks not carried',
    });
    expect(snap().missingFictionDictionary).toBeNull();
    expect(inUse()).toBe('properNouns-f_TapDoMoi');
  });

  test('a failed records rewrite is reported, and the open book shows its binding missing', async () => {
    carryDictionaryId.mockResolvedValueOnce({ ...CARRIED, bookRecords: 'books.json locked' });
    const store = setup();
    store.announceOpenBook(BOOK, { fictionDictionary: 'properNouns-f_TapDo' }, null);
    await settle();
    await waitFor(() => expect(inUse()).toBe('properNouns-f_TapDo'));
    const atPublish = bindingAtPublish();

    let response: { success: boolean; error?: string } | undefined;
    response = await store.renameDictionary('properNouns-f_TapDo', 'properNouns-f_TapDoMoi');

    expect(response?.success).toBe(false);
    expect(response?.error).toContain('books.json locked');
    // Memory followed the rename; the record did not, so the binding is put back on what the
    // record names: a dictionary that no longer exists.
    expect(atPublish.seen).toEqual([{ fictionDictionary: 'properNouns-f_TapDoMoi' }]);
    expect(snap().binding).toEqual({ fictionDictionary: 'properNouns-f_TapDo' });
    expect(snap().missingFictionDictionary).toBe('properNouns-f_TapDo');
    expect(inUse()).toBeNull();
  });

  // A typed `f_`/`_` is the tier, so a rename could promote a fiction dictionary without
  // unbinding its books; moving tiers is `moveDictionaryTier`'s.
  test.each([
    ['fiction to generic', 'properNouns-f_TapDo', 'properNouns-_TapDo'],
    ['generic to custom', 'properNouns-_AiCap', 'properNouns-AiCap'],
    ['custom to fiction', 'properNouns-Foo', 'properNouns-f_Foo'],
  ])(
    'a rename that changes the tier (%s) is refused before anything moves',
    async (_, oldId, newId) => {
      const store = setup();
      store.announceOpenBook(BOOK, { fictionDictionary: 'properNouns-f_TapDo' }, null);
      await settle();
      await waitFor(() => expect(inUse()).toBe('properNouns-f_TapDo'));

      const response = await store.renameDictionary(oldId, newId);

      expect(response.success).toBe(false);
      expect(response.filesMoved).toBe(false);
      expect(response.error).toContain('keeps the dictionary');
      expect(renameProperNounsDictionary).not.toHaveBeenCalled();
      expect(publishRename).not.toHaveBeenCalled();
      expect(snap().binding).toEqual({ fictionDictionary: 'properNouns-f_TapDo' });
    }
  );
});

describe('moving a dictionary between fiction and generic', () => {
  /** What Rust's rename does to config: substitute the id wherever it is named. */
  function renameLikeRust(): void {
    renameProperNounsDictionary.mockImplementation(async (oldId: string, newId: string) => {
      config.engine.activeProperNouns = config.engine.activeProperNouns.map((id) =>
        id === oldId ? newId : id
      );
      if (config.ui.defaultQuickAddDictionary === oldId) {
        config.ui.defaultQuickAddDictionary = newId;
      }
      return { success: true };
    });
  }

  test('promoting moves the pair, unbinds the open book, and keeps it active under the new tier', async () => {
    renameLikeRust();
    const store = setup();
    store.announceOpenBook(BOOK, { fictionDictionary: 'properNouns-f_TapDo' }, null);
    await settle();
    await waitFor(() => expect(inUse()).toBe('properNouns-f_TapDo'));

    let response: { success: boolean; newId: string | null } | undefined;
    response = await store.moveDictionaryTier('properNouns-f_TapDo');

    expect(response).toEqual({ success: true, filesMoved: true, newId: 'properNouns-_TapDo' });
    expect(publishRename).toHaveBeenCalledWith([
      ['properNouns-f_TapDo', 'properNouns-_TapDo'],
      ['patterns-f_TapDo', 'patterns-_TapDo'],
    ]);
    expect(carryDictionaryId).toHaveBeenCalledWith('properNouns-f_TapDo', 'properNouns-_TapDo');
    // Answered "none", not unanswered: the offer must not come back.
    expect(snap().binding).toEqual({ fictionDictionary: null });
    expect(config.engine.activeProperNouns).toContain('properNouns-_TapDo');
  });

  test('a promotion whose marks rewrite failed leaves the open book answered "none", not missing', async () => {
    renameLikeRust();
    carryDictionaryId.mockResolvedValueOnce({ ...CARRIED, marks: 'marks not carried' });
    const store = setup();
    store.announceOpenBook(BOOK, { fictionDictionary: 'properNouns-f_TapDo' }, null);
    await settle();

    const response = await store.moveDictionaryTier('properNouns-f_TapDo');

    expect(response.success).toBe(false);
    expect(response.error).toBe('Moved to properNouns-_TapDo, but marks not carried');
    expect(snap().binding).toEqual({ fictionDictionary: null });
    expect(snap().missingFictionDictionary).toBeNull();
  });

  test('promoting answers the open book "none" in the turn that drops the old id', async () => {
    renameLikeRust();
    const store = setup();
    store.announceOpenBook(BOOK, { fictionDictionary: 'properNouns-f_TapDo' }, null);
    await settle();
    await waitFor(() => expect(inUse()).toBe('properNouns-f_TapDo'));
    const carry = heldCarry();
    const atPublish = bindingAtPublish();

    const moved = store.moveDictionaryTier('properNouns-f_TapDo');
    await waitFor(() => expect(carryDictionaryId).toHaveBeenCalled());

    expect(atPublish.seen).toEqual([{ fictionDictionary: null }]);
    carry.release();
    await moved;
    expect(snap().binding).toEqual({ fictionDictionary: null });
  });

  test('a promotion whose records rewrite failed shows the open book its binding missing', async () => {
    renameLikeRust();
    carryDictionaryId.mockResolvedValueOnce({ ...CARRIED, bookRecords: 'books.json locked' });
    const store = setup();
    store.announceOpenBook(BOOK, { fictionDictionary: 'properNouns-f_TapDo' }, null);
    await settle();
    await waitFor(() => expect(inUse()).toBe('properNouns-f_TapDo'));
    const atPublish = bindingAtPublish();

    await store.moveDictionaryTier('properNouns-f_TapDo');

    expect(atPublish.seen).toEqual([{ fictionDictionary: null }]);

    expect(snap().binding).toEqual({ fictionDictionary: 'properNouns-f_TapDo' });
    expect(snap().missingFictionDictionary).toBe('properNouns-f_TapDo');
  });

  test('promoting an inactive fiction dictionary activates it, so its books keep its names', async () => {
    renameLikeRust();
    const store = setup();

    await store.moveDictionaryTier('properNouns-f_TruTien');

    expect(lastSavedActive()).toEqual([
      'properNouns',
      'properNouns-_AiCap',
      'properNouns-_TruTien',
    ]);
  });

  test('demoting with a book open leaves the fiction slice to its binding', async () => {
    renameLikeRust();
    const store = setup();
    store.announceOpenBook(BOOK, { fictionDictionary: 'properNouns-f_TapDo' }, null);
    await settle();
    await waitFor(() => expect(inUse()).toBe('properNouns-f_TapDo'));

    let response: { success: boolean; newId: string | null } | undefined;
    response = await store.moveDictionaryTier('properNouns-_AiCap');

    expect(response?.newId).toBe('properNouns-f_AiCap');
    expect(carryDictionaryId).toHaveBeenCalledWith('properNouns-_AiCap', 'properNouns-f_AiCap');
    expect(config.engine.activeProperNouns).toEqual(['properNouns', 'properNouns-f_TapDo']);
    expect(snap().binding).toEqual({ fictionDictionary: 'properNouns-f_TapDo' });
  });

  test('a name the other tier already has is refused before anything moves', async () => {
    renameProperNounsDictionary.mockResolvedValue({ success: false, error: 'already exists' });
    const store = setup();

    let response: { success: boolean; filesMoved: boolean } | undefined;
    response = await store.moveDictionaryTier('properNouns-f_TapDo');

    expect(response).toMatchObject({ success: false, filesMoved: false });
    expect(carryDictionaryId).not.toHaveBeenCalled();
    expect(disk.saveConfiguration).not.toHaveBeenCalled();
  });

  test('root and custom dictionaries have no other tier', async () => {
    const store = setup();

    let response: { success: boolean; newId: string | null } | undefined;
    response = await store.moveDictionaryTier('properNouns-Custom');

    expect(response).toMatchObject({ success: false, newId: null });
    expect(renameProperNounsDictionary).not.toHaveBeenCalled();
  });
});

describe('creating a dictionary from the Configuration tab', () => {
  test('creates a fiction pair and loads both halves, binding nothing', async () => {
    const store = setup();

    let response: { success: boolean } | undefined;
    response = await store.createDictionary('properNouns-f_DaiBatHau');

    expect(response?.success).toBe(true);
    expect(createFictionDictionaryPair).toHaveBeenCalledWith('properNouns-f_DaiBatHau');
    expect(loadDictionary).toHaveBeenCalledWith('properNouns-f_DaiBatHau');
    expect(loadDictionary).toHaveBeenCalledWith('patterns-f_DaiBatHau');
    expect(setBookBinding).not.toHaveBeenCalled();
  });

  test('a custom dictionary is one file, created through the same interface', async () => {
    const store = setup();

    const response = await store.createDictionary('properNouns-Custom');

    expect(response.success).toBe(true);
    expect(createProperNounsDictionary).toHaveBeenCalledWith('properNouns-Custom');
    expect(createFictionDictionaryPair).not.toHaveBeenCalled();
    expect(loadDictionary).toHaveBeenCalledWith('properNouns-Custom');
    expect(loadDictionary).toHaveBeenCalledTimes(1);
  });

  test('activates what it creates, in config', async () => {
    const store = setup();
    disk.saveConfiguration.mockClear();

    await store.createDictionary('properNouns-Custom');

    expect(lastSavedActive()).toEqual(['properNouns', 'properNouns-_AiCap', 'properNouns-Custom']);
    // Only the list moves: a quick-add default is not this operation's to change.
    expect(disk.disk.raw.defaultQuickAddDictionary).toBeNull();
  });

  test('inactive, it writes no config and binds nothing (a gather target, #70)', async () => {
    const store = setup();
    disk.saveConfiguration.mockClear();

    const response = await store.createDictionary('properNouns-_Topic', { activate: false });

    expect(response.success).toBe(true);
    expect(createFictionDictionaryPair).toHaveBeenCalledWith('properNouns-_Topic');
    expect(loadDictionary).toHaveBeenCalledWith('properNouns-_Topic');
    expect(loadDictionary).toHaveBeenCalledWith('patterns-_Topic');
    expect(disk.saveConfiguration).not.toHaveBeenCalled();
    expect(setBookBinding).not.toHaveBeenCalled();
    expect(setBookDictionarySet).not.toHaveBeenCalled();
  });

  test('leaves a quick-add default the reader set where it is', async () => {
    config.ui.defaultQuickAddDictionary = 'properNouns-_AiCap';
    const store = setup();

    await store.createDictionary('properNouns-Custom');

    expect(disk.disk.raw.defaultQuickAddDictionary).toBe('properNouns-_AiCap');
  });

  test('leaves it where it is with a book open too, whatever the book is bound to', async () => {
    config.ui.defaultQuickAddDictionary = 'properNouns-_AiCap';
    const store = setup();
    store.announceOpenBook(BOOK, { fictionDictionary: 'properNouns-f_TapDo' }, null);
    await settle();
    // Opening the book pointed quick-add at its dictionary; this is the value to hold.
    const afterOpen = disk.disk.raw.defaultQuickAddDictionary;
    disk.saveConfiguration.mockClear();

    await store.createDictionary('properNouns-Custom');

    expect(disk.disk.raw.defaultQuickAddDictionary).toBe(afterOpen);
  });

  test('with no book open a new fiction dictionary is activated too', async () => {
    const store = setup();

    await store.createDictionary('properNouns-f_DaiBatHau');

    expect(config.engine.activeProperNouns).toContain('properNouns-f_DaiBatHau');
  });

  test('with a book open its binding owns the fiction slice: an unbound fiction dictionary is created, not activated', async () => {
    const store = setup();
    store.announceOpenBook(BOOK, { fictionDictionary: 'properNouns-f_TapDo' }, AICAP_SET);
    await settle();
    disk.saveConfiguration.mockClear();

    const response = await store.createDictionary('properNouns-f_DaiBatHau');

    expect(response).toEqual({ success: true });
    expect(loadDictionary).toHaveBeenCalledWith('properNouns-f_DaiBatHau');
    expect(config.engine.activeProperNouns).toEqual([
      'properNouns',
      'properNouns-_AiCap',
      'properNouns-f_TapDo',
    ]);
  });

  test('with a book open a generic or custom dictionary still joins the list', async () => {
    const store = setup();
    store.announceOpenBook(BOOK, { fictionDictionary: 'properNouns-f_TapDo' }, AICAP_SET);
    await settle();

    await store.createDictionary('properNouns-Custom');

    // The binding keeps the fiction slice last; the rest of the list is as it was.
    expect([...config.engine.activeProperNouns].sort()).toEqual(
      ['properNouns', 'properNouns-_AiCap', 'properNouns-Custom', 'properNouns-f_TapDo'].sort()
    );
  });

  test('a dictionary that exists but could not be activated says so, and stays loaded', async () => {
    const store = setup();
    disk.saveConfiguration.mockResolvedValueOnce({ success: false, error: 'disk full' });

    const response = await store.createDictionary('properNouns-Custom');

    expect(response.success).toBe(true);
    expect(response.warning).toContain('properNouns-Custom');
    expect(response.warning).toContain('not activated');
    expect(loadDictionary).toHaveBeenCalledWith('properNouns-Custom');
  });

  test('a failed create activates nothing', async () => {
    createProperNounsDictionary.mockResolvedValue({ success: false, error: 'exists' });
    const store = setup();
    disk.saveConfiguration.mockClear();

    const response = await store.createDictionary('properNouns-Custom');

    expect(response).toEqual({ success: false, error: 'exists' });
    expect(disk.saveConfiguration).not.toHaveBeenCalled();
  });

  test('waits behind the apply in flight, since activating rewrites the same config key', async () => {
    const store = setup();
    const { release } = deferredSave();
    store.announceOpenBook(BOOK, { fictionDictionary: 'properNouns-f_TapDo' }, null);
    await settle();

    const creating = store.createDictionary('properNouns-Custom');
    await settle();
    expect(createProperNounsDictionary).not.toHaveBeenCalled();

    release();
    await creating;
    expect(createProperNounsDictionary).toHaveBeenCalledWith('properNouns-Custom');
  });
});

describe('answering the dialog', () => {
  test('binding a dictionary persists the answer before applying it', async () => {
    const store = setup();
    store.announceOpenBook(BOOK, null, null);
    await settle();
    disk.saveConfiguration.mockClear();

    await store.bind('properNouns-f_TapDo');

    expect(setBookBinding).toHaveBeenCalledWith('fp1', {
      fictionDictionary: 'properNouns-f_TapDo',
    });
    // An unsaved book reads with `properNouns` only, and binding keeps that.
    expect(lastSavedActive()).toEqual(['properNouns', 'properNouns-f_TapDo']);
  });

  test('"no fiction dictionary" is persisted as an answer, not as an absent one', async () => {
    const store = setup();
    store.announceOpenBook(BOOK, null, null);
    await settle();

    await store.bind(null);

    expect(setBookBinding).toHaveBeenCalledWith('fp1', { fictionDictionary: null });
    expect(snap().binding).toEqual({ fictionDictionary: null });
  });

  test('bind does nothing when no book is open', async () => {
    const store = setup();
    await store.bind('properNouns-f_TapDo');
    expect(setBookBinding).not.toHaveBeenCalled();
  });
});

describe('creating a dictionary from the dialog', () => {
  test('creates the pair, loads both halves, then binds to it', async () => {
    const store = setup();
    store.announceOpenBook(BOOK, null, null);
    await settle();

    await store.createAndBind('Đại bát hầu');

    // Diacritics folded, so the suggestion derived from the file name can match it later.
    expect(createFictionDictionaryPair).toHaveBeenCalledWith('properNouns-f_DaiBatHau');
    expect(loadDictionary).toHaveBeenCalledWith('properNouns-f_DaiBatHau');
    expect(loadDictionary).toHaveBeenCalledWith('patterns-f_DaiBatHau');
    expect(setBookBinding).toHaveBeenCalledWith('fp1', {
      fictionDictionary: 'properNouns-f_DaiBatHau',
    });
  });

  test('writes the active list once, through the bind — creating activates nothing itself', async () => {
    const store = setup();
    store.announceOpenBook(BOOK, null, null);
    await settle();
    disk.saveConfiguration.mockClear();

    await store.createAndBind('Đại bát hầu');

    expect(disk.saveConfiguration).toHaveBeenCalledTimes(1);
    expect(lastSavedActive()).toEqual(['properNouns', 'properNouns-f_DaiBatHau']);
  });

  test('a failed create binds nothing and surfaces the error', async () => {
    createFictionDictionaryPair.mockResolvedValue({ success: false, error: 'disk full' });
    const store = setup();
    store.announceOpenBook(BOOK, null, null);
    await settle();

    await store.createAndBind('DaiBatHau');

    expect(setBookBinding).not.toHaveBeenCalled();
    expect(snap().error).toBe('disk full');
  });

  test('a name with no letters to slug is refused before it reaches the backend', async () => {
    const store = setup();
    store.announceOpenBook(BOOK, null, null);
    await settle();

    await store.createAndBind('卡徒');

    expect(createFictionDictionaryPair).not.toHaveBeenCalled();
    expect(snap().error).toContain('卡徒');
    // A refused name is a dialog message, not a failed apply: nothing changed.
    expect(snap().applyError).toBeNull();
  });
});

describe('the quick-add view', () => {
  /** Config as a failed apply leaves it: still naming the previous novel. */
  function staleConfig() {
    config.engine.activeProperNouns = [
      'properNouns',
      'properNouns-_AiCap',
      'properNouns-f_TruTien',
    ];
    config.ui.defaultQuickAddDictionary = 'properNouns-f_TruTien';
  }

  test('with no book open, it is config as loaded', async () => {
    staleConfig();
    const store = setup();
    let view;
    view = await store.loadQuickAddView();
    expect(view).toEqual({
      defaultQuickAddDictionary: 'properNouns-f_TruTien',
      activeProperNouns: ['properNouns', 'properNouns-_AiCap', 'properNouns-f_TruTien'],
    });
  });

  test("with a bound book open, the fiction slice is the binding's, whatever config says", async () => {
    // The apply fails, so config keeps naming the previous novel.
    disk.saveConfiguration.mockRejectedValueOnce(new Error('disk exploded'));
    staleConfig();
    const store = setup();
    store.announceOpenBook(BOOK, { fictionDictionary: 'properNouns-f_TapDo' }, null);
    await settle();
    await waitFor(() => expect(snap().applyError).toBe('disk exploded'));

    let view;
    view = await store.loadQuickAddView();
    expect(view).toEqual({
      defaultQuickAddDictionary: 'properNouns-f_TapDo',
      activeProperNouns: ['properNouns', 'properNouns-_AiCap', 'properNouns-f_TapDo'],
    });
  });

  test('an unanswered book offers no fiction dictionary, keeping the non-fiction ones', async () => {
    const store = setup();
    store.announceOpenBook(BOOK, null, null);
    await settle();
    await waitFor(() => expect(snap().isApplying).toBe(false));
    staleConfig();

    let view;
    view = await store.loadQuickAddView();
    expect(view).toEqual({
      defaultQuickAddDictionary: null,
      activeProperNouns: ['properNouns', 'properNouns-_AiCap'],
    });
  });

  test('a bound dictionary that no longer exists files nothing', async () => {
    listProperNounsDictionaryIds.mockResolvedValue(['properNouns', 'properNouns-_AiCap']);
    const store = setup();
    store.announceOpenBook(BOOK, { fictionDictionary: 'properNouns-f_Gone' }, null);
    await settle();
    await waitFor(() => expect(snap().missingFictionDictionary).toBe('properNouns-f_Gone'));

    let view: { activeProperNouns: string[] } | null = null;
    view = await store.loadQuickAddView();
    expect(view!.activeProperNouns).not.toContain('properNouns-f_Gone');
  });

  test('after the book closes, it is config as loaded again', async () => {
    const store = setup();
    store.announceOpenBook(BOOK, null, null);
    await settle();
    await waitFor(() => expect(snap().isApplying).toBe(false));
    store.announceClosedBook();
    await settle();
    staleConfig();

    let view: { activeProperNouns: string[] } | null = null;
    view = await store.loadQuickAddView();
    expect(view!.activeProperNouns).toContain('properNouns-f_TruTien');
  });

  test("any tab's Cmd-5 files under the open book after a failed apply, not the stale config", async () => {
    // The Translator and the Dictionary tab both decide Cmd-5 as `quickAddTarget` over
    // `loadQuickAddView` (useDictionaryModals, TabbedInterface) — the same composition here.
    staleConfig();
    disk.saveConfiguration.mockRejectedValueOnce(new Error('disk exploded'));
    const store = setup();
    store.announceOpenBook(BOOK, { fictionDictionary: 'properNouns-f_TapDo' }, null);
    await settle();
    await waitFor(() => expect(snap().applyError).toBe('disk exploded'));

    const loaded = {
      properNouns: {},
      'properNouns-f_TapDo': {},
      'properNouns-f_TruTien': {},
    };
    let target;
    target = quickAddTarget('properNoun', await store.loadQuickAddView(), loaded);
    expect(target).toEqual({ kind: 'open', dictionaryId: 'properNouns-f_TapDo' });
  });
});

describe("the open's promise", () => {
  test('resolves only once the apply has run, its config write included', async () => {
    const held = deferredSave();
    const store = setup();
    let settled = false;

    void store
      .announceOpenBook(BOOK, { fictionDictionary: 'properNouns-f_TapDo' }, null)
      .then(() => (settled = true));
    await waitFor(() => expect(disk.saveConfiguration).toHaveBeenCalledTimes(1));
    await settle();
    expect(settled).toBe(false);

    held.release();
    await waitFor(() => expect(settled).toBe(true));
    expect(snap().isApplying).toBe(false);
  });

  test('resolves, never rejects, when the config write fails', async () => {
    disk.saveConfiguration.mockRejectedValueOnce(new Error('disk full'));
    const store = setup();

    await expect(
      store.announceOpenBook(BOOK, { fictionDictionary: 'properNouns-f_TapDo' }, null)
    ).resolves.toBeUndefined();
    expect(snap().error).toBe('disk full');
  });
});

describe('a failed apply', () => {
  test('on open, it is reported as an apply error, and a later successful bind clears it', async () => {
    disk.saveConfiguration.mockRejectedValueOnce(new Error('disk exploded'));
    config.engine.activeProperNouns = ['properNouns', 'properNouns-f_TruTien'];
    const store = setup();

    store.announceOpenBook(BOOK, { fictionDictionary: 'properNouns-f_TapDo' }, null);
    await settle();
    await waitFor(() => expect(snap().applyError).toBe('disk exploded'));

    config.engine.activeProperNouns = ['properNouns'];
    await store.bind('properNouns-f_TruTien');
    expect(snap().applyError).toBeNull();
  });

  // The engine's index follows config alone, so giving the same answer again has to write it.
  test('giving the same answer again after a failed apply writes config', async () => {
    disk.saveConfiguration.mockRejectedValueOnce(new Error('disk exploded'));
    const store = setup();
    await store.announceOpenBook(BOOK, { fictionDictionary: 'properNouns-f_TapDo' }, null);
    expect(snap().applyError).toBe('disk exploded');

    await store.bind('properNouns-f_TapDo');

    expect(snap().applyError).toBeNull();
    expect(config.engine.activeProperNouns).toContain('properNouns-f_TapDo');
  });

  test("on open, the book's dictionaries are reported unsaved until an answer applies", async () => {
    disk.saveConfiguration.mockRejectedValueOnce(new Error('disk exploded'));
    const store = setup();
    await store.announceOpenBook(BOOK, { fictionDictionary: 'properNouns-f_TapDo' }, null);
    expect(snap().isDictionarySetUnsaved).toBe(true);

    await store.bind('properNouns-f_TapDo');
    expect(snap().isDictionarySetUnsaved).toBe(false);
  });

  test("after a good open, the book's dictionaries are still saved", async () => {
    const store = setup();
    await store.announceOpenBook(BOOK, { fictionDictionary: 'properNouns-f_TapDo' }, null);
    disk.saveConfiguration.mockRejectedValueOnce(new Error('disk exploded'));
    await store.bind('properNouns-f_TruTien');

    expect(snap().applyError).toBe('disk exploded');
    expect(snap().isDictionarySetUnsaved).toBe(false);
  });

  test.each(['another book opens', 'the book closes'])(
    'the unsaved report ends when %s',
    async (how) => {
      disk.saveConfiguration.mockRejectedValueOnce(new Error('disk exploded'));
      const store = setup();
      await store.announceOpenBook(BOOK, { fictionDictionary: 'properNouns-f_TapDo' }, null);
      expect(snap().isDictionarySetUnsaved).toBe(true);

      if (how === 'the book closes') store.announceClosedBook();
      else void store.announceOpenBook({ ...BOOK, fingerprint: 'fp2' }, null, null);

      // Before the next apply has run: the publish that changes the book clears it.
      expect(snap().isDictionarySetUnsaved).toBe(false);
      await settle();
    }
  );

  test('a failed save of the answer is not an apply error: config was never touched', async () => {
    setBookBinding.mockRejectedValueOnce(new Error('disk full'));
    const store = setup();
    store.announceOpenBook(BOOK, null, null);
    await settle();

    await store.bind('properNouns-f_TapDo');

    expect(snap().error).toBe('disk full');
    expect(snap().applyError).toBeNull();
  });
});

describe('an answer given after a failed apply', () => {
  const FICTION = 'properNouns-f_TapDo';
  const LATER = 'properNouns-_Later';
  const setOf = (...activeProperNouns: string[]) => ({
    activeProperNouns,
    defaultQuickAddDictionary: null,
  });
  /** The book's record: what the store reads, and what its writes and the operations' change. */
  let record: BookAnswers;
  beforeEach(() => {
    record = { binding: null, dictionarySet: AICAP_SET };
    readBookAnswers.mockImplementation(async () => ({ ...record }));
    setBookBinding.mockImplementation(async (_fingerprint, binding) => {
      record = { ...record, binding };
    });
    setBookDictionarySet.mockImplementation(async (_fingerprint, dictionarySet) => {
      record = { ...record, dictionarySet };
    });
    config.engine.activeProperNouns = ['properNouns', 'properNouns-_Previous'];
  });

  /** Opens BOOK with its record's answers; the config write that applies them fails. */
  async function openFailing(): Promise<BookBindingStore> {
    disk.saveConfiguration.mockResolvedValueOnce({ success: false });
    const store = setup();
    await store.announceOpenBook(BOOK, record.binding, record.dictionarySet);
    expect(snap().applyError).not.toBeNull();
    return store;
  }

  async function toggleOn(dictionaryId: string): Promise<void> {
    await saveAppConfig({
      engine: { activeProperNouns: [...config.engine.activeProperNouns, dictionaryId] },
    });
    await settle();
  }

  test.each([
    {
      name: 'a move\'s "keep them"',
      write: (store: BookBindingStore) => {
        addToDictionarySets.mockImplementationOnce(async (dictionaryId) => {
          record = {
            ...record,
            dictionarySet: setOf(...AICAP_SET.activeProperNouns, dictionaryId),
          };
        });
        return store.keepReading('properNouns-_Topic', ['fp1']);
      },
      after: ['properNouns', 'properNouns-_AiCap', 'properNouns-_Topic'],
    },
    {
      name: 'a rename',
      write: (store: BookBindingStore) => {
        carryDictionaryId.mockImplementationOnce(async () => {
          record = { ...record, dictionarySet: setOf('properNouns', 'properNouns-_New') };
          return CARRIED;
        });
        return store.renameDictionary('properNouns-_AiCap', 'properNouns-_New');
      },
      after: ['properNouns', 'properNouns-_New'],
    },
  ])(
    '$name since is applied with it, and the next change does not save it away',
    async ({ write, after }) => {
      const store = await openFailing();
      await write(store);
      listProperNounsDictionaryIds.mockResolvedValue([...after, FICTION, LATER]);

      expect(await store.bind(FICTION)).toBe(true);

      expect(config.engine.activeProperNouns).toEqual([...after, FICTION]);
      expect(snap().applyError).toBeNull();
      await toggleOn(LATER);
      expect(record.dictionarySet).toEqual(setOf(...after, LATER));
    }
  );

  test('without a readable record it applies the set the open read, not the announced one', async () => {
    disk.saveConfiguration.mockResolvedValueOnce({ success: false });
    const store = setup();
    await store.announceOpenBook(BOOK, null, null);
    expect(snap().applyError).not.toBeNull();
    readBookAnswers.mockRejectedValueOnce(new Error('unreadable'));

    expect(await store.bind(FICTION)).toBe(true);

    expect(config.engine.activeProperNouns).toEqual(['properNouns', 'properNouns-_AiCap', FICTION]);
  });

  test('a book left while its record is read writes no config', async () => {
    const store = await openFailing();
    disk.saveConfiguration.mockClear();
    let release!: () => void;
    readBookAnswers.mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return record;
    });

    const answered = store.bind(FICTION);
    await settle();
    store.announceClosedBook();
    release();

    expect(await answered).toBe(false);
    expect(disk.saveConfiguration).not.toHaveBeenCalled();
    expect(record.binding).toEqual({ fictionDictionary: FICTION });
  });

  test.each([FICTION, null])(
    'a toggle still being saved when %s is answered is kept, and so is undoing it later',
    async (fictionDictionary) => {
      const store = setup();
      await store.announceOpenBook(BOOK, null, AICAP_SET);
      const held = deferredSave();
      const toggle = saveAppConfig({ engine: { activeProperNouns: ['properNouns'] } });

      const answered = store.bind(fictionDictionary);
      await settle(); // the answer has read the set and is queued behind the held save
      held.release();
      await toggle;

      expect(await answered).toBe(true);
      const bound = fictionDictionary === null ? [] : [fictionDictionary];
      expect(config.engine.activeProperNouns).toEqual(['properNouns', ...bound]);
      expect(record.dictionarySet).toEqual(setOf('properNouns'));

      await toggleOn('properNouns-_AiCap');
      expect(record.dictionarySet).toEqual(AICAP_SET);
    }
  );

  test('once the set is being saved, a change the record does not hold yet is not undone', async () => {
    const store = setup();
    await store.announceOpenBook(BOOK, null, AICAP_SET);
    setBookDictionarySet.mockReturnValueOnce(new Promise<void>(() => {}));
    await toggleOn('properNouns-_Topic');

    await store.bind(FICTION);

    expect(record.dictionarySet).toEqual(AICAP_SET);
    expect(config.engine.activeProperNouns).toEqual([
      'properNouns',
      'properNouns-_AiCap',
      'properNouns-_Topic',
      FICTION,
    ]);
  });
});

describe("a book's dictionary set", () => {
  const SAVED = {
    activeProperNouns: ['properNouns', 'properNouns-_TuTien'],
    defaultQuickAddDictionary: 'properNouns-_TuTien',
  };
  beforeEach(() => {
    listProperNounsDictionaryIds.mockResolvedValue([
      'properNouns',
      'properNouns-_AiCap',
      'properNouns-_TuTien',
      'properNouns-f_TapDo',
    ]);
  });

  /** Opens BOOK and waits until its answers are applied. */
  async function openWith(
    store: BookBindingStore,
    binding: { fictionDictionary: string | null } | null,
    set: typeof SAVED | null
  ) {
    store.announceOpenBook(BOOK, binding, set);
    await settle();
    await waitFor(() => expect(snap().isApplying).toBe(false));
    await settle();
  }

  test('a book with none saved reads with properNouns only and no default, replacing the last set', async () => {
    config.ui.defaultQuickAddDictionary = 'properNouns-_AiCap';
    const store = setup();

    await openWith(store, null, null);

    expect(config.engine.activeProperNouns).toEqual(['properNouns']);
    expect(config.ui.defaultQuickAddDictionary).toBeNull();
    // Applying it is not a change the reader made: nothing is saved into the book.
    expect(setBookDictionarySet).not.toHaveBeenCalled();
  });

  test('a saved set is applied with the binding after it, and its default when not bound to fiction', async () => {
    const store = setup();

    await openWith(store, { fictionDictionary: null }, SAVED);

    expect(config.engine.activeProperNouns).toEqual(['properNouns', 'properNouns-_TuTien']);
    expect(config.ui.defaultQuickAddDictionary).toBe('properNouns-_TuTien');
  });

  test("a book bound to fiction aims Cmd-5 at it, whatever its set's default", async () => {
    const store = setup();

    await openWith(store, { fictionDictionary: 'properNouns-f_TapDo' }, SAVED);

    expect(config.engine.activeProperNouns).toEqual([
      'properNouns',
      'properNouns-_TuTien',
      'properNouns-f_TapDo',
    ]);
    expect(config.ui.defaultQuickAddDictionary).toBe('properNouns-f_TapDo');
  });

  test('a dictionary in the set that no longer exists is skipped, and the record left alone', async () => {
    listProperNounsDictionaryIds.mockResolvedValue(['properNouns', 'properNouns-_AiCap']);
    const store = setup();

    await openWith(store, null, SAVED);

    expect(config.engine.activeProperNouns).toEqual(['properNouns']);
    expect(config.ui.defaultQuickAddDictionary).toBeNull();
    expect(setBookDictionarySet).not.toHaveBeenCalled();
    expect(snap().missingFictionDictionary).toBeNull();
  });

  test('every change to the non-fiction list or the default while the book is open is saved into it', async () => {
    const store = setup();
    await openWith(store, { fictionDictionary: 'properNouns-f_TapDo' }, SAVED);

    // A Configuration toggle: the list as the binding implies it, plus one.
    await saveAppConfig({
      engine: {
        activeProperNouns: [
          'properNouns',
          'properNouns-_TuTien',
          'properNouns-f_TapDo',
          'properNouns-_AiCap',
        ],
      },
    });
    await settle();

    // Fiction is the binding's, never the set's; the fiction default is the binding's too,
    // so the set's own default stands.
    expect(setBookDictionarySet).toHaveBeenCalledTimes(1);
    expect(setBookDictionarySet).toHaveBeenLastCalledWith('fp1', {
      activeProperNouns: ['properNouns', 'properNouns-_TuTien', 'properNouns-_AiCap'],
      defaultQuickAddDictionary: 'properNouns-_TuTien',
    });

    // A write that leaves the set as it is saves nothing more.
    await saveAppConfig({ session: { lastSelectedDictionary: 'phrases' } });
    await settle();
    expect(setBookDictionarySet).toHaveBeenCalledTimes(1);
  });

  test('a changed default is saved for an unbound book', async () => {
    const store = setup();
    await openWith(store, { fictionDictionary: null }, SAVED);

    await saveAppConfig({ ui: { defaultQuickAddDictionary: null } });
    await settle();

    expect(setBookDictionarySet).toHaveBeenLastCalledWith('fp1', {
      activeProperNouns: ['properNouns', 'properNouns-_TuTien'],
      defaultQuickAddDictionary: null,
    });
  });

  test("nothing is saved once the book closes: the next change is no book's", async () => {
    const store = setup();
    await openWith(store, null, SAVED);
    store.announceClosedBook();

    await saveAppConfig({ engine: { activeProperNouns: ['properNouns', 'properNouns-_AiCap'] } });
    await settle();

    expect(setBookDictionarySet).not.toHaveBeenCalled();
  });

  test("after a failed apply nothing is saved: config may still hold the previous book's set", async () => {
    disk.saveConfiguration.mockResolvedValueOnce({ success: false });
    const store = setup();
    await openWith(store, null, SAVED);
    expect(snap().applyError).not.toBeNull();

    await saveAppConfig({ session: { lastSelectedDictionary: 'phrases' } });
    await saveAppConfig({
      engine: { activeProperNouns: ['properNouns', 'properNouns-_AiCap', 'properNouns-_X'] },
    });
    await settle();

    expect(setBookDictionarySet).not.toHaveBeenCalled();
  });

  test('another book announced stops saving before its own apply lands', async () => {
    const store = setup();
    await openWith(store, null, SAVED);
    // Holds the second book's apply at its existence check, before it writes config.
    let releaseListing!: () => void;
    listProperNounsDictionaryIds.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          releaseListing = () => resolve(['properNouns', 'properNouns-_TuTien']);
        })
    );
    store.announceOpenBook({ ...BOOK, fingerprint: 'fp2' }, null, null);
    await settle();

    // Lands while config still holds the first book's set: it is neither book's change.
    await saveAppConfig({ session: { lastSelectedDictionary: 'phrases' } });
    releaseListing();
    await settle();
    await waitFor(() => expect(snap().isApplying).toBe(false));
    await settle();

    expect(setBookDictionarySet).not.toHaveBeenCalled();
    expect(config.engine.activeProperNouns).toEqual(['properNouns']);
  });

  test("promoting with a book open adds the generic to the open book's set, saved", async () => {
    renameProperNounsDictionary.mockImplementation(async (oldId: string, newId: string) => {
      const active = (disk.disk.raw.activeProperNouns as string[]) ?? [];
      disk.disk.raw.activeProperNouns = active.map((id) => (id === oldId ? newId : id));
      invalidateAppConfig();
      return { success: true };
    });
    const store = setup();
    await openWith(store, { fictionDictionary: null }, SAVED);

    await store.moveDictionaryTier('properNouns-f_TruTien');
    await loadAppConfig(); // a view reloads the config the rename dropped
    await settle();

    expect(setBookDictionarySet).toHaveBeenLastCalledWith('fp1', {
      activeProperNouns: ['properNouns', 'properNouns-_TuTien', 'properNouns-_TruTien'],
      defaultQuickAddDictionary: 'properNouns-_TuTien',
    });
  });
});

describe("a rename of the open book's Cmd-5 default, while the book is bound to fiction", () => {
  const THEMED = {
    activeProperNouns: ['properNouns', 'properNouns-_AiCap'],
    defaultQuickAddDictionary: 'properNouns-_AiCap',
  };

  beforeEach(() => {
    renameProperNounsDictionary.mockImplementation(async (oldId: string, newId: string) => {
      const active = disk.disk.raw.activeProperNouns as string[];
      disk.disk.raw.activeProperNouns = active.map((id) => (id === oldId ? newId : id));
      invalidateAppConfig();
      return { success: true };
    });
  });

  async function openBound(): Promise<BookBindingStore> {
    const store = setup();
    store.announceOpenBook(BOOK, { fictionDictionary: 'properNouns-f_TapDo' }, THEMED);
    await settle();
    await waitFor(() => expect(snap().isApplying).toBe(false));
    return store;
  }

  const rename = (store: BookBindingStore) =>
    store.renameDictionary('properNouns-_AiCap', 'properNouns-_Moi');
  const demote = (store: BookBindingStore) => store.moveDictionaryTier('properNouns-_AiCap');

  async function expectDefaultAfter(expected: string | null, list: string[]): Promise<void> {
    await loadAppConfig(); // a view reloads the config the rename dropped
    await settle();
    setBookDictionarySet.mockClear();
    await saveAppConfig({
      engine: { activeProperNouns: [...config.engine.activeProperNouns, 'properNouns-_TuTien'] },
    });
    await settle();
    expect(setBookDictionarySet).toHaveBeenLastCalledWith('fp1', {
      activeProperNouns: [...list, 'properNouns-_TuTien'],
      defaultQuickAddDictionary: expected,
    });

    expect(await current.bind(null)).toBe(true);
    expect(config.ui.defaultQuickAddDictionary).toBe(expected);
  }

  test('a rename reaches the next save of the set, and config on the answer "none"', async () => {
    const store = await openBound();
    expect((await rename(store)).success).toBe(true);
    await expectDefaultAfter('properNouns-_Moi', ['properNouns', 'properNouns-_Moi']);
  });

  test('the same when config is read again before the rename reaches memory', async () => {
    publishRename.mockImplementation(async (renames: readonly DictionaryRename[]) => {
      await loadAppConfig();
      emitRenames(renames);
    });
    const store = await openBound();
    expect((await rename(store)).success).toBe(true);
    await expectDefaultAfter('properNouns-_Moi', ['properNouns', 'properNouns-_Moi']);
  });

  test('a demotion leaves no default', async () => {
    const store = await openBound();
    expect((await demote(store)).success).toBe(true);
    await expectDefaultAfter(null, ['properNouns']);
  });

  test('a failed records rewrite keeps the new id, so the next change repairs the record', async () => {
    carryDictionaryId.mockResolvedValueOnce({ ...CARRIED, bookRecords: 'books.json locked' });
    const store = await openBound();
    expect((await rename(store)).success).toBe(false);
    expect(snap().missingFictionDictionary).toBeNull();
    await expectDefaultAfter('properNouns-_Moi', ['properNouns', 'properNouns-_Moi']);
  });
});

describe('keeping books reading a dictionary (a move\'s "keep them")', () => {
  test('the open book activates it in config and saves its set; closed books get it in their records', async () => {
    const store = setup();
    store.announceOpenBook(BOOK, { fictionDictionary: 'properNouns-f_TapDo' }, AICAP_SET);
    await settle();
    setBookDictionarySet.mockClear();

    await store.keepReading('properNouns-_Topic', ['fp1', 'fp2', 'fp3']);
    await settle();

    expect(config.engine.activeProperNouns).toEqual([
      'properNouns',
      'properNouns-_AiCap',
      'properNouns-_Topic',
      'properNouns-f_TapDo',
    ]);
    expect(setBookDictionarySet).toHaveBeenCalledWith('fp1', {
      activeProperNouns: ['properNouns', 'properNouns-_AiCap', 'properNouns-_Topic'],
      defaultQuickAddDictionary: null,
    });
    expect(addToDictionarySets).toHaveBeenCalledWith('properNouns-_Topic', ['fp2', 'fp3']);
  });

  test('an open book not among them changes nothing in config', async () => {
    const store = setup();
    store.announceOpenBook(BOOK, { fictionDictionary: 'properNouns-f_TapDo' }, AICAP_SET);
    await settle();
    disk.saveConfiguration.mockClear();

    await store.keepReading('properNouns-_Topic', ['fp2']);

    expect(disk.saveConfiguration).not.toHaveBeenCalled();
    expect(addToDictionarySets).toHaveBeenCalledWith('properNouns-_Topic', ['fp2']);
  });

  test('with no book open the config list is left alone and every book is written in its record', async () => {
    const store = setup();

    await store.keepReading('properNouns-_Topic', ['fp1', 'fp2']);

    expect(disk.saveConfiguration).not.toHaveBeenCalled();
    expect(addToDictionarySets).toHaveBeenCalledWith('properNouns-_Topic', ['fp1', 'fp2']);
  });

  test('a fiction dictionary is refused: only a binding names one', async () => {
    const store = setup();

    await expect(store.keepReading('properNouns-f_TapDo', ['fp2'])).rejects.toThrow(/fiction/);

    expect(addToDictionarySets).not.toHaveBeenCalled();
    expect(disk.saveConfiguration).not.toHaveBeenCalled();
  });

  test('a failed records write rejects, so the caller can say so', async () => {
    const store = setup();
    addToDictionarySets.mockRejectedValueOnce(new Error('disk full'));

    await expect(store.keepReading('properNouns-_Topic', ['fp2'])).rejects.toThrow('disk full');
  });
});

describe('what an open publishes', () => {
  // Every publish re-renders each binding consumer whose field changed, and a reopen's first
  // ones land in its click frame (#111): the open and its busy flag go out as one.
  test('one publish carries the book, its binding and isApplying: true together', () => {
    const store = setup();
    const published: BookBindingSnapshot[] = [];
    store.subscribe(() => published.push(store.getSnapshot()));

    store.announceOpenBook(BOOK, { fictionDictionary: 'properNouns-f_TapDo' }, null);

    expect(published).toHaveLength(1);
    expect(published[0]).toMatchObject({
      openBook: BOOK,
      binding: { fictionDictionary: 'properNouns-f_TapDo' },
      isApplying: true,
    });
  });

  test('and one more once the apply has ended', async () => {
    const store = setup();
    const published: BookBindingSnapshot[] = [];
    store.subscribe(() => published.push(store.getSnapshot()));

    store.announceOpenBook(BOOK, { fictionDictionary: 'properNouns-f_TapDo' }, null);
    await settle();

    expect(published.map((snapshot) => snapshot.isApplying)).toEqual([true, false]);
  });
});
